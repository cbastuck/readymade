#pragma once

#include <atomic>
#include <memory>
#include <mutex>
#include <vector>

#include <types/types.h>
#include <types/message.h>

#include "./uuid.h"
#include "./process_context.h"
#include "./runtime_host.h"
#include "./service_list.h"

namespace hkp
{

class App;
class Service;
class SubRuntime;
class WebsocketServer;
class RuntimeConfiguration;

class Runtime : public RuntimeHost, public std::enable_shared_from_this<Runtime>
{
public:
  Runtime(
    OwnsMe<App> owner,
    const std::string& runtimeId=generateUUID(), 
    const std::string& runtimeName="");
  ~Runtime();

  void loadFromDisk(const std::string& path);
  void load(const json& buffer);
  void load(const RuntimeConfiguration& config);

  RuntimeConfiguration getConfiguration() const;
  
  json configureService(const std::string &instanceId, json config,
                        const ProcessContext* context = nullptr);

  // The values for the references this runtime's services carry, held apart
  // from every service's state and reachable only through here.
  SecretVault& secrets() override { return m_vault; }

  // The descriptors of the assets this runtime's services reference, and the
  // content they resolve to.
  AssetStore* assets() override { return &m_assets; }

  // Takes in descriptors, or null for an asset that was deleted. Merges, like
  // secrets, because a client edits one asset at a time.
  void setAssets(const std::map<std::string, nlohmann::json>& entries)
  {
    m_assets.merge(entries);
  }

  // The cells services in this runtime hold values in between passes.
  //
  // A runtime is the outermost thing a slot name can mean, so two services
  // that name the same slot and are given nothing more specific share this one.
  SlotStore& slots() override { return m_slots; }

  // Takes in values for references this runtime's services already hold.
  //
  // Merges rather than replaces, because this is what a client editing one
  // entry sends, and what a client re-pushes after a restart. Replacing on a
  // partial push would strip credentials from services nobody touched.
  void setSecrets(const std::map<std::string, SecretEntry>& entries)
  {
    m_vault.merge(entries);
  }

  json getServiceState(const std::string &instanceId) const;
  json getServices() const;

  // Without a context this is board work: nobody outside asked for it. See
  // processFrom for what run that is.
  Data process(Data data);
  Data process(Data data, const ProcessContext& context);

  // Runs the pipeline starting **at** a named service rather than after it.
  //
  // processFrom() exists for a service handing work onward — it means "carry on
  // behind me", so by default it advances past the caller. This is the other
  // question: something outside the pipeline wants one service to do its job
  // with a given payload, and that service must actually run. Throws when the
  // runtime holds no service by that id.
  Data processAt(const std::string& instanceId, Data data);
  Data processAt(const std::string& instanceId, Data data,
                 const ProcessContext& context);
  // Whether `processAt` has somewhere to begin for this address: one of this
  // runtime's own services, or a scope among them to walk the rest of it.
  bool holdsService(const std::string& instanceId) const;

  // ── RuntimeHost overrides ────────────────────────────────────────────────
  // Null, and nothing run, when the service is no longer here: one that still
  // emits as it is removed has nothing after it.
  Data processFrom(const Service &service, Data data, bool advanceBefore=true, std::function<void(Data)> callback = nullptr) override;
  const ProcessContext* currentContext() const override;
  Data withContext(const ProcessContext& context, std::function<Data()> fn) override;
  void scheduleProcessFrom(const Service &service, Data data, bool advanceBefore=true) override;
  void post(std::function<void()> fn) override;
  void beginUse() const override { m_services.acquire(); }
  void endUse() const override { m_services.release(); }
  void retire(std::shared_ptr<const void> replaced) override { m_services.retire(std::move(replaced)); }
  bool isConnected(const Service &svc) const override;
  void sendData(Data data, MessagePurpose purpose, const std::string& sender, std::function<void(Data)> callback = nullptr) override;
  void notifyProcessFinished(const Service& svc, const Data& data) override;
  MountHandle mountEndpoint(const std::string& name, MountAdopter adopter) override;
  void log(const Service& svc, LogLevel level, const std::string& event,
           const nlohmann::json& data = nullptr) override;
  void forwardLog(const LogEntry& entry) override;

  // Where this runtime's entries go. The server registers one to carry them to
  // the board's coordinator.
  void registerLogTarget(std::function<void(const LogEntry&)> target);

  // Whether log entries may carry their `data` payload. Off unless a board
  // turns it on, because `data` is the one free-form field and therefore the
  // only place a service can record something it did not mean to.
  void setLogData(bool enabled) { m_logData = enabled; }
  void setLogging(bool enabled) { m_logging = enabled; }
  void setLogLevel(LogLevel level) { m_logLevel = level; }
  bool isLogging() const { return m_logging; }

  // Capture mode: whether call reports carry their values (lifecycleNotification).
  // Set while the board runs and never part of its configuration, so a runtime
  // always starts without it. Read from whichever thread a service runs on.
  void setCapture(bool enabled) { m_capture.store(enabled, std::memory_order_relaxed); }
  bool capturesCalls() const override { return m_capture.load(std::memory_order_relaxed); }

