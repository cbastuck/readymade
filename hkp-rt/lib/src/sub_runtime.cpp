#include "sub_runtime.h"
#include "address.h"
#include "service.h"
#include "uuid.h"

#include <algorithm>
#include <iostream>
#include <utility>
#include <vector>

namespace hkp {

SubRuntime::SubRuntime(RuntimeHost& parent, const Service* ownerInParent,
                       ServiceFactory factory, PostFn post)
  : m_parent(parent)
  , m_ownerInParent(ownerInParent)
  , m_factory(std::move(factory))
  , m_post(std::move(post))
{
  m_scheduledProcesses.fill(nullptr);
}

SubRuntime::~SubRuntime()
{
  shutdown();
}

void SubRuntime::shutdown()
{
  for (const auto& svc : m_services)
  {
    svc->shutdown();
  }
}

void SubRuntime::populate(const json& servicesConfig)
{
  if (!servicesConfig.is_array())
    return;

  // Every service is in its place before the first is configured, as in
  // Runtime::load: one that starts while being configured may emit at once.
  std::vector<std::pair<std::shared_ptr<Service>, json>> configured;
  for (const auto& svcConfig : servicesConfig)
  {
    if (!svcConfig.contains("serviceId"))
    {
      std::cerr << "SubRuntime::populate: skipping entry without 'serviceId'\n";
      continue;
    }
    const std::string serviceId  = svcConfig["serviceId"];
    const std::string instanceId = svcConfig.value("instanceId", generateUUID());

    auto svc = m_factory(serviceId, instanceId);
    if (!svc)
    {
      std::cerr << "SubRuntime::populate: unknown service '" << serviceId << "'\n";
      continue;
    }

    svc->setParentHost(*this);

    if (svcConfig.contains("state"))
    {
      configured.emplace_back(svc, svcConfig["state"]);
    }
    m_services.push_back(std::move(svc));
  }

  for (const auto& [svc, state] : configured)
  {
    svc->configure(state);
  }
}

bool SubRuntime::callService(Service& svc, Data& data)
{
  // The same bracket Runtime puts around a call, sent through sendData so it
  // arrives under the service's scoped address: what a nested service
  // received and produced is shown in its frame like a top-level one's.
  const bool capture = m_parent.capturesCalls();
  sendData(lifecycleNotification("call-process", data, capture), MessagePurpose::NOTIFICATION,
           svc.getId());
  data = svc.startProcess(data);
  if (svc.takeProcessDeferred())
  {
    // The service will emit() its real result later, and emit() reports it
    // then (notifyProcessFinished). Nothing more runs synchronously.
    data = Null();
    return false;
  }
  sendData(lifecycleNotification("call-process-finished", data, capture),
           MessagePurpose::NOTIFICATION, svc.getId());
  return !isNull(data) && !isEarlyReturn(data);
}

Data SubRuntime::process(Data data)
{
  for (auto& svc : m_services)
  {
    if (!callService(*svc, data))
    {
      break;
    }
  }
  if (isEarlyReturn(data))
  {
    data = getControlFlowData(data);
  }
  return data;
}

Data SubRuntime::processFrom(const Service& svc, Data data,
                              bool advanceBefore,
                              std::function<void(Data)> callback)
{
  // A service here may emit from a thread of its own, with no run around it.
  const HostUse use(&m_parent);
  auto it = findServiceById(svc.getId());
  if (it == m_services.cend())
    throw std::runtime_error("SubRuntime::processFrom: service not found in sub-runtime");

  bool shouldBubbleToParent = true;
  for (auto next = advanceBefore ? std::next(it) : it;
       next != m_services.cend();
       ++next)
  {
    if (!callService(**next, data))
    {
      if (isEarlyReturn(data))
      {
        data = getControlFlowData(data);
      }
      shouldBubbleToParent = false;
      break;
    }
  }

  // A scope that passes nothing on stops here rather than at its owner: what
  // bubbles is not the answer to a call anyone is waiting on, so there is
  // nothing to return it to and nothing after the owner should run.
  if (shouldBubbleToParent && m_stopPropagation)
  {
    shouldBubbleToParent = false;
    data = Null();
  }

  if (shouldBubbleToParent && m_ownerInParent)
  {
    return m_parent.processFrom(*m_ownerInParent, data, true, callback);
  }

  if (callback)
  {
    callback(data);
  }
  return data;
}

void SubRuntime::scheduleProcessFrom(const Service& svc, Data data, bool advanceBefore)
{
  auto pService = &svc;
  for (size_t idx = 0; idx < m_scheduledProcesses.size(); ++idx)
  {
    if (!m_scheduledProcesses[idx])
    {
      m_scheduledProcesses[idx] = [this, pService, data, advanceBefore]() {
        this->processFrom(*pService, data, advanceBefore);
      };
      m_post([this]() { processScheduled(); });
      return;
    }
  }
  std::cerr << "SubRuntime::scheduleProcessFrom: no empty slot in m_scheduledProcesses\n";
}

void SubRuntime::processScheduled()
{
  auto cpy = m_scheduledProcesses;
  m_scheduledProcesses.fill(nullptr);
  for (auto& process : cpy)
  {
    if (process)
      process();
  }
}

bool SubRuntime::isConnected(const Service& svc) const
{
  return findServiceById(svc.getId()) != m_services.cend();
}

void SubRuntime::sendData(Data data, MessagePurpose purpose,
                           const std::string& sender,
                           std::function<void(Data)> callback)
{
  // Carried out under a scoped address rather than the bare instanceId the
  // nested service reported: an instanceId is unique only inside its own
  // pipeline, so on its own it is a name, not an address. Prefixing at each
  // boundary is what makes the path a listener hears the path it can dial.
  //
  // Taken from the service owning this pipeline rather than set on it: a
  // nested service is created and configured by populate(), and reports while
  // it is — before anything outside could have handed this pipeline a name.
  m_parent.sendData(
    std::move(data), purpose,
    joinAddress(m_ownerInParent ? m_ownerInParent->getId() : std::string(),
                sender),
    std::move(callback));
}

std::shared_ptr<Service> SubRuntime::find(const std::string& instanceId) const
{
  auto it = findServiceById(instanceId);
  return it == m_services.cend() ? nullptr : *it;
}

void SubRuntime::log(const Service& svc, LogLevel level,
                     const std::string& event, const nlohmann::json& data)
{
  // A nested pipeline has no route out of its own, so the entry is built by
  // whoever does have one. The parent names the run, which is the run this
  // pipeline is running under.
  m_parent.log(svc, level, event, data);
}

void SubRuntime::forwardLog(const LogEntry& entry)
{
  m_parent.forwardLog(entry);
}

void SubRuntime::notifyProcessFinished(const Service& svc, const Data& data)
{
  // A deferred call ending: the half of the bracket callService withheld.
  sendData(lifecycleNotification("call-process-finished", data, m_parent.capturesCalls()),
           MessagePurpose::NOTIFICATION, svc.getId());
}

std::shared_ptr<SubRuntime> SubRuntime::createSubRuntime(const Service& ownerInParent,
                                                         const json& servicesConfig)
{
  auto sr = std::make_shared<SubRuntime>(*this, &ownerInParent, m_factory, m_post);
  sr->populate(servicesConfig);
  return sr;
}

SubRuntime::ServiceList::const_iterator SubRuntime::findServiceById(const std::string& id) const
{
  return std::find_if(
    m_services.cbegin(),
    m_services.cend(),
    [&id](const auto& svc) { return svc->getId() == id; }
  );
}

} // namespace hkp
