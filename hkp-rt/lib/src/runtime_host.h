#pragma once

#include <functional>
#include <memory>
#include <string>
#include <utility>

#include <types/data.h>
#include <types/message.h>

#include <call_report.h>
#include <log_entry.h>

#include <mounts.h>
#include <secrets.h>
#include <assets.h>
#include <slot_store.h>

namespace hkp {

class Service;
class SubRuntime;
struct ProcessContext;

// What a service's call is reported with — `{"__internal": {"state", …}}` with
// state "call-process" (before) or "call-process-finished" (after). One
// spelling for a runtime and a pipeline nested in it, so the flow inspector
// reads both alike.
//
// The value itself — the input, then the output — only while the board is
// captured (`capture`), and then no larger than a report may carry
// (call_report.h). Otherwise the report says only that the call happened and,
// when it ends, whether it passed nothing on (`stopped`): what goes between
// the services of a run stays in the runtime unless someone building the board
// asked to see it.
inline json lifecycleNotification(const std::string& state, const Data& data, bool capture)
{
  json internal{{"state", state}};
  if (capture)
  {
    internal["data"] = call_report::reported(data);
  }
  else if (state == "call-process-finished" && (isNull(data) || isUndefined(data)))
  {
    internal["stopped"] = true;
  }
  return json{{"__internal", std::move(internal)}};
}

// RuntimeHost — abstract interface through which a Service interacts with its
// containing runtime.  Both Runtime (the top-level pipeline) and SubRuntime
// (a nested pipeline) implement this interface, enabling unlimited nesting:
//
//   Runtime (RuntimeHost)
//     └─ ServiceA
//     └─ SubService (owns SubRuntime)
//          └─ SubRuntime (RuntimeHost)
//               └─ ServiceB  ← can call next(), nextAsync(), createSubRuntime()
//               └─ AnotherSubService (owns a deeper SubRuntime)
//                    └─ SubRuntime ...
//
// This replaces the earlier SubPipeline spike, which did not allow next() to
// be called inside the nested pipeline.
class RuntimeHost
{
public:
  virtual ~RuntimeHost() = default;

  // Drive the pipeline from `svc` onward (skipping `svc` itself when
  // advanceBefore=true, which is the next() / nextAsync() case).
  virtual Data processFrom(const Service& svc, Data data,
                           bool advanceBefore = true,
                           std::function<void(Data)> callback = nullptr) = 0;

  /** The run currently calling a service, if any. */
  virtual const ProcessContext* currentContext() const { return nullptr; }

  // Whether a call's reports carry the values going in and out — Capture
  // mode, switched by someone building the board and never saved. A host that
  // does not know says no: what passes inside a run stays private by default.
  virtual bool capturesCalls() const { return false; }

  /** Execute one explicit late continuation under the context it captured. */
  virtual Data withContext(const ProcessContext&, std::function<Data()> fn)
  {
    return fn();
  }

  // Schedule processFrom to run on the host's event loop (non-blocking).
  virtual void scheduleProcessFrom(const Service& svc, Data data,
                                   bool advanceBefore = true) = 0;

  // Between these two, nothing the host's services run is freed: what an edit
  // replaced meanwhile is kept. Realtime-safe. See HostUse.
  virtual void beginUse() const {}
  virtual void endUse() const {}
  // Takes what an edit replaced, to free it once nobody is in between, on a
  // thread that may wait. Nobody may be able to reach it any more but those who
  // already have. A host that runs nothing meanwhile lets go of it at once.
  virtual void retire(std::shared_ptr<const void> replaced) {}

  // Run `fn` on the host's event loop — the thread pipelines run on. Safe to
  // call from any thread; it may allocate, so not from a realtime one (see
  // RealtimeWakeup for how a realtime thread gets here).
  virtual void post(std::function<void()> fn) = 0;

  // True if `svc` belongs to this host's immediate service list.
  virtual bool isConnected(const Service& svc) const = 0;

  // Send data / notification upstream (toward the board / WebSocket layer).
  virtual void sendData(Data data, MessagePurpose purpose,
                        const std::string& sender,
                        std::function<void(Data)> callback = nullptr) = 0;

