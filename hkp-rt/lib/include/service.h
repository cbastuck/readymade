#pragma once

#include <atomic>
#include <memory>
#include <mutex>
#include <vector>

#include <types/types.h>
#include <log_entry.h>
#include <mounts.h>

namespace hkp {

class Runtime;
class SubRuntime;
class RuntimeHost;
struct ProcessContext;

class Service
{
public:
  Service(const std::string& instanceName = "");
  Service(const std::string& instanceId, const std::string& instanceName);
  virtual json configure(Data data);
  virtual json getState() const;

  Data startProcess(const Data& data = Undefined());

  // Attach this service to a host (Runtime or SubRuntime).
  // setParentRuntime is a convenience overload kept for backward compatibility.
  void setParentHost(RuntimeHost& host);
  void setParentRuntime(Runtime& runtime);

  // The host this service is attached to, or null before it has one.
  //
  // A service that has a credential to send needs the runtime's secrets, and a
  // service in a nested pipeline needs the ones the pipeline delegates to.
  // Both come from here.
  RuntimeHost* parentHost() const { return m_host; }

  Data next(Data data = Undefined(), bool immediately = true);
  // Runs the services that follow on the calling thread, which may be one of the
  // service's own, and gives the result to `callback`.
  void nextAsync(Data data = Undefined(), std::function<void(Data)> callback = nullptr);
  Data nextInRun(Data data, const ProcessContext& context,
                 std::function<void(Data)> callback = nullptr);
  bool isConnected() const;

  // ── Sub-runtime support ──────────────────────────────────────────────────
  // Create a nested pipeline from a JSON array of service configs.
  // Services are instantiated via the parent runtime's registry and parented
  // to the new SubRuntime so that next() / nextAsync() work inside it.
  // See sub_runtime.h for the config schema and usage.
  //
  //   Published<SubRuntime> m_pipeline{*this};   // published.h
  //
  //   // configure():
  //   m_pipeline.publish(createSubRuntime((*j)["pipeline"]));
  //
  //   // process():
  //   return m_pipeline.view()->process(data);
  //
  std::shared_ptr<SubRuntime> createSubRuntime(const json& servicesConfig);

  // ── Multi-emit support ───────────────────────────────────────────────────
  // Push a partial result through the rest of the outer pipeline without
  // ending the current process() call.  The services that follow run on the
  // calling thread, which may be a background one.
  // Equivalent to nextAsync() but communicates intent: this service produces
  // more than one output for a single input.  emit() also closes the process
  // lifecycle bracket for this service (sends "call-process-finished" with the
  // result), so a service that deferCompletion()'d has its processing indicator
  // reflect the true end of the async work rather than the instant return.
  void emit(Data partialResult);

  // Runtime-facing: returns true (and resets) if the most recent process() call
  // deferred its completion via deferCompletion().  The runtime uses this to
  // withhold the synchronous "call-process-finished" for that call — emit()
  // sends it later, when the deferred work actually finishes.
  bool takeProcessDeferred();

  inline const std::string &getId() const { return m_instanceId; }
  inline const std::string &getName() const { return m_instanceName; }
  virtual std::string getServiceId() const = 0;

  // Called by the host (a Runtime or a SubRuntime) before this service goes —
  // alone or with everything around it — while the service is still in the
  // host's list. A service that drives the pipeline from a thread of its own
  // ends that thread here, so its final emit() finds a live host rather than
  // half-destroyed state. May be called more than once.
  //
  // By default the services nested in this one are shut down. A service that
  // overrides this and holds a pipeline as well ends its own threads first and
  // then calls Service::shutdown().
  virtual void shutdown();

  // Inputs are a static property of a service, and are not supposed to change through lifetime.
  // Usually services don't provide additional inputs, examples that do are websocket_server_service.h,
  // or in general any "-T-shaped" service.
  virtual std::vector<ExternalServiceInput> getExternalInputs() const;

  virtual Data process(Data data = Undefined()) = 0;