  // Create a SubRuntime from a JSON array of service-config objects.
  // Services are parented to the SubRuntime (not this Runtime) so that
  // next() / nextAsync() work correctly inside the nested pipeline.
  std::shared_ptr<SubRuntime> createSubRuntime(const Service& ownerInParent,
                                               const json& servicesConfig) override;

  void processScheduled();

  // Handles a raw notification-WebSocket frame routed here by the Server's WS
  // layer (after the connection bound itself to this runtime via the protocol
  // handshake). Binary frames are YAS-encoded messages; text frames are JSON.
  // `caller` is whoever opened the socket the message arrived on, as the
  // server verified them; nobody where it let the socket in without a token.
  void onWebSocketMessage(const std::string& message, bool isBinary,
                          const Caller& caller = Caller());

  json appendService(const ServiceConfiguration& newService);
  bool insertService(std::shared_ptr<Service> newService, std::shared_ptr<Service> predecessor = nullptr);
  bool removeService(const std::string& instanceId);

  bool rearrangeServices(const std::vector<std::string>& newOrder);

  // The service an address names, flat or scoped.
  //
  // The flat list is asked first, so an instanceId that happens to contain a
  // dot is still that service rather than a path into something else. Only
  // when no service carries the whole address is it read as one — see
  // address.h. Null when nothing claims it.
  std::shared_ptr<Service> resolveService(const std::string& address) const;

  inline const std::string &getId() const { return m_runtimeId; }
  // Which of the server's runtimes the id is unique among; see App.
  inline const std::string &getSpace() const { return m_space; }
  /** See RuntimeConfiguration::garbageCollected. False means persist. */
  inline bool isGarbageCollected() const { return m_garbageCollected; }
  inline const std::string &getName() const { return m_runtimeName; }

  inline void setBoardName(const std::string &name) { m_boardName = name; }
  inline const std::string& getBoardName() const { return m_boardName; } 

private:
  // The service of that name in the list as it is now, or null.
  std::shared_ptr<Service> findServiceById(const std::string& instanceId) const;
  // Calls the services from `first` on. `services` is the list the run on this
  // thread goes through and `run` the run, both held by the caller.
  struct RunResult
  {
    Data data;
    bool stopped; // a service stopped it, handed it to a worker, or it ran out of time
  };
  RunResult runServices(const ServiceList::Services& services,
                        ServiceList::Services::const_iterator first, Data data,
                        const ProcessContext& run);
  void reclaimLater();

  std::string replaceHostWithExternalAddress(std::string url) const;
  std::string getRuntimeUrl() const;
  void sendServiceLifecycleNotification(const Service& service, const std::string& state, const Data& data);

  // Sends what a run came to, once, when its outermost call ends. `awaited` is
  // the request it answers, if any; `callback` waits for the listener's answer.
  void passOn(const Data& result, const std::string& awaited,
              std::function<void(Data)> callback = nullptr);
  // The run work begun by nobody is done in; see m_boardRun.
  std::shared_ptr<const ProcessContext> autonomousRun() const;

  void onSessionJSONData(json msg, const Caller& caller);
  void onSessionBinaryData(Data data, MessageHeader header, const Caller& caller);
  
  bool storePendingCallback(const std::string& requestId, std::function<void(Data)> callback);
  std::function<void(Data)> findAndRemovePendingCallback(const std::string& requestId);

private:
  OwnsMe<App> m_app;
  std::string m_runtimeId;
  std::string m_space;
  bool m_garbageCollected = false;
  std::string m_runtimeName;
  std::string m_boardName;
  ServiceList m_services;
  SecretVault m_vault;
  AssetStore m_assets;
  SlotStore m_slots;
  std::vector<RuntimeInput> m_inputs;
  // The run of what this runtime does by itself: a source emitting, a service
  // reporting outside a call. One for the runtime's lifetime rather than one
  // per emission, because the emissions are the hot path — an audio source
  // hands on a buffer a hundred times a second, a meter reports as often —
  // and an identity of its own for each would cost an id and its allocations
  // every time. A board that keeps a log gets a run per emission all the same;
  // see autonomousRun.
  //
  // The call in progress is not kept here: it is the calling thread's, see
  // currentContext.
  std::shared_ptr<const ProcessContext> m_boardRun;
  bool m_logData = false;
  bool m_logging = false;
  std::atomic<bool> m_capture{false};
  LogLevel m_logLevel = LogLevel::Info;
  std::vector<std::function<void(const LogEntry&)>> m_logTargets;
  std::array<std::function<void()>, 100> m_scheduledProcesses;

  struct PendingResolve {
    std::string requestId;
    std::function<void(Data)> callback;
  };
  std::mutex m_pendingMutex; // runs end, and answers arrive, on several threads
  std::array<PendingResolve, 8> m_pendingResolve;
};

}
