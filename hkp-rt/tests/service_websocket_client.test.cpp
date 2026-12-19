#include <catch2/catch_test_macros.hpp>
#include <catch2/generators/catch_generators.hpp>

#include <atomic>
#include <chrono>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#include <boost/asio/ip/tcp.hpp>
#include <boost/beast/core.hpp>
#include <boost/beast/websocket.hpp>

#include <app.h>
#include <service.h>
#include <types/data.h>

#include "deadlock_watchdog.h"
#include "main_thread_caller.h"

using namespace hkp;

// ──────────────────────────────────────────────────────────────────────────────
// websocket-client and websocket-reader connect to a server of somebody else's.
// Whatever that server does, or does not do, stopping them comes to an end.
// ──────────────────────────────────────────────────────────────────────────────

namespace {

namespace beast = boost::beast;
namespace websocket = beast::websocket;
namespace net = boost::asio;
using tcp = net::ip::tcp;

class Heard final : public Service {
public:
  explicit Heard(const std::string& id) : Service(id, serviceId()) {}
  static std::string serviceId() { return "test-ws-heard"; }
  std::string getServiceId() const override { return serviceId(); }
  Data process(Data data) override {
    if (s_throws)
      throw std::runtime_error("as asked");
    std::lock_guard<std::mutex> lock(s_mutex);
    s_values.push_back(data);
    return data;
  }
  static std::vector<Data> values() {
    std::lock_guard<std::mutex> lock(s_mutex);
    return s_values;
  }
  static inline std::atomic<bool> s_throws{false};
  static void clear() {
    std::lock_guard<std::mutex> lock(s_mutex);
    s_values.clear();
  }

private:
  static inline std::mutex s_mutex;
  static inline std::vector<Data> s_values;
};

// Takes one connection after the other. How far it goes with each is the test's
// to say: a server may accept a connection and never say a word on it.
class Peer {
public:
  enum class Answers { Nothing, Handshake, Everything };

  explicit Peer(Answers answers)
    : m_answers(answers), m_acceptor(m_ioc, {net::ip::make_address("127.0.0.1"), 0}) {
    m_thread = std::thread([this] { run(); });
  }
  ~Peer() {
    m_stop = true;
    // Wakes the accept; the connection being served is closed by its client.
    boost::system::error_code ec;
    tcp::socket wake(m_ioc);
    wake.connect(m_acceptor.local_endpoint(), ec);
    m_thread.join();
  }

  std::string port() const { return std::to_string(m_acceptor.local_endpoint().port()); }
  std::vector<std::string> received() {
    std::lock_guard<std::mutex> lock(m_mutex);
    return m_received;
  }
  std::atomic<int> accepted{0};
  std::atomic<int> handshakes{0};
  std::atomic<int> closedProperly{0};

private:
  void run() {
    while (true) {
      auto socket = std::make_unique<tcp::socket>(m_ioc);
      m_acceptor.accept(*socket);
      if (m_stop)
        return;
      ++accepted;
      if (m_answers == Answers::Nothing) {
        m_silent.push_back(std::move(socket));
        continue;
      }
      auto ws = std::make_unique<websocket::stream<tcp::socket>>(std::move(*socket));
      boost::system::error_code ec;
      ws->accept(ec);
      if (ec)
        continue;
      ++handshakes;
      if (m_answers == Answers::Handshake) {
        m_open.push_back(std::move(ws));
        continue;
      }
      serve(*ws);
    }
  }

  void serve(websocket::stream<tcp::socket>& ws) {
    boost::system::error_code ec;
    while (true) {
      beast::flat_buffer buffer;
      ws.read(buffer, ec);
      if (ec) {
        if (ec == websocket::error::closed)
          ++closedProperly;
        return;
      }
      const auto text = beast::buffers_to_string(buffer.data());
      bool first = false;
      {
        std::lock_guard<std::mutex> lock(m_mutex);
        first = m_received.empty() || text.find("\"type\"") != std::string::npos;
        m_received.push_back(text);
      }
      if (first) { // the hello
        ws.text(true);
        ws.write(net::buffer(std::string("{\"n\":1}")), ec);
        ws.write(net::buffer(std::string("plain")), ec);
        ws.binary(true);
        ws.write(net::buffer(std::string("\x00\x01\xff", 3)), ec);
      }
    }
  }

  const Answers m_answers;
  net::io_context m_ioc;
  tcp::acceptor m_acceptor;
  std::atomic<bool> m_stop{false};
  std::mutex m_mutex;
  std::vector<std::string> m_received;
  std::vector<std::unique_ptr<tcp::socket>> m_silent;
  std::vector<std::unique_ptr<websocket::stream<tcp::socket>>> m_open;
  std::thread m_thread;
};

struct Fixture {
  Fixture(const std::string& serviceId, const Peer& server, const std::string& mode = "readOnly")
    : app(std::make_shared<App>()) {
    Heard::clear();
    app->registerService<Heard>();
    app->createRuntime(json{{"id", "rt-1"}, {"name", "Runtime"}, {"services", json::array({
      json{{"serviceId", serviceId}, {"uuid", "ws"},
           {"state", {{"host", "127.0.0.1"}, {"port", server.port()}, {"path", "/"},
                      {"mode", mode}, {"bypass", false}}}},
      json{{"serviceId", Heard::serviceId()}, {"uuid", "heard"}},
    })}});
  }
  // How long it takes to stop the service.
  std::chrono::milliseconds stop() {
    const auto before = std::chrono::steady_clock::now();
    app->configureService("rt-1", "ws", json{{"bypass", true}});
    return std::chrono::duration_cast<std::chrono::milliseconds>(
      std::chrono::steady_clock::now() - before);
  }
  std::shared_ptr<App> app;
};

// Long for a person at a button, and far from what a connection may take.
constexpr auto SOON = std::chrono::seconds(3);

} // namespace