  // Record something about the run in progress. Unlike a notification, which
  // exists for whoever is watching and may be dropped when nobody is, an entry
  // has to survive with nobody attached — a board running unwatched is exactly
  // the case a log is for.
  virtual void log(const Service& svc, LogLevel level, const std::string& event,
                   const nlohmann::json& data = nullptr) = 0;

  // Pass an entry a nested pipeline produced outward, unchanged. Distinct from
  // log() because the entry already names its own run and service: re-deriving
  // those here would relabel work done inside a sub-pipeline as the work of the
  // service hosting it, which is the nesting the entry exists to record.
  virtual void forwardLog(const LogEntry& entry) = 0;

  // Close the process lifecycle bracket for `svc` (send "call-process-finished"
  // with `data`).  Called by Service::emit when deferred async work completes,
  // so a host that surfaces a per-service processing indicator can bracket the
  // real duration.  Hosts without such an indicator may ignore it.
  virtual void notifyProcessFinished(const Service& svc, const Data& data) = 0;

  // The runtime's secrets, for a service that has a credential to send.
  //
  // A service holds the reference it was configured with and asks here for the
  // value, naming where it is about to send it. What comes back is used and
  // dropped: assigning it to state would put it back on the path a board is
  // saved from, which is the whole thing this arrangement exists to prevent.
  //
  // A nested pipeline answers with the secrets of the runtime around it. It is
  // provisioned by nobody — no create payload reaches it — so its own would
  // always be empty, and a credential service could only ever be used at the
  // top level.
  virtual SecretVault& secrets() = 0;

  // The runtime's assets, for a service that consumes content by reference.
  //
  // A service holds `hkp-asset://<id>` and resolves it here at the moment it
  // uses it, so an asset edited while the board runs is what the next use gets.
  // The content is used and dropped, never put into state. A nested pipeline
  // answers with the store of the runtime around it, for the reason secrets do.
  // Null where the host has none.
  virtual AssetStore* assets() { return nullptr; }

  // The cells this pipeline's values may be held in.
  //
  // A pipeline pass carries one value and ends; anything that has to survive
  // until a *different* pipeline runs has nowhere to live. A store gives it a
  // name, and whoever owns the pipelines that must share decides which store
  // they see — which is what keeps the sharing scoped to the arrangement that
  // needs it rather than being ambient across a runtime.
  //
  // A nested pipeline answers with the store the service hosting it gave it,
  // and otherwise with its parent's — so a slot named inside a sub-pipeline
  // reaches the nearest owner that declared one.
  virtual SlotStore& slots() = 0;

  // Gives a service a path on the runtime server's own port. The handle holds
  // the address clients are pointed at, and the path is the service's until
  // the handle is released. It is empty when the server this runtime runs in
  // serves no mounts, in which case a service that needs an endpoint binds a
  // port of its own. A connection to that path is handed to `adopter`.
  //
  // `name` is what the mount is called: with the board and the runtime it is
  // what the address is derived from, so the same name gets the same address
  // after a restart. A nested pipeline's mounts belong to the runtime around it.
  virtual MountHandle mountEndpoint(const std::string& name, MountAdopter adopter)
  {
    return {};
  }

  // Instantiate a new SubRuntime from a JSON array of service-config objects.
  // ownerInParent is the service in this host that owns the new SubRuntime.
  virtual std::shared_ptr<SubRuntime> createSubRuntime(
      const Service& ownerInParent,
      const json& servicesConfig) = 0;
};

// Holds in place what the services of a host run, for as long as it stands.
// Without a host it does nothing.
class HostUse
{
public:
  HostUse() = default;
  explicit HostUse(const RuntimeHost* host)
    : m_host(host)
  {
    if (m_host)
    {
      m_host->beginUse();
    }
  }
  ~HostUse()
  {
    if (m_host)
    {
      m_host->endUse();
    }
  }
  HostUse(HostUse&& other) noexcept : m_host(std::exchange(other.m_host, nullptr)) {}
  HostUse& operator=(HostUse&&) = delete;

private:
  const RuntimeHost* m_host = nullptr;
};

} // namespace hkp
