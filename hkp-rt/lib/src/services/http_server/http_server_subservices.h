#pragma once

#include <algorithm>
#include <map>
#include <mutex>
#include <string>

#include <optional>
#include <vector>

#include <iostream>
#include <vector>

#include <types/types.h>
#include <service.h>
#include <types/data.h>
#include <slot_store.h>

#include "../../published.h"
#include "../../sub_runtime.h"
#include "../../common/stream_broadcast.h"
#include "./endpoint_connection.h"

/**
 * Service Documentation
 * Service ID: http-server-subservices
 * Service Name: HttpServerSubservices
 * Runtime: hkp-rt
 * Modes: none — the entry points a board declares say what it is for
 * Key Config: host/port/onProcess/onRequest
 * IO: in=request envelope -> out=response envelope
 * Arrays: not primary
 * Binary: depends on endpoint + nested services
 * MixedData: native in runtime (service-dependent usage)
 *
 * An answer whose `body` is an `hkp-asset://<id>` reference is sent as that
 * asset's content, resolved from the runtime's asset store when the answer is
 * written, with the asset's media type unless `meta` names one.
 *
 * **There are two ways in, and a board names the ones it uses.** `onRequest` is
 * a caller arriving; `onProcess` is a pass of the board's own chain. Each is a
 * pipeline of its own, because they are different jobs:
 *
 *     { "onRequest": [ … ] }                      requests; a pass goes through
 *     { "onProcess": [ … ] }                      passes; the board answers
 *     { "onProcess": [ … ], "onRequest": [ … ] }  both, separately
 *     { "pipeline":  [ … ] }                      one pipeline, entered from both
 *
 * **Declaring `onRequest` is what takes the answer away from the chain.** With
 * one, that pipeline is the handler and what it returns is what the caller
 * gets; the services after this one still run — that is where a board acts on
 * having served a request — but after the answer is decided. Without one, the
 * request flows into the services after this one and whatever they return is
 * the answer, which is the inversion of control this service is built around.
 *
 * So an endpoint can have something to run on a pass without silently becoming
 * an HTTP handler, which is what a single unnamed pipeline could not express:
 * having one at all decided who answered.
 *
 * **A value does not survive between the two on its own.** They are separate
 * pipelines, and a pass ends where it ends — so an endpoint that publishes what
 * the board last handed it holds that value in a slot (see `hold`), in cells
 * this service owns and lends to both of its pipelines. Legacy boards say the
 * same thing as `mode: "process_on_data"`, which is this arrangement built in
 * and unnamed; `entryFor` is where the older spellings are read.
 *
 * **A stream is the one answer that keeps coming.** With `stream` declared,
 *
 *     { "stream": { "path": "/live.mp3", "contentType": "audio/mpeg" } }
 *
 * a GET on that path is not a request to answer but a listener to keep: the
 * connection stays open, and what every pass produces — `onProcess`'s result,
 * or the pass's input where there is no `onProcess` — is written to it, and to
 * every other caller on that path, as it happens. There is one stream, not one
 * per listener; a listener joining late starts with the last `burstBytes` of
 * it, and one falling more than `maxQueueBytes` behind loses the oldest of what
 * it has not been sent yet rather than holding up anyone else. One that stops
 * reading altogether for `stallTimeoutMs` is let go. Bytes, strings
 * and MixedData's binary are streamed; anything else a pass produces is not.
 *
 * **A connection gives the endpoint to one client.** With `connection` declared,
 *
 *     { "connection": { "path": "/connect", "exclusive": true, "open": ["/ui"] } }
 *
 * a WebSocket opened on that path is the connection, and whoever opens it has
 * the endpoint until they leave. Each message `{ "type": "render", … }` runs
 * `onRequest` as a `POST /render` with the rest of the message as its body, and
 * the answers go back on the socket in order. Meanwhile other callers get a 409
 * naming the client, over HTTP too, except on the paths in `open`. Configuring
 * `{ "closeConnection": true }` ends it. The services behind the endpoint know
 * nothing of this: see EndpointConnection.
 */
namespace hkp {

class Session;
class HttpServerImpl;

// What an endpoint declares about its stream (see HttpServerSubservices).
struct HttpStreamConfig
{
  std::string path;
  std::string contentType = "application/octet-stream";
  std::size_t burstBytes = 0;
  std::size_t maxQueueBytes = 32 * 1024;
  // How long a write may wait on a caller that has stopped reading before the
  // caller is no longer counted as listening.
  std::size_t stallTimeoutMs = 5000;

  bool operator==(const HttpStreamConfig&) const = default;
};

// The stream a `stream` value declares, or nothing where it declares none — a
// value that is not an object, or names no path.
std::optional<HttpStreamConfig> parseHttpStreamConfig(const nlohmann::json& value);

// The headers a pipeline is shown, out of the ones a request carried.
//
// `forward` unset forwards everything, which is what a board that has not
// thought about it gets; a list forwards only what it names, and an empty list
// forwards none. Names are compared lower-cased, as HTTP header names compare.
//
// Free rather than a member so the decision can be checked without standing up
// a server and making a request to it.
inline nlohmann::json filterRequestHeaders(
    const std::map<std::string, std::string>& carried,
    const std::optional<std::vector<std::string>>& forward)
{
  nlohmann::json headers = nlohmann::json::object();
  for (const auto& [name, value] : carried)
  {
    if (forward && std::find(forward->begin(), forward->end(), name) == forward->end())
    {
      continue;
    }
    headers[name] = value;
  }
  return headers;
}

// The two ways into this service, named.
//
// `onProcess` is a pass of the board's own chain arriving; `onRequest` is a
// caller. They are declared as separate pipelines because they are separate
// jobs — which is what the `mode` flag was standing in for, badly: one unnamed
// list could not say what it was for, so a flag beside it had to.
enum class HttpEntry
{
  kOnProcess,
  kOnRequest
};

class HttpServerSubservices : public Service
{
public:
  static std::string serviceId() { return "http-server-subservices"; }
  static std::vector<std::string> capabilities() { return {"subservices"}; }

