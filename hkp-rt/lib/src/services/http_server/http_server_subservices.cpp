#include "./http_server_subservices.h"
#include "../../process_context.h"

#include "../../mount.h"

#include <boost/beast.hpp>
#include <boost/asio/strand.hpp>
#include <boost/json.hpp>

#include "./http_server_impl.h"
#include "./http_listener.h"
#include "./http_session.h"
#include "./http_stream_listener.h"
#include "./request_decode.h"
#include "../../uuid.h"
#include "../../runtime_host.h"

#include <algorithm>
#include <optional>
#include <string>
#include <thread>

#if !defined(_WIN32)
#include <ifaddrs.h>
#include <net/if.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#endif

namespace beast = boost::beast;
namespace http = beast::http;
namespace net = boost::asio;
using tcp = net::ip::tcp;

namespace {

// Best-effort primary LAN IPv4, so the running server can advertise a link that
// other devices on the same network can reach (it binds 0.0.0.0). Prefers the
// Wi-Fi interface (en0 on Apple platforms). Falls back to loopback.
std::string primaryIPv4()
{
  std::string result = "127.0.0.1";
#if !defined(_WIN32)
  struct ifaddrs* ifaddr = nullptr;
  if (getifaddrs(&ifaddr) == -1)
  {
    return result;
  }
  bool foundPreferred = false;
  for (struct ifaddrs* ifa = ifaddr; ifa != nullptr; ifa = ifa->ifa_next)
  {
    if (!ifa->ifa_addr || ifa->ifa_addr->sa_family != AF_INET)
    {
      continue;
    }
    if (!(ifa->ifa_flags & IFF_UP) || (ifa->ifa_flags & IFF_LOOPBACK))
    {
      continue;
    }
    char buf[INET_ADDRSTRLEN] = {0};
    auto* sin = reinterpret_cast<struct sockaddr_in*>(ifa->ifa_addr);
    if (!inet_ntop(AF_INET, &sin->sin_addr, buf, sizeof(buf)))
    {
      continue;
    }
    const std::string name = ifa->ifa_name ? ifa->ifa_name : "";
    if (!foundPreferred)
    {
      result = buf; // first non-loopback candidate
    }
    if (name == "en0") // Wi-Fi on iOS/macOS — strongly preferred
    {
      result = buf;
      foundPreferred = true;
      break;
    }
  }
  freeifaddrs(ifaddr);
#endif
  return result;
}

// Where a player connects to the stream: its path under the endpoint's
// address. A bound server's address ends in a slash and a mount's does not, so
// the two are joined rather than appended. Empty while there is no address.
std::string streamUrlAt(const std::string& base, const std::string& path)
{
  if (base.empty())
  {
    return {};
  }
  const bool slashed = base.back() == '/';
  const std::string relative = !path.empty() && path.front() == '/' ? path.substr(1) : path;
  return slashed ? base + relative : base + "/" + relative;
}

} // namespace

