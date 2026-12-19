#include <catch2/catch_test_macros.hpp>

#include <memory>
#include <mutex>
#include <string>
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
// Stopping a peer server that reports its peers downstream. The events are
// emitted on the listener's thread, and stopping is asked for on the main one.
// ──────────────────────────────────────────────────────────────────────────────

namespace {

class EventCollector final : public Service
{
public:
  explicit EventCollector(const std::string& instanceId)
    : Service(instanceId, serviceId())
  {
  }
  static std::string serviceId() { return "test-peer-event-collector"; }
  std::string getServiceId() const override { return serviceId(); }

  Data process(Data data) override
  {
    if (const auto j = getJSONFromData(data); j && j->contains("event"))
    {
      std::lock_guard<std::mutex> lock(s_mutex);
      s_events.push_back((*j)["event"].get<std::string>());
    }
    return data;
  }

  static std::vector<std::string> events()
  {
    std::lock_guard<std::mutex> lock(s_mutex);
    return s_events;
  }
  static void clear()
  {
    std::lock_guard<std::mutex> lock(s_mutex);
    s_events.clear();
  }

private:
  static inline std::mutex s_mutex;
  static inline std::vector<std::string> s_events;
};

std::shared_ptr<App> appWithPeerServer(const std::string& follower)
{
  EventCollector::clear();
  MainThreadCaller::calls() = 0;
  auto app = std::make_shared<App>();
  app->registerService<EventCollector>();
  app->registerService<MainThreadCaller>();
  app->createRuntime(json{
    {"id", "rt-1"}, {"name", "Runtime"},
    {"services", json::array({
      json{{"serviceId", "peer-server"}, {"uuid", "peers"},
           {"state", {{"port", 0}, {"emitEvents", true}, {"bypass", false}}}},
      json{{"serviceId", follower}, {"uuid", "follower"}},
    })},
  });
  return app;
}

class Peer
{
public:
  explicit Peer(App& app)
  {
    const auto port = app.getServiceState("rt-1", "peers")["port"].get<unsigned short>();
    namespace net = boost::asio;
    boost::beast::get_lowest_layer(m_ws).connect(
      net::ip::tcp::endpoint(net::ip::make_address("127.0.0.1"), port));
    m_ws.handshake("127.0.0.1", "/peerjs/peerjs?id=a");
  }

  void leave() { boost::beast::get_lowest_layer(m_ws).close(); }

private:
  boost::asio::io_context m_ioc;
  boost::beast::websocket::stream<boost::beast::tcp_stream> m_ws{m_ioc};
};

using Events = std::vector<std::string>;

} // namespace

TEST_CASE("a peer that leaves is reported", "[services][peer-server]")
{
  auto app = appWithPeerServer(EventCollector::serviceId());
  Peer peer(*app);
  REQUIRE(waitUntil([] { return EventCollector::events() == Events{"peer-connected"}; }));

  peer.leave();
  REQUIRE(waitUntil([] {
    return EventCollector::events() == Events{"peer-connected", "peer-disconnected"};
  }));
}

TEST_CASE("stopping a peer server says nothing about the peers still connected",
          "[services][peer-server]")
{
  auto app = appWithPeerServer(EventCollector::serviceId());
  Peer peer(*app);
  REQUIRE(waitUntil([] { return EventCollector::events() == Events{"peer-connected"}; }));

  app->configureService("rt-1", "peers", json{{"bypass", true}});
  REQUIRE(EventCollector::events() == Events{"peer-connected"});

  // And it comes back, reporting as before.
  app->configureService("rt-1", "peers", json{{"bypass", false}});
  Peer again(*app);
  REQUIRE(waitUntil([] { return EventCollector::events() == Events{"peer-connected", "peer-connected"}; }));
}

TEST_CASE("a runtime can be removed while a peer is connected", "[services][peer-server][teardown]")
{
  // Regression: the sessions went with the half-destroyed runtime, and
  // reported their peers into it.
  auto app = appWithPeerServer(EventCollector::serviceId());
  Peer peer(*app);
  REQUIRE(waitUntil([] { return EventCollector::events() == Events{"peer-connected"}; }));

  REQUIRE(app->removeRuntime("rt-1"));
  REQUIRE(EventCollector::events() == Events{"peer-connected"});
}

TEST_CASE("stopping a peer server does not deadlock with an event that needs the main thread",
          "[services][peer-server][main-thread]")
{
  DeadlockWatchdog watchdog("the peer server waits for its thread, which waits for the main thread");
  auto app = appWithPeerServer(MainThreadCaller::serviceId());
  Peer peer(*app);
  REQUIRE(waitUntil([] { return MainThreadCaller::calls() > 0; }));

  app->configureService("rt-1", "peers", json{{"bypass", true}});
}