  explicit HttpServerSubservices(const std::string& instanceId,
                                 EndpointConnection::Times connectionTimes = {});
  ~HttpServerSubservices();

  // The threads answering requests run the services nested here, and those
  // after this one.
  void shutdown() override;

  json configure(Data data) override;
  std::string getServiceId() const override;
  json getState() const override;
  Data process(Data data) override;

protected:
  bool supportsSubservices() const override { return true; }
  bool onBypassChanged(bool bypass) override;

  void onNewSession(std::shared_ptr<Session> session,
                    const std::string& path,
                    const std::string& method,
                    bool awaitResponse = true);

private:
  // One pipeline this endpoint owns: what a board declared for it, and what is
  // running. Held together because a rebuild reads one to make the other.
  struct Pipeline
  {
    explicit Pipeline(const Service& owner) : runtime(owner) {}
    std::vector<json> config;
    Published<SubRuntime> runtime;
  };

  bool start();
  bool stop();
  void syncSubserviceStates(Pipeline& pipeline);
  void rebuildSubservices(Pipeline& pipeline);
  // The four edit verbs, applied to whichever pipeline was named.
  void editPipeline(Pipeline& pipeline, const json& payload);
  Pipeline& entryPipeline(HttpEntry entry);
  // The pipeline one side enters through, or an empty view where it has none.
  Published<SubRuntime>::View entryFor(HttpEntry entry) const;

public:
  // The nested service a scoped address names, searching every pipeline this
  // endpoint owns. The two entries are separate pipelines rather than branches
  // of one, so an instanceId used in both resolves to whichever is searched
  // first.
  std::shared_ptr<Service> findNested(const std::string& instanceId) const override;

private:
  static json pipelineState(const Pipeline& pipeline);

  // Whether this request is a caller joining the stream; takes it over if so.
  bool joinStream(const std::shared_ptr<Session>& session, const std::string& requestPath,
                  const std::string& method);
  void publishToStream(const Data& data);

  // Whether this request is about the connection — asking for it, or refused
  // because of it; answers it if so.
  bool answeredByConnection(const std::shared_ptr<Session>& session, const std::string& requestPath);
  // A message of the connected client, see EndpointConnection::Run.
  void runMessage(const std::string& type, const json& body, const json& headers,
                  const std::function<void(const Data&)>& reply);
  // What `onRequest` makes of a request, or nothing without such a pipeline.
  std::optional<Data> handle(const Data& request, const ProcessContext& run);

  // An answer whose `body` is an `hkp-asset://` reference, with the asset's
  // content in its place and its media type unless the answer names one.
  // Resolved as the answer is written, so what the endpoint serves is whatever
  // the asset holds now. One that does not resolve becomes a 500 naming the
  // asset and why, and is reported: sending the reference itself as the page
  // would be a quieter failure, and a worse one.
  Data resolveAssetBody(const Data& answer);

private:
  std::shared_ptr<HttpServerImpl> m_impl;
  // How a board that predates named entry points says which side enters the one
  // pipeline it declares. Still accepted; entryFor is the whole of what it
  // means now.
  std::string m_mode;
  // Which way the board declared its pipelines. State reports what was
  // declared, never a canonical form.
  bool m_named = false;
  // Which of a request's headers the pipeline is shown; unset forwards all.
  //
  // Headers are where a caller puts a credential, and `meta` goes wherever the
  // pipeline takes it — including into a board, if a service is wired to write
  // it there. Naming the ones a board actually reads is how it stops carrying
  // the ones it does not: an empty list forwards none, and no list at all
  // forwards everything, which is what a board that has not thought about it
  // gets.
  std::optional<std::vector<std::string>> m_forwardHeaders;
  // The one pipeline a legacy board declares, entered from whichever side its
  // `mode` says.
  Pipeline m_legacy{*this};
  Pipeline m_onProcess{*this};
  Pipeline m_onRequest{*this};
  // The cells this endpoint's pipelines hold values in.
  //
  // Owned here because the two entry points are pipelines that never meet: a
  // value one of them produces has nowhere to live until the other runs. One
  // store per endpoint is also what keeps the names in it private, so two
  // endpoints on a runtime may both call a slot `document`.
  SlotStore m_slots;
  // Reachable LAN address of the running server, published so facade widgets
  // (QR code / status) can present a scannable link. Empty while stopped.
  std::string m_host;
  std::string m_url;
  // Read on the server's thread as callers arrive, written by configure().
  mutable std::mutex m_streamMutex;
  std::optional<HttpStreamConfig> m_stream;
  // The most recent chunk, which is what a Range probe is answered from.
  StreamChunk m_lastChunk;
  StreamBroadcast m_broadcast;
  // Guarded by m_streamMutex too, and for the same reason.
  std::optional<EndpointConnectionConfig> m_connectionConfig;
  std::shared_ptr<EndpointConnection> m_connection;
  // What this endpoint's mount is called; empty means its own id. With the
  // board and the runtime it is what the address is derived from.
  std::string m_mountName;
  // The live mount, when the runtime server serves this endpoint. Holds the
  // name it was made under, which configuration may since have changed.
  MountHandle m_mount;
  std::string mountName() const { return m_mountName.empty() ? getId() : m_mountName; }
  MountHandle claimMount(const std::string& name);
};

} // namespace hkp
