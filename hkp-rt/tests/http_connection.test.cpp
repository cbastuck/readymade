#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <condition_variable>
#include <future>
#include <mutex>
#include <optional>
#include <string>
#include <thread>

#include <boost/asio/connect.hpp>
#include <boost/asio/io_context.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <boost/beast/core.hpp>
#include <boost/beast/http.hpp>
#include <boost/beast/websocket.hpp>

#include <types/data.h>
#include "nested_fixture.h"
#include "services/http_server/endpoint_connection.h"
#include "services/http_server/http_server_subservices.h"

using namespace hkp;
namespace net = boost::asio;
namespace beast = boost::beast;
namespace http = beast::http;
namespace websocket = beast::websocket;
using tcp = net::ip::tcp;
using namespace std::chrono_literals;

// ──────────────────────────────────────────────────────────────────────────────
// An endpoint's connection: one client has the endpoint, over a WebSocket, until
// it says it is done, is gone for too long, or the board closes it.
// ──────────────────────────────────────────────────────────────────────────────

namespace {

// Answers `/bytes` with bytes, `/silent` with nothing, `/fail` with a throw and
// the rest with the request it saw. `/wait` holds its answer until released.
class Answering final : public Service
{
public:
  explicit Answering(const std::string& id) : Service(id, "answering") {}
  std::string getServiceId() const override { return "answering"; }
  json getState() const override { return json::object(); }

  Data process(Data data) override
  {
    const auto request = *getJSONFromData(data);
    const auto path = request["meta"]["path"].get<std::string>();
    if (path == "/bytes")
    {
      return Data(BinaryData{1, 2, 3});
    }
    if (path == "/silent")
    {
      return Null();
    }
    if (path == "/fail")
    {
      throw std::runtime_error("went wrong");
    }
    if (path == "/wait")
    {
      std::unique_lock<std::mutex> lock(m_mutex);
      m_waiting = true;
      m_changed.notify_all();
      m_changed.wait_for(lock, 10s, [this] { return m_released; });
    }
    return Data(request);
  }

  void untilWaiting()
  {
    std::unique_lock<std::mutex> lock(m_mutex);
    REQUIRE(m_changed.wait_for(lock, 5s, [this] { return m_waiting; }));
  }

  void release()
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_released = true;
    m_changed.notify_all();
  }

private:
  std::mutex m_mutex;
  std::condition_variable m_changed;
  bool m_waiting = false;
  bool m_released = false;
};

constexpr EndpointConnection::Times kQuick{400ms, 300ms, 2000ms};

struct Endpoint
{
  nested_fixture::NestedHost host;
  std::shared_ptr<Answering> answering = std::make_shared<Answering>("answer");
  std::shared_ptr<HttpServerSubservices> server;
  unsigned short port = 0;

  explicit Endpoint(json connection = {{"path", "/connect"}, {"exclusive", true}},
                    EndpointConnection::Times times = kQuick)
  {
    host.instances["answer"] = answering;
    server = std::make_shared<HttpServerSubservices>("endpoint", times);
    host.addService(server);
    server->configure(Data(json{
      {"port", 0},
      {"connection", connection},
      {"onRequest", json::array({{{"instanceId", "answer"}, {"serviceId", "answering"}}})},
      {"bypass", false},
    }));
    port = static_cast<unsigned short>(server->getState().value("port", 0));
    REQUIRE(port != 0);
  }

  ~Endpoint()
  {
    answering->release();
    server->shutdown();
  }

  json status() const { return server->getState().value("connectionStatus", json()); }
  std::string state() const { return status().value("state", std::string()); }
};

// A client on the other end. What it does not ask for does not happen: its pings
// are answered only while it reads.
class Client
{
public:
  explicit Client(unsigned short port, const std::string& path = "/connect")
    : m_ws(m_ioc)
  {
    beast::get_lowest_layer(m_ws).connect(tcp::endpoint(net::ip::make_address("127.0.0.1"), port));
    beast::get_lowest_layer(m_ws).socket().set_option(tcp::no_delay(true));
    m_ws.handshake(m_response, "localhost", path, m_error);
  }