TEST_CASE("stopping does not wait for a server that never answers", "[services][websocket]") {
  DeadlockWatchdog watchdog("stopping waits for the server", 10);
  const std::string serviceId = GENERATE("websocket-client", "websocket-reader");
  CAPTURE(serviceId);

  SECTION("the handshake") {
    Peer server(Peer::Answers::Nothing);
    Fixture fixture(serviceId, server);
    REQUIRE(waitUntil([&] { return server.accepted == 1; }));
    REQUIRE(fixture.stop() < SOON);
  }
  SECTION("being closed") {
    Peer server(Peer::Answers::Handshake);
    Fixture fixture(serviceId, server);
    REQUIRE(waitUntil([&] { return server.handshakes == 1; }));
    REQUIRE(fixture.stop() < SOON);
  }
  SECTION("with the whole runtime going") {
    Peer server(Peer::Answers::Nothing);
    Fixture fixture(serviceId, server);
    REQUIRE(waitUntil([&] { return server.accepted == 1; }));
    const auto before = std::chrono::steady_clock::now();
    REQUIRE(fixture.app->removeRuntime("rt-1"));
    REQUIRE(std::chrono::steady_clock::now() - before < SOON);
  }
}

TEST_CASE("stopping does not wait for a server that does not read", "[services][websocket]") {
  DeadlockWatchdog watchdog("stopping waits for what is being sent", 10);
  Peer server(Peer::Answers::Handshake);
  Fixture fixture("websocket-client", server, "writeOnly");
  REQUIRE(waitUntil([&] { return server.handshakes == 1; }));
  std::this_thread::sleep_for(std::chrono::milliseconds(100));
  for (int i = 0; i < 8; ++i)
    fixture.app->processRuntime("rt-1", Data(BinaryData(2'000'000, 'x')));
  std::this_thread::sleep_for(std::chrono::milliseconds(100));
  REQUIRE(fixture.stop() < SOON);
}

TEST_CASE("what a server sends goes on to the next service", "[services][websocket]") {
  DeadlockWatchdog watchdog("the connection hangs", 30);
  const std::string serviceId = GENERATE("websocket-client", "websocket-reader");
  CAPTURE(serviceId);
  Peer server(Peer::Answers::Everything);
  Fixture fixture(serviceId, server);

  REQUIRE(waitUntil([] { return Heard::values().size() == 3; }));
  const auto values = Heard::values();
  REQUIRE(getJSONFromData(values[0]) == json{{"n", 1}});
  REQUIRE(getStringFromData(values[1]) == "plain");
  REQUIRE(getBinaryFromData(values[2]) == BinaryData{0x00, 0x01, 0xff});

  const auto hello = json::parse(server.received().at(0));
  REQUIRE(hello["type"] == (serviceId == "websocket-reader" ? "reader" : "readWrite"));

  REQUIRE(fixture.stop() < SOON);
  REQUIRE(waitUntil([&] { return server.closedProperly == 1; }));

  // Started again, it connects again.
  fixture.app->configureService("rt-1", "ws", json{{"bypass", false}});
  REQUIRE(waitUntil([] { return Heard::values().size() == 6; }));
}

TEST_CASE("a connection ends when a message cannot be handled", "[services][websocket]") {
  DeadlockWatchdog watchdog("the connection hangs", 30);
  const std::string serviceId = GENERATE("websocket-client", "websocket-reader");
  CAPTURE(serviceId);
  Peer server(Peer::Answers::Everything);
  Heard::s_throws = true;
  Fixture fixture(serviceId, server);
  const bool closed = waitUntil([&] { return server.closedProperly == 1; });
  Heard::s_throws = false;
  REQUIRE(closed);
  REQUIRE(fixture.stop() < SOON);
}

TEST_CASE("a client sends what passes through it, in order", "[services][websocket]") {
  DeadlockWatchdog watchdog("the connection hangs", 30);
  Peer server(Peer::Answers::Everything);
  Fixture fixture("websocket-client", server, "writeOnly");
  REQUIRE(waitUntil([&] { return server.received().size() == 1; }));
  for (int i = 0; i < 20; ++i)
    fixture.app->processRuntime("rt-1", Data("message " + std::to_string(i)));
  fixture.app->processRuntime("rt-1", Data(json{{"last", true}}));
  REQUIRE(waitUntil([&] { return server.received().size() == 22; }));
  const auto received = server.received();
  for (int i = 0; i < 20; ++i)
    REQUIRE(received[i + 1] == "message " + std::to_string(i));
  REQUIRE(json::parse(received[21]) == json{{"last", true}});
}