  // The service one segment of a scoped address names inside this one.
  //
  // Only a service holding a pipeline answers: it is what lets an address
  // reach past the runtime's flat list into what a scope contains. A service
  // with several pipelines searches them in declaration order. See address.h.
  virtual std::shared_ptr<Service> findNested(const std::string& instanceId) const;

  // Runs from a service inside this one to the end of the pipeline holding it,
  // the way processAt does at the top level. Answers Undefined where this
  // service holds no pipeline that can be entered.
  //
  // Only a service whose pipeline is a chain answers. An endpoint's entries
  // and a Tracks branch are driven by the thing that owns them — a request
  // arriving, a fan-out — so entering one from outside would run half of an
  // arrangement whose other half never happened. Those stay readable and
  // configurable by address without being enterable by one.
  virtual bool processNested(const std::string& address, Data data, Data& result);

protected:
  virtual bool supportsSubservices() const;
  virtual bool onBypassChanged(bool bypass);
  json& mergeBypassState(json &state) const;
  void sendNotification(const Data& params) const;

  // Record something about the run in progress. The run and this service are
  // taken from the call the host is inside, so a service says only what
  // happened. Dropped when nothing is collecting, or outside a call.
  void log(LogLevel level, const std::string& event,
           const nlohmann::json& data = nullptr) const;
  void setBypass(bool bypass);
  bool isBypass() const;

  // Call from process() (as the return value) when the real output will be
  // produced later via emit() on a worker thread.  Returns Null() to stop the
  // synchronous push and marks the call deferred so the runtime withholds the
  // "call-process-finished" lifecycle event until emit() actually delivers.
  Data deferCompletion();

  // Call from the worker when a deferred call is over with nothing to pass on
  // — it produced nothing, or it failed. emit() is how such a call ends when
  // there is a result; this is how it ends otherwise, so that the processing
  // bracket closes and the run the call was made in is given up. Does nothing
  // when emit() already ended it.
  void endDeferred();

  // A path on the runtime server's own port for this service, held for as
  // long as the handle is; empty when the server serves none. See
  // RuntimeHost::mountEndpoint.
  MountHandle mountEndpoint(const std::string& name, MountAdopter adopter);

  json mergeStateWith(const json& update) const
  {
    auto state = Service::getState();
    state.update(update);
    return state;
  }

private:
  RuntimeHost* m_host = nullptr;
  // Set by deferCompletion(), consumed by the runtime's processFrom right after
  // process() returns — both on the pipeline thread, so a plain bool is enough
  // (emit(), which runs on the worker, never touches it).
  bool m_processDeferred = false;
  // One-shot authority captured by deferCompletion(). Further emissions are
  // autonomous board work, not delegation of the person who began this call.
  //
  // Written on the pipeline thread and read and consumed on the worker, so it
  // is only touched under its mutex. `open` is what the paths
  // that report many times a second look at first: a service that never
  // defers never takes the lock.
  //
  // A copy of a service is in no call, whatever the one it was made from is
  // in the middle of — so copying carries none of this over.
  struct DeferredCall
  {
    std::shared_ptr<const ProcessContext> context;
    mutable std::mutex mutex;
    std::atomic<bool> open{false};

    DeferredCall() = default;
    DeferredCall(const DeferredCall&) {}
    DeferredCall& operator=(const DeferredCall&) { return *this; }
  };
  DeferredCall m_deferred;

  // The pipelines made by createSubRuntime, for shutdown() to reach. Their
  // owner is the service holding them, so one it has replaced is gone.
  std::vector<std::weak_ptr<SubRuntime>> m_subRuntimes;

  // The run a deferred call is still open in, if one is.
  std::shared_ptr<const ProcessContext> deferredContext() const;
  // Ends the deferred call, answering whether one was open and in which run.
  bool takeDeferred(std::shared_ptr<const ProcessContext>& context);

protected:
  std::string m_instanceName;
  std::string m_instanceId;
  std::optional<bool> m_bypass;
};

}