  const beast::error_code& error() const { return m_error; }
  unsigned status() const { return m_response.result_int(); }

  void send(const json& message) { m_ws.write(net::buffer(message.dump()), m_error); }

  // The next answer: text as JSON, bytes as their count. Nothing once the socket
  // is closed, or after `within`.
  std::optional<json> read(std::chrono::milliseconds within = 5s)
  {
    if (!m_readUnderWay)
    {
      m_read = beast::flat_buffer();
      m_done = false;
      m_readUnderWay = true;
      m_ws.async_read(m_read, [this](beast::error_code ec, std::size_t) {
        m_error = ec;
        m_done = true;
      });
    }
    m_ioc.restart();
    const auto until = std::chrono::steady_clock::now() + within;
    while (!m_done && std::chrono::steady_clock::now() < until)
    {
      m_ioc.run_one_until(until);
    }
    if (!m_done)
    {
      return std::nullopt;
    }
    m_readUnderWay = false;
    if (m_error)
    {
      return std::nullopt;
    }
    return m_ws.got_text() ? json::parse(beast::buffers_to_string(m_read.data())) : json(m_read.size());
  }

  // Connects and returns the key, or nothing if turned away.
  std::string connect(const std::string& label, const std::string& key = "")
  {
    json message{{"type", "connect"}, {"label", label}};
    if (!key.empty())
    {
      message["key"] = key;
    }
    send(message);
    const auto answer = read();
    return answer && answer->value("type", "") == "connected" ? answer->value("key", "") : std::string();
  }

  unsigned short closeCode() const { return m_ws.reason().code; }
  std::string closeReason() const { return std::string(m_ws.reason().reason.c_str()); }

  // As if the network were gone: the server hears of it at once here.
  void vanish()
  {
    beast::error_code ignored;
    beast::get_lowest_layer(m_ws).socket().close(ignored);
  }

private:
  net::io_context m_ioc;
  websocket::stream<beast::tcp_stream> m_ws;
  websocket::response_type m_response;
  beast::flat_buffer m_read;
  beast::error_code m_error;
  bool m_done = false;
  bool m_readUnderWay = false;
};

struct Answer
{
  unsigned status = 0;
  std::string body;
};

Answer request(unsigned short port, http::verb verb, const std::string& target)
{
  net::io_context ioc;
  beast::tcp_stream stream(ioc);
  stream.connect(tcp::endpoint(net::ip::make_address("127.0.0.1"), port));
  http::request<http::string_body> req{verb, target, 11};
  req.set(http::field::host, "localhost");
  req.set(http::field::content_type, "application/json");
  req.body() = "{}";
  req.prepare_payload();
  http::write(stream, req);
  beast::flat_buffer buffer;
  http::response<http::string_body> res;
  http::read(stream, buffer, res);
  return {res.result_int(), res.body()};
}

template <typename Predicate>
bool eventually(Predicate predicate, std::chrono::milliseconds within = 3s)
{
  const auto deadline = std::chrono::steady_clock::now() + within;
  while (std::chrono::steady_clock::now() < deadline)
  {
    if (predicate())
    {
      return true;
    }
    std::this_thread::sleep_for(2ms);
  }
  return predicate();
}

} // namespace

TEST_CASE("a connected client's messages are answered in order, as requests are", "[http-connection]")
{
  Endpoint endpoint;
  Client client(endpoint.port);
  REQUIRE_FALSE(client.error());
  REQUIRE(client.connect("Track 3").size() == 32);

  client.send({{"type", "note"}, {"value", 1}});
  client.send({{"type", "bytes"}});
  client.send({{"type", "silent"}});
  client.send({{"type", "fail"}});
  client.send({{"type", "note"}, {"value", 2}});

  const auto first = client.read();
  REQUIRE(first);
  REQUIRE((*first)["type"] == "answer");
  REQUIRE((*first)["body"]["meta"]["path"] == "/note");
  REQUIRE((*first)["body"]["meta"]["method"] == "POST");
  REQUIRE((*first)["body"]["body"] == json{{"value", 1}});
  REQUIRE(client.read() == json(3));
  REQUIRE((*client.read())["body"].is_null());
  REQUIRE((*client.read())["type"] == "answer");
  REQUIRE((*client.read())["body"]["body"] == json{{"value", 2}});
}