namespace hkp {

using namespace request_decode;

std::optional<HttpStreamConfig> parseHttpStreamConfig(const nlohmann::json& value)
{
  if (!value.is_object() || !value.contains("path") || !value["path"].is_string())
  {
    return std::nullopt;
  }
  HttpStreamConfig config;
  config.path = value["path"].get<std::string>();
  if (config.path.empty())
  {
    return std::nullopt;
  }
  // Compared against a request's path, which always starts with one.
  if (config.path.front() != '/')
  {
    config.path.insert(config.path.begin(), '/');
  }
  if (value.contains("contentType") && value["contentType"].is_string()
      && !value["contentType"].get<std::string>().empty())
  {
    config.contentType = value["contentType"].get<std::string>();
  }
  // Integers as JSON writes them are signed; only a negative one is refused.
  const auto bytesOf = [&value](const char* key) -> std::optional<std::size_t> {
    if (!value.contains(key) || !value[key].is_number_integer() || value[key].get<int64_t>() < 0)
    {
      return std::nullopt;
    }
    return static_cast<std::size_t>(value[key].get<int64_t>());
  };
  if (auto burst = bytesOf("burstBytes"))
  {
    config.burstBytes = *burst;
  }
  if (auto queue = bytesOf("maxQueueBytes"); queue && *queue > 0)
  {
    config.maxQueueBytes = *queue;
  }
  if (auto stall = bytesOf("stallTimeoutMs"); stall && *stall > 0)
  {
    config.stallTimeoutMs = *stall;
  }
  return config;
}

HttpServerSubservices::HttpServerSubservices(const std::string& instanceId,
                                             EndpointConnection::Times connectionTimes)
  : Service(instanceId, serviceId())
  , m_impl(std::make_shared<HttpServerImpl>())
{
  m_bypass = true; // Start in bypass mode
  // Where the nested pipeline is entered from. Alternatives:
  //   process_on_data — data from the outer chain is stored and served back to
  //     requests verbatim; the nested pipeline is not used.
  //   process_on_both — both entry points run the nested pipeline. It is a
  //     single ordered list either way, so a service inside it that needs to
  //     tell a request from a data arrival has to do so from the input.
  m_mode = "process_on_session";
  m_broadcast.onListenersChanged([this](std::size_t count) {
    sendNotification(json{{"listeners", count}});
  });
  m_connection = std::make_shared<EndpointConnection>(
    m_impl->getIOContext(),
    [this](const std::string& type, const json& body, const json& headers,
           const std::function<void(const Data&)>& reply) { runMessage(type, body, headers, reply); },
    [this]() { sendNotification(json{{"connectionStatus", m_connection->describe()}}); },
    connectionTimes);
  m_impl->setOnSessionOpenedCallback(
    [this](std::shared_ptr<Session> session, const std::string& path, const std::string& method) {
      onNewSession(session, path, method);
    }
  );
}

HttpServerSubservices::~HttpServerSubservices()
{
  HttpServerSubservices::shutdown();
}

void HttpServerSubservices::shutdown()
{
  m_broadcast.onListenersChanged(nullptr);
  m_mount.release();
  m_impl->stop();
  m_broadcast.closeAll();
  m_connection->abandon();
  Service::shutdown();
}

MountHandle HttpServerSubservices::claimMount(const std::string& name)
{
  // Held weakly: the mount must not keep this service's endpoint alive.
  std::weak_ptr<HttpServerImpl> held = m_impl;
  return mountEndpoint(name, [held](MountedConnection connection) {
    if (auto impl = held.lock())
    {
      impl->adopt(std::move(connection));
    }
  });
}

void HttpServerSubservices::onNewSession(std::shared_ptr<Session> session,
                                         const std::string& path,
                                         const std::string& method,
                                         bool awaitResponse)
{
  if (!session)
  {
    return;
  }

  // OPTIONS is a protocol-level concern (CORS preflight) — answer inline,
  // matching http-server, so cross-origin browser callers can POST JSON or
  // binary payloads directly to this endpoint.
  if (method == "OPTIONS")
  {
    session->sendCorsPreflightResponse();
    return;
  }

  // Describe the request the same way hkp-node's http-server-subservices does,
  // so a pipeline written for one runtime works on the other:
  //   meta.method / meta.path / meta.query / meta.headers, plus
  //   meta.contentType and meta.filename when the request carries a body.
  // The body then arrives in exactly one form — decoded as `body` when its
  // content type says what the bytes mean, raw as MixedData binary otherwise.
  json meta;
  std::string requestPath;
  json query;
  splitTarget(path, requestPath, query);

  if (answeredByConnection(session, requestPath) || joinStream(session, requestPath, method))
  {
    return;
  }
  meta["method"] = method;
  meta["path"]   = requestPath;
  meta["query"]  = query;
  // A caller that has to prove who it is does so in a header — a shared secret,
  // a signature, a bearer token — so a pipeline that cannot see them cannot
  // check one. What a board does not name, it does not receive.
  meta["headers"] =
      session ? filterRequestHeaders(session->getRequestHeaders(), m_forwardHeaders)
              : json::object();

  std::optional<json> decodedBody;
  BinaryData rawBody;

  if (session && (method == "POST" || method == "PUT" || method == "PATCH"))
  {
    const auto& body              = session->getRequestBody();
    const auto contentDisposition = session->getRequestHeader("content-disposition");
    const auto contentType        = session->getRequestHeader("content-type");
    const auto uploadId           = session->getRequestHeader("x-upload-id");

    if (!contentType.empty()) meta["contentType"] = contentType;

    // A named attachment is a file to keep whole, whatever its content type.
    if (isFileTransfer(contentDisposition, uploadId))
    {
      meta["filename"] = extractFilename(contentDisposition);
      rawBody          = BinaryData(body.begin(), body.end());
    }
    else
    {
      decodedBody = decodeBody(body, contentType);
      if (!decodedBody && !body.empty())
      {
        rawBody = BinaryData(body.begin(), body.end());
      }
    }
  }

  Data data = Null();
  if (rawBody.empty())
  {
    json envelope = json{{"meta", meta}};
    if (decodedBody) envelope["body"] = *decodedBody;
    data = Data(envelope);
  }
  else
  {
    MixedData mixed;
    mixed.meta   = meta;
    mixed.binary = std::move(rawBody);
    data = Data(mixed);
  }

  // A declared handler is what takes the answer away from the chain — not the
  // presence of a pipeline, which says only that this endpoint has something to
  // run, possibly on the other side. What the handler returns is what the caller
  // gets; the outer runtime still runs and its result still drives the rest of
  // the board, but it runs after the answer is decided — it is where the side
  // effects of having served a request live, not where the answer is shaped.
  // Without a handler the rest of the board is the handler instead, and its
  // result is the answer.
  const auto requestRun = ProcessContext::newRun("mount");
  if (const auto handled = handle(data, requestRun))
  {
    const Data& answer = *handled;
    Data served = resolveAssetBody(answer);
    session->sendDataSync(served);
    // No callback: nothing downstream is awaited, because the caller has been
    // answered already. Registering one would leave the runtime waiting for a
    // response to a request nobody is holding open.
    nextInRun(answer, requestRun);
    return;
  }

  if (!awaitResponse)
  {
    Data result = nextInRun(data, requestRun);
    Data served = resolveAssetBody(result);
    session->sendDataSync(served);
    return;
  }

  nextInRun(data, requestRun, [this, session](Data result) {
    Data served = resolveAssetBody(result);
    session->sendDataSync(served);
  });
}

std::optional<Data> HttpServerSubservices::handle(const Data& request, const ProcessContext& run)
{
  const auto handler = entryFor(HttpEntry::kOnRequest);
  if (!handler || handler->empty())
  {
    return std::nullopt;
  }
  const auto process = [&handler, &request]() { return handler->process(request); };
  return parentHost() ? parentHost()->withContext(run, process) : process();
}

bool HttpServerSubservices::answeredByConnection(const std::shared_ptr<Session>& session,
                                                 const std::string& requestPath)
{
  std::optional<EndpointConnectionConfig> config;
  {
    std::lock_guard<std::mutex> lock(m_streamMutex);
    config = m_connectionConfig;
  }
  if (!config)
  {
    return false;
  }
  const auto refuse = [&session](int status, const std::string& error) {
    Data answer(json{{"meta", {{"status", status}, {"contentType", "application/json"}}},
                     {"body", {{"error", error}}}});
    session->sendDataSync(answer);
    return true;
  };

  if (requestPath == config->path)
  {
    if (!session->asksForWebSocket())
    {
      return refuse(426, "this is where a client connects, with a WebSocket");
    }
    m_connection->adopt(session, filterRequestHeaders(session->getRequestHeaders(), m_forwardHeaders));
    return true;
  }

  const bool open = std::any_of(config->open.begin(), config->open.end(), [&requestPath](const std::string& path) {
    return requestPath.compare(0, path.size(), path) == 0
      && (requestPath.size() == path.size() || path.back() == '/' || requestPath[path.size()] == '/');
  });
  if (open)
  {
    return false;
  }
  const auto occupied = m_connection->occupiedBy();
  return occupied && refuse(409, *occupied);
}

void HttpServerSubservices::runMessage(const std::string& type, const json& body, const json& headers,
                                       const std::function<void(const Data&)>& reply)
{
  const Data request(json{
    {"meta", {{"method", "POST"}, {"path", "/" + type}, {"query", json::object()}, {"headers", headers},
              {"contentType", "application/json"}}},
    {"body", body},
  });
  const auto run = ProcessContext::newRun("mount");
  const auto handled = handle(request, run);
  if (!handled)
  {
    // The services after this one cannot stand in for it: they answer when they
    // are done, if at all, and the answers here go back in order.
    reply(Data(json{{"error", "the endpoint has no onRequest pipeline to answer a message"}}));
    return;
  }
  reply(resolveAssetBody(*handled));
  nextInRun(*handled, run);
}

Data HttpServerSubservices::resolveAssetBody(const Data& answer)
{
  auto value = getJSONFromData(answer);
  if (!value || !value->is_object() || !value->contains("meta") || !value->contains("body"))
  {
    return answer;
  }
  const auto& meta = (*value)["meta"];
  if (!meta.is_object() || !meta.contains("status") || !meta["status"].is_number_integer())
  {
    return answer;
  }
  const auto& body = (*value)["body"];
  if (!parseAssetRef(body))
  {
    return answer;
  }

  auto* host = parentHost();
  auto* store = host ? host->assets() : nullptr;
  AssetResolution resolution = store
    ? store->resolve(body.get<std::string>())
    : AssetResolution{ std::nullopt, "this runtime has no assets" };
  if (!resolution.asset)
  {
    sendNotification(json{ { "error", resolution.problem } });
    return Data(json{ { "meta", { { "status", 500 }, { "contentType", "application/json" } } },
                      { "body", { { "error", resolution.problem } } } });
  }

  MixedData served;
  served.meta = meta;
  if (!meta.contains("contentType") || !meta["contentType"].is_string() ||
      meta["contentType"].get<std::string>().empty())
  {
    served.meta["contentType"] = resolution.asset->mediaType;
  }
  served.binary.assign(resolution.asset->content.begin(), resolution.asset->content.end());
  return Data(served);
}

std::string HttpServerSubservices::getServiceId() const
{
  return serviceId();
}

json HttpServerSubservices::configure(Data data)
{
  auto buf = getJSONFromData(data);
  if (!buf)
  {
    return Service::configure(data); // handle bypass
  }

  const bool wasRunning = m_impl->running();

  unsigned short port = m_impl->port();
  const bool portChanged = updateIfNeeded(port, (*buf)["port"]);
  if (portChanged)
  {
    m_impl->setPort(port);
  }

  if (buf->contains("mountName") && (*buf)["mountName"].is_string())
  {
    m_mountName = (*buf)["mountName"].get<std::string>();
  }

  // An array is a decision, including an empty one. Anything else — absent,
  // null, a string — leaves the default of forwarding all of them.
  if (buf->contains("forwardHeaders"))
  {
    const auto& named = (*buf)["forwardHeaders"];
    if (named.is_array())
    {
      std::vector<std::string> names;
      for (const auto& entry : named)
      {
        if (entry.is_string())
        {
          auto name = entry.get<std::string>();
          std::transform(name.begin(), name.end(), name.begin(),
                         [](unsigned char c) { return std::tolower(c); });
          names.push_back(name);
        }
      }
      m_forwardHeaders = names;
    }
    else
    {
      m_forwardHeaders.reset();
    }
  }

  if (updateIfNeeded(m_mode, (*buf)["mode"]))
  {
    // process_on_both serves requests exactly as process_on_session does; what
    // it adds is running the nested pipeline for data arriving from the outer
    // chain too, which happens in process().
    if (m_mode == "process_on_session" || m_mode == "process_on_both")
    {
      m_impl->setOnSessionOpenedCallback(
        [this](std::shared_ptr<Session> session, const std::string& path, const std::string& method) {
          onNewSession(session, path, method);
        }
      );
    }
    else
    {
      m_impl->resetOnSessionOpenedCallback();
    }
  }

  // Declaring an entry point by name is what puts this endpoint in the newer
  // form, and from then on its state is reported that way.
  for (const auto& [key, entry] : {std::pair{"onProcess", HttpEntry::kOnProcess},
                                   std::pair{"onRequest", HttpEntry::kOnRequest}})
  {
    if (buf->contains(key) && (*buf)[key].is_array())
    {
      m_named = true;
      editPipeline(entryPipeline(entry), json{{"pipeline", (*buf)[key]}});
      // A named endpoint always enters onNewSession, which decides for itself
      // whether it has a handler. Only the legacy process_on_data answers out
      // of the server's own store, with no session callback at all.
      m_impl->setOnSessionOpenedCallback(
        [this](std::shared_ptr<Session> session, const std::string& path, const std::string& method) {
          onNewSession(session, path, method);
        }
      );
    }
  }

  // `null`, or anything that names no path, ends the stream: whoever is
  // listening is let go, since nothing will be written to them again.
  if (buf->contains("stream"))
  {
    auto declared = parseHttpStreamConfig((*buf)["stream"]);
    bool ended = false;
    {
      std::lock_guard<std::mutex> lock(m_streamMutex);
      ended = m_stream && !declared;
      m_stream = declared;
    }
    m_broadcast.setBurstBytes(declared ? declared->burstBytes : 0);
    if (ended)
    {
      m_broadcast.closeAll();
    }
  }

  // `null` ends the connection as it ends the stream, and for good: there is
  // nothing left to come back to.
  if (buf->contains("connection"))
  {
    std::string problem;
    auto declared = parseEndpointConnectionConfig((*buf)["connection"], problem);
    bool ended = false;
    {
      std::lock_guard<std::mutex> lock(m_streamMutex);
      ended = m_connectionConfig && !declared;
      m_connectionConfig = declared;
    }
    if (ended)
    {
      m_connection->close();
    }
    if (!problem.empty())
    {
      sendNotification(json{{"error", problem}});
    }
  }
  if (buf->contains("closeConnection") && (*buf)["closeConnection"] == true)
  {
    m_connection->close();
  }

  // An edit aimed at one named entry. The unscoped verbs below cannot say which
  // pipeline they mean once there is more than one.
  if (buf->contains("configurePipeline") && (*buf)["configurePipeline"].is_object())
  {
    const auto& payload = (*buf)["configurePipeline"];
    const std::string named = payload.value("entry", "");
    if (named == "onProcess" || named == "onRequest")
    {
      m_named = true;
      editPipeline(
        entryPipeline(named == "onProcess" ? HttpEntry::kOnProcess : HttpEntry::kOnRequest),
        payload);
    }
  }

  // The unscoped verbs belong to the one pipeline a legacy board declares. Left
  // working rather than redirected at an entry, because which entry they would
  // mean is exactly what the older form cannot say.
  if (buf->contains("pipeline") || buf->contains("appendService")
      || buf->contains("removeService") || buf->contains("configureService"))
  {
    editPipeline(m_legacy, *buf);
  }

  // Bypass last. Leaving bypass binds a port and publishes the address, so both
  // have to be decided by the configuration this same call carries: a board
  // being restored arrives as one configure holding the saved port and
  // bypass:false together, and handling the bypass first would bind before the
  // port was applied — the server would come up on an OS-assigned port and the
  // board would advertise a different endpoint on every load.
  Service::configure(data);

  // The port is only read when the acceptor binds, so changing it on a running
  // server takes a rebind — otherwise the state advertises a port nothing is
  // listening on.
  // Served from a mount there is no port to rebind: the address is the
  // server's, and what a board says of a port is not acted on.
  if (portChanged && wasRunning && m_impl->running() && !m_impl->mounted())
  {
    stop();
    if (!start())
    {
      std::cerr << "HttpServerSubservices::configure() Failed to rebind on port: "
                << port << std::endl;
      setBypass(true); // nothing is listening; say so rather than report online
    }
  }

  // Renaming a mount rotates its capability URL. Move the live adopter to the
  // newly derived address and release the one it previously held.
  if (m_mount && mountName() != m_mount.name())
  {
    m_mount = claimMount(mountName());
    m_url = m_mount.url();
    if (m_mount)
    {
      sendNotification(json{{MOUNT_FIELD, m_url}, {"status", "online"}});
    }
  }

  return getState();
}

json HttpServerSubservices::pipelineState(const Pipeline& pipeline)
{
  json state = json::array();
  const auto nested = pipeline.runtime.view();
  if (!nested)
  {
    for (const auto& cfg : pipeline.config)
    {
      state.push_back(json{
        {"serviceId", cfg.value("serviceId", "")},
        {"instanceId", cfg.value("instanceId", "")},
        {"state", cfg.value("state", json::object())}
      });
    }
    return state;
  }

  for (auto it = nested->begin(); it != nested->end(); ++it)
  {
    const auto& svc = *it;
    state.push_back(json{
      {"serviceId", svc->getServiceId()},
      {"instanceId", svc->getId()},
      {"state", svc->getState()}
    });
  }
  return state;
}

json HttpServerSubservices::getState() const
{
  json state = json{
    {"port", m_impl->port()},
    {"host", m_host},
    // Public endpoint. Reserved name: generic board machinery reads and
    // rewrites it (see the frontend's runtime/board/mount).
    {MOUNT_FIELD, m_url},
    {"mountName", m_mountName},
    {"status", isBypass() ? "offline" : "online"},
    {"forwardHeaders", m_forwardHeaders ? json(*m_forwardHeaders) : json(nullptr)}
  };

  {
    std::lock_guard<std::mutex> lock(m_streamMutex);
    if (m_stream)
    {
      state["stream"] = json{
        {"path", m_stream->path},
        {"contentType", m_stream->contentType},
        {"burstBytes", m_stream->burstBytes},
        {"maxQueueBytes", m_stream->maxQueueBytes},
        {"stallTimeoutMs", m_stream->stallTimeoutMs},
      };
      // Who, not only how many: a count alone cannot tell a second player from
      // a request a browser opened and never closed.
      json details = json::array();
      for (const auto& listener : m_broadcast.listeners())
      {
        if (auto http = std::dynamic_pointer_cast<HttpStreamListener>(listener))
        {
          details.push_back(http->describe());
        }
      }
      state["listeners"] = details.size();
      state["listenerDetails"] = details;
      // Where a player connects. Empty while nothing is listening for it.
      state["streamUrl"] = streamUrlAt(m_url, m_stream->path);
    }
    if (m_connectionConfig)
    {
      state["connection"] = json{
        {"path", m_connectionConfig->path},
        {"exclusive", true},
        {"open", m_connectionConfig->open},
      };
      state["connectionStatus"] = m_connection->describe();
      state[LIVE_FIELD] = json::array({"connectionStatus"});
    }
  }

  // What was declared, not what it was understood as. A board that named its
  // entries gets them back; one that declared a single pipeline keeps that,
  // because it is the version an older runtime can still load.
  if (m_named)
  {
    if (m_onProcess.runtime.view() || !m_onProcess.config.empty())
    {
      state["onProcess"] = pipelineState(m_onProcess);
    }
    if (m_onRequest.runtime.view() || !m_onRequest.config.empty())
    {
      state["onRequest"] = pipelineState(m_onRequest);
    }
  }
  else
  {
    state["pipeline"] = pipelineState(m_legacy);
  }

  return Service::mergeStateWith(state);
}

bool HttpServerSubservices::onBypassChanged(bool bypass)
{
  // The return value is the bypass the service ends up in, which is a statement
  // about the server: bypassed means nothing is listening. A start that fails
  // — a port already taken is the usual way — therefore stays bypassed, rather
  // than reporting a service that is online with no server behind it.
  if (bypass)
  {
    stop(); // no-op when nothing is listening, which is the state asked for
    return true;
  }

  if (!start())
  {
    std::cerr << "Failed to start HTTP server on port: " << m_impl->port() << std::endl;
    return true;
  }
  return false;
}

Data HttpServerSubservices::process(Data data)
{
  // The legacy built-in slot: what the board hands this endpoint is what a
  // caller gets back. Expressible now as an `onProcess` that writes a slot and
  // an `onRequest` that reads it, and kept because boards carry the older
  // spelling and a board is a document people keep.
  if (!m_named && m_mode == "process_on_data")
  {
    m_impl->processData(data);
    return data;
  }

  const auto entry = isBypass() ? Published<SubRuntime>::View() : entryFor(HttpEntry::kOnProcess);

  // Routing only: what the pass's own pipeline returns carries on down the
  // chain. Whatever has to survive until a request arrives — a value this side
  // produces and the other reads — belongs in a slot, which is a service's job
  // and not this one's.
  Data result = (!entry || entry->empty()) ? data : entry->process(data);

  // And is what the stream carries, to whoever is listening now.
  if (!isBypass())
  {
    publishToStream(result);
  }
  return result;
}

bool HttpServerSubservices::joinStream(const std::shared_ptr<Session>& session,
                                       const std::string& requestPath,
                                       const std::string& method)
{
  std::optional<HttpStreamConfig> stream;
  StreamChunk sample;
  {
    std::lock_guard<std::mutex> lock(m_streamMutex);
    stream = m_stream;
    sample = m_lastChunk;
  }
  if (!stream || method != "GET" || requestPath != stream->path)
  {
    return false;
  }

  // A probe, not a listener. Until something has been streamed there is
  // nothing to answer it with, and it is served the stream like anyone else.
  if (auto range = boundedRange(session->getRequestHeader("range")); range && sample)
  {
    answerRangeProbe(session, stream->contentType, range->first, range->second, *sample);
    return true;
  }

  auto listener = std::make_shared<HttpStreamListener>(
    session, stream->maxQueueBytes, std::chrono::milliseconds(stream->stallTimeoutMs),
    [this](HttpStreamListener* closed) { m_broadcast.leave(closed); });
  listener->start(stream->contentType);
  m_broadcast.join(listener);
  return true;
}

void HttpServerSubservices::publishToStream(const Data& data)
{
  {
    std::lock_guard<std::mutex> lock(m_streamMutex);
    if (!m_stream)
    {
      return;
    }
  }

  // One copy, shared by every listener: the pass's own value carries on down
  // the chain.
  StreamChunk chunk;
  if (const auto* bytes = boost::get<BinaryData>(&data))
  {
    chunk = std::make_shared<const std::vector<uint8_t>>(*bytes);
  }
  else if (const auto* mixed = boost::get<MixedData>(&data))
  {
    chunk = std::make_shared<const std::vector<uint8_t>>(mixed->binary);
  }
  else if (const auto* text = boost::get<std::string>(&data))
  {
    chunk = std::make_shared<const std::vector<uint8_t>>(text->begin(), text->end());
  }
  else if (auto rb = getRingBufferFromData(data))
  {
    BinaryData bytes;
    rb->consumeAvailable(bytes, true);
    if (!bytes.empty())
    {
      chunk = std::make_shared<const std::vector<uint8_t>>(std::move(bytes));
    }
  }
  if (chunk && !chunk->empty())
  {
    {
      std::lock_guard<std::mutex> lock(m_streamMutex);
      m_lastChunk = chunk;
    }
    m_broadcast.publish(std::move(chunk));
  }
}

bool HttpServerSubservices::start()
{
  // Guarded on what is actually listening rather than on the bypass flag, so a
  // rebind — stop and start again on a changed port, with bypass unchanged
  // throughout — is not mistaken for a second start.
  if (m_impl->running())
  {
    std::cout << "HttpServerSubservices::start() HTTP server is already running on port: " << m_impl->port() << std::endl;
    return false;
  }

  // A runtime server that serves mounts gives this endpoint a path on its own
  // port: nothing is bound here, and the address does not depend on a port
  // being free. One that serves none leaves this endpoint to bind its own.
  m_impl->startMounted();
  m_mount = claimMount(mountName());
  if (m_mount)
  {
    m_host.clear();
    m_url = m_mount.url();
    std::cout << "HttpServerSubservices::start() mounted at " << m_url << std::endl;
    json online{{MOUNT_FIELD, m_url}, {"status", "online"}};
    {
      std::lock_guard<std::mutex> lock(m_streamMutex);
      if (m_stream)
      {
        online["streamUrl"] = streamUrlAt(m_url, m_stream->path);
      }
    }
    sendNotification(online);
    return true;
  }
  m_impl->stop();

  auto port = m_impl->start();
  if (port == 0)
  {
    std::cerr << "HttpServerSubservices::start() Failed to start HTTP server, port is not set or already in use." << std::endl;
    return false;
  }

  std::cout << "HttpServerSubservices::start() HTTP server started on port: " << m_impl->port() << std::endl;
  m_host = primaryIPv4();
  m_url  = "http://" + m_host + ":" + std::to_string(m_impl->port()) + "/";
  json online{
    {"port",   m_impl->port()},
    {"host",   m_host},
    {MOUNT_FIELD, m_url},
    {"status", "online"}
  };
  {
    std::lock_guard<std::mutex> lock(m_streamMutex);
    if (m_stream)
    {
      online["streamUrl"] = streamUrlAt(m_url, m_stream->path);
    }
  }
  sendNotification(online);
  return true;
}

bool HttpServerSubservices::stop()
{
  if (!m_impl->running())
  {
    std::cout << "HttpServerSubservices::stop() HTTP server is not running" << std::endl;
    return false;
  }
  m_mount.release();
  m_host.clear();
  m_url.clear();
  // Everything that named where to connect goes with the server, as getState
  // already reports it.
  sendNotification(json{{"status", "offline"}, {MOUNT_FIELD, ""}, {"streamUrl", ""}});
  const bool stopped = m_impl->stop();
  // After the server's thread has stopped, so the connections are closed here
  // rather than by handlers that would not run until a restart.
  m_broadcast.closeAll();
  m_connection->abandon();
  bool connects = false;
  {
    std::lock_guard<std::mutex> lock(m_streamMutex);
    connects = m_connectionConfig.has_value();
  }
  if (connects)
  {
    sendNotification(json{{"connectionStatus", m_connection->describe()}});
  }
  return stopped;
}

void HttpServerSubservices::syncSubserviceStates(Pipeline& pipeline)
{
  const auto& nested = pipeline.runtime.current();
  if (!nested)
  {
    return;
  }

  for (auto it = nested->begin(); it != nested->end(); ++it)
  {
    const auto& svc = *it;
    for (auto& cfg : pipeline.config)
    {
      if (cfg.value("instanceId", "") == svc->getId())
      {
        cfg["state"] = svc->getState();
        break;
      }
    }
  }
}

void HttpServerSubservices::rebuildSubservices(Pipeline& pipeline)
{
  json arr = json::array();
  for (const auto& cfg : pipeline.config)
  {
    arr.push_back(cfg);
  }
  auto next = createSubRuntime(arr);
  // Both entries hold in the same cells: that they can is the whole reason for
  // declaring them separately.
  next->shareSlots(m_slots);
  pipeline.runtime.publish(std::move(next));
}

std::shared_ptr<Service> HttpServerSubservices::findNested(
  const std::string& instanceId) const
{
  for (const auto* pipeline : {&m_onProcess, &m_onRequest})
  {
    const auto nested = pipeline->runtime.view();
    if (!nested)
      continue;
    if (auto found = nested->find(instanceId))
      return found;
  }
  return nullptr;
}

HttpServerSubservices::Pipeline& HttpServerSubservices::entryPipeline(HttpEntry entry)
{
  return entry == HttpEntry::kOnProcess ? m_onProcess : m_onRequest;
}

/**
 * The pipeline one side enters through, or an empty view where it has none.
 *
 * This is where a legacy `mode` is read, and the only place it is: a board that
 * names its entries never reaches the table below.
 *
 *   | declared             | onProcess | onRequest |
 *   |----------------------|-----------|-----------|
 *   | process_on_session   | —         | the one   |
 *   | process_on_both      | the one   | the one   |
 *   | process_on_data      | —         | —         |
 *
 * `process_on_both` answers with *the same instance* on both sides, never a
 * second copy of the configuration: a pipeline holding a Hold, a timer or a
 * mount is one running thing, and duplicating it would give a board two of each
 * and a slot that never reaches itself.
 */
Published<SubRuntime>::View HttpServerSubservices::entryFor(HttpEntry entry) const
{
  if (m_named)
  {
    return (entry == HttpEntry::kOnProcess ? m_onProcess : m_onRequest).runtime.view();
  }
  if (m_mode == "process_on_data")
  {
    return {};
  }
  if (entry == HttpEntry::kOnProcess && m_mode != "process_on_both")
  {
    return {};
  }
  return m_legacy.runtime.view();
}

void HttpServerSubservices::editPipeline(Pipeline& pipeline, const json& payload)
{
  if (payload.contains("pipeline") && payload["pipeline"].is_array())
  {
    pipeline.config.clear();
    for (const auto& cfg : payload["pipeline"])
    {
      pipeline.config.push_back(cfg);
    }
    rebuildSubservices(pipeline);
  }
  else if (payload.contains("appendService"))
  {
    auto svcCfg = payload["appendService"];
    if (!svcCfg.contains("instanceId") || svcCfg["instanceId"].get<std::string>().empty())
    {
      svcCfg["instanceId"] = generateUUID();
    }
    syncSubserviceStates(pipeline);
    pipeline.config.push_back(std::move(svcCfg));
    rebuildSubservices(pipeline);
  }
  else if (payload.contains("removeService") && payload["removeService"].is_string())
  {
    const std::string id = payload["removeService"].get<std::string>();
    syncSubserviceStates(pipeline);
    pipeline.config.erase(
      std::remove_if(pipeline.config.begin(), pipeline.config.end(),
        [&id](const json& cfg) { return cfg.value("instanceId", "") == id; }),
      pipeline.config.end()
    );
    rebuildSubservices(pipeline);
  }
  else if (payload.contains("configureService") && payload["configureService"].is_object())
  {
    const auto& cfg = payload["configureService"];
    if (cfg.contains("instanceId") && cfg.contains("state") && pipeline.runtime.current())
    {
      const std::string id = cfg["instanceId"].get<std::string>();
      const auto& nested = pipeline.runtime.current();
      for (auto it = nested->begin(); it != nested->end(); ++it)
      {
        if ((*it)->getId() == id)
        {
          (*it)->configure(cfg["state"]);
          syncSubserviceStates(pipeline);
          break;
        }
      }
    }
  }
}

} // namespace hkp