TEST_CASE("a second client is turned away by the name of the first", "[http-connection]")
{
  Endpoint endpoint;
  Client first(endpoint.port);
  REQUIRE_FALSE(first.connect("Track 3").empty());
  REQUIRE(endpoint.status()["label"] == "Track 3");

  Client second(endpoint.port);
  REQUIRE(second.connect("Track 4").empty());
  REQUIRE(second.closeCode() == EndpointConnection::kInUse);
  REQUIRE(second.closeReason() == "in use by \"Track 3\"");

  // The first does not notice.
  first.send({{"type", "bytes"}});
  REQUIRE(first.read() == json(3));

  first.send({{"type", "label"}, {"label", "Bass"}});
  REQUIRE(eventually([&] { return endpoint.status()["label"] == "Bass"; }));
}

TEST_CASE("bye frees the endpoint at once and voids the key", "[http-connection]")
{
  Endpoint endpoint;
  Client first(endpoint.port);
  const auto key = first.connect("Track 3");
  first.send({{"type", "bye"}});
  REQUIRE_FALSE(first.read());
  REQUIRE(first.closeCode() == websocket::close_code::normal);
  REQUIRE(endpoint.state() == "free");

  Client second(endpoint.port);
  REQUIRE(second.connect("Track 4").size() == 32);
  Client late(endpoint.port);
  REQUIRE(late.connect("Track 3", key).empty());
}

TEST_CASE("a dropped client's endpoint is reserved for it, for a while", "[http-connection]")
{
  Endpoint endpoint({{"path", "/connect"}}, {1500ms, 300ms, 2000ms});
  Client first(endpoint.port);
  const auto key = first.connect("Track 3");
  first.vanish();
  REQUIRE(eventually([&] { return endpoint.state() == "reserved"; }));

  Client other(endpoint.port);
  REQUIRE(other.connect("Track 4").empty());
  REQUIRE(other.closeCode() == EndpointConnection::kReserved);
  REQUIRE(other.closeReason().starts_with("reserved for \"Track 3\""));

  Client back(endpoint.port);
  REQUIRE(back.connect("Track 3", key) == key);
  REQUIRE(endpoint.state() == "connected");

  // The first drop's reservation does not end this connection.
  std::this_thread::sleep_for(1700ms);
  REQUIRE(endpoint.state() == "connected");

  back.vanish();
  REQUIRE(eventually([&] { return endpoint.state() == "reserved"; }));
  REQUIRE(eventually([&] { return endpoint.state() == "free"; }));
  Client next(endpoint.port);
  REQUIRE_FALSE(next.connect("Track 4").empty());
}

TEST_CASE("the key replaces a socket that only looks open, not one that answers", "[http-connection]")
{
  Endpoint endpoint;
  Client first(endpoint.port);
  const auto key = first.connect("Track 3");

  SECTION("the old one is silent")
  {
    Client back(endpoint.port);
    const auto before = std::chrono::steady_clock::now();
    REQUIRE(back.connect("Track 3", key) == key);
    REQUIRE(std::chrono::steady_clock::now() - before >= 250ms);
    back.send({{"type", "bytes"}});
    REQUIRE(back.read() == json(3));
    REQUIRE(endpoint.state() == "connected");
  }

  SECTION("the old one is silent and its render has not returned")
  {
    first.send({{"type", "wait"}});
    endpoint.answering->untilWaiting();
    Client back(endpoint.port);
    REQUIRE(back.connect("Track 3", key) == key);
    endpoint.answering->release();
    back.send({{"type", "bytes"}});
    REQUIRE(back.read() == json(3));
    REQUIRE(endpoint.state() == "connected");
  }

  SECTION("the old one answers")
  {
    auto reading = std::async(std::launch::async, [&first] { return first.read(1s); });
    Client copy(endpoint.port);
    REQUIRE(copy.connect("Track 3", key).empty());
    REQUIRE(copy.closeCode() == EndpointConnection::kInUse);
    REQUIRE_FALSE(reading.get());
    REQUIRE(endpoint.state() == "connected");
  }
}

TEST_CASE("a client with nothing to say stays connected, a dead one does not", "[http-connection]")
{
  Endpoint endpoint({{"path", "/connect"}}, {60s, 300ms, 400ms});
  Client client(endpoint.port);
  client.connect("Track 3");
  REQUIRE_FALSE(client.read(1500ms));
  REQUIRE(endpoint.state() == "connected");
  REQUIRE(eventually([&] { return endpoint.state() == "reserved"; }));
}

TEST_CASE("the board closes a connection, and the reservation with it", "[http-connection]")
{
  Endpoint endpoint;
  Client client(endpoint.port);
  const auto key = client.connect("Track 3");
  endpoint.server->configure(Data(json{{"closeConnection", true}}));
  REQUIRE(endpoint.state() == "free");
  REQUIRE_FALSE(client.read());
  REQUIRE(client.closeCode() == EndpointConnection::kClosedByBoard);

  // The key opens nothing: a stranger who comes first has the endpoint.
  Client second(endpoint.port);
  const auto other = second.connect("Track 4");
  REQUIRE_FALSE(other.empty());
  REQUIRE(other != key);
  second.vanish();
  REQUIRE(eventually([&] { return endpoint.state() == "reserved"; }));
  endpoint.server->configure(Data(json{{"closeConnection", true}}));
  REQUIRE(endpoint.state() == "free");
}

TEST_CASE("while connected, other callers get only what is open", "[http-connection]")
{
  Endpoint endpoint;
  REQUIRE(request(endpoint.port, http::verb::post, "/render").status == 200);
  REQUIRE(request(endpoint.port, http::verb::get, "/connect").status == 426);

  Client client(endpoint.port);
  client.connect("Track 3");
  const auto refused = request(endpoint.port, http::verb::post, "/render");
  REQUIRE(refused.status == 409);
  REQUIRE(json::parse(refused.body) == json{{"error", "in use by \"Track 3\""}});
  REQUIRE(request(endpoint.port, http::verb::get, "/ui").status == 200);
  REQUIRE(request(endpoint.port, http::verb::get, "/ui/view?x=1").status == 200);
  REQUIRE(request(endpoint.port, http::verb::get, "/uix").status == 409);
  // Asking for a WebSocket elsewhere is not a way around it.
  REQUIRE(Client(endpoint.port, "/render").status() == 409);

  client.send({{"type", "bye"}});
  REQUIRE_FALSE(client.read());
  REQUIRE(request(endpoint.port, http::verb::post, "/render").status == 200);
}

TEST_CASE("a client has to connect first, and speak JSON", "[http-connection]")
{
  Endpoint endpoint;
  Client hasty(endpoint.port);
  hasty.send({{"type", "bytes"}});
  REQUIRE_FALSE(hasty.read());
  REQUIRE(hasty.closeCode() == websocket::close_code::policy_error);
  REQUIRE(endpoint.state() == "free");

  Client odd(endpoint.port);
  REQUIRE_FALSE(odd.connect("Track 3").empty());
  odd.send(json::array({1, 2}));
  REQUIRE_FALSE(odd.read());
  REQUIRE(odd.closeCode() == websocket::close_code::bad_payload);
}

TEST_CASE("an endpoint says in its state who is connected, and what it declared", "[http-connection]")
{
  Endpoint endpoint;
  auto state = endpoint.server->getState();
  REQUIRE(state["connection"] == json{{"path", "/connect"}, {"exclusive", true}, {"open", {"/ui"}}});
  REQUIRE(state["connectionStatus"] == json{{"state", "free"}, {"label", ""}});
  REQUIRE(state["__hkpLive"] == json::array({"connectionStatus"}));

  Client client(endpoint.port);
  client.connect("Track 3");
  REQUIRE(eventually([&] {
    for (const auto& notification : endpoint.host.notifications)
    {
      if (notification.contains("connectionStatus") && notification["connectionStatus"]["state"] == "connected")
      {
        return true;
      }
    }
    return false;
  }));

  // Taking the declaration away ends the connection.
  endpoint.server->configure(Data(json{{"connection", nullptr}}));
  REQUIRE_FALSE(client.read());
  REQUIRE(client.closeCode() == EndpointConnection::kClosedByBoard);
  state = endpoint.server->getState();
  REQUIRE_FALSE(state.contains("connection"));
  REQUIRE_FALSE(state.contains("connectionStatus"));
  REQUIRE(request(endpoint.port, http::verb::post, "/connect").status == 200);
}

TEST_CASE("an endpoint says whether its client shows the instrument's window", "[http-connection]")
{
  Endpoint endpoint;
  Client client(endpoint.port);
  client.send({{"type", "connect"}, {"label", "Track 3"}, {"showsUi", false}});
  const auto key = client.read()->value("key", "");
  REQUIRE(endpoint.status()["showsUi"] == false);

  // Told to the board each time, and without an answer to the client.
  client.send({{"type", "label"}, {"label", "Track 3"}, {"showsUi", true}});
  REQUIRE(eventually([&] { return endpoint.status()["showsUi"] == true; }));
  REQUIRE(eventually([&] {
    return std::any_of(endpoint.host.notifications.begin(), endpoint.host.notifications.end(), [](const json& n) {
      return n.contains("connectionStatus") && n["connectionStatus"].value("showsUi", false);
    });
  }));
  client.send({{"type", "bytes"}});
  REQUIRE(client.read() == json(3));

  // What is not mentioned stays, also across a lost connection.
  client.send({{"type", "label"}, {"label", "Bass"}});
  REQUIRE(eventually([&] { return endpoint.status()["label"] == "Bass"; }));
  REQUIRE(endpoint.status()["showsUi"] == true);
  client.vanish();
  REQUIRE(eventually([&] { return endpoint.state() == "reserved"; }));
  Client back(endpoint.port);
  REQUIRE(back.connect("Bass", key) == key);
  REQUIRE(endpoint.status()["showsUi"] == true);

  // The next client says for itself, or not at all.
  back.send({{"type", "bye"}});
  REQUIRE(eventually([&] { return endpoint.state() == "free"; }));
  REQUIRE_FALSE(endpoint.status().contains("showsUi"));
  Client other(endpoint.port);
  other.connect("Track 4");
  REQUIRE_FALSE(endpoint.status().contains("showsUi"));
}

TEST_CASE("an endpoint shuts down and starts again with a client connected", "[http-connection]")
{
  Endpoint endpoint;
  Client client(endpoint.port);
  client.connect("Track 3");
  endpoint.server->configure(Data(json{{"bypass", true}}));
  REQUIRE_FALSE(client.read());
  REQUIRE(endpoint.state() == "free");
  json reported;
  for (const auto& notification : endpoint.host.notifications)
  {
    reported = notification.value("connectionStatus", reported);
  }
  REQUIRE(reported == json{{"state", "free"}, {"label", ""}});

  endpoint.server->configure(Data(json{{"bypass", false}}));
  endpoint.port = static_cast<unsigned short>(endpoint.server->getState().value("port", 0));
  Client again(endpoint.port);
  REQUIRE_FALSE(again.connect("Track 3").empty());
  again.send({{"type", "bytes"}});
  REQUIRE(again.read() == json(3));
}
