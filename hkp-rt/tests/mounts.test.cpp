#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <filesystem>
#include <string>

#ifndef _WIN32
#include <sys/stat.h>
#endif

#include <boost/asio/ip/tcp.hpp>
#include <boost/asio/read.hpp>
#include <boost/asio/write.hpp>

#include <mounts.h>
#include <http/front_door.h>

#include "nested_fixture.h"
#include "services/http_server/http_server_subservices.h"

using namespace hkp;

namespace
{
std::string* g_answered = nullptr;

/** An adopter that only says who it is. */
MountAdopter named(const std::string& name)
{
  return [name](MountedConnection) {
    if (g_answered)
    {
      *g_answered = name;
    }
  };
}
}

// ──────────────────────────────────────────────────────────────────────────────
// Endpoints served on the runtime server's own port.
//
// The address of a mount is derived, so that it survives a restart, and the
// derivation is shared with hkp-node. Whose connection an arriving one is gets
// decided from its first request's head; what follows is about those two
// decisions. hkp-node/tests/coordinator-rt.test.ts calls a mounted endpoint on
// a running server.
// ──────────────────────────────────────────────────────────────────────────────

TEST_CASE("a mount's address is the one hkp-node derives for the same mount",
          "[mounts]") {
  // createHmac("sha256", "test-secret")
  //   .update(["", "doorbell", "rt", "hook"].join("\0")).digest("hex").slice(0, 32)
  REQUIRE(deriveMountId("test-secret", "", "doorbell", "rt", "hook") ==
          "e9c6788f3d7e92a4077aa4579d0995c1");
}

TEST_CASE("each part of what a mount is changes its address", "[mounts]") {
  const auto id = deriveMountId("s", "", "board", "rt", "hook");

  REQUIRE(id.size() == 32);
  REQUIRE(deriveMountId("s", "", "board", "rt", "hook") == id);
  REQUIRE(deriveMountId("other", "", "board", "rt", "hook") != id);
  REQUIRE(deriveMountId("s", "", "other", "rt", "hook") != id);
  REQUIRE(deriveMountId("s", "", "board", "other", "hook") != id);
  REQUIRE(deriveMountId("s", "", "board", "rt", "other") != id);
  // The parts are kept apart: moving a character across a boundary is another
  // mount.
  REQUIRE(deriveMountId("s", "", "boardr", "t", "hook") != id);
}

TEST_CASE("a secret is drawn once and found again", "[mounts]") {
  namespace fs = std::filesystem;
  const auto dir = fs::temp_directory_path() /
    ("hkp-mounts-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
  const auto file = (dir / "mount-secret").string();

  const auto first = loadOrCreateMountSecret(file);
  const auto second = loadOrCreateMountSecret(file);

  REQUIRE(first.size() == 64);
  REQUIRE(second == first);
#ifndef _WIN32
  struct stat info;
  REQUIRE(::stat(file.c_str(), &info) == 0);
  REQUIRE((info.st_mode & 0777) == 0600);
#endif
  fs::remove_all(dir);
}

TEST_CASE("a request for a mount names it", "[mounts][front-door]") {
  const auto head = front_door::readHead(
    "POST /hosted/abc123/hello?x=1 HTTP/1.1\r\nHost: h\r\n\r\n");

  REQUIRE(head.valid);
  REQUIRE(head.method == "POST");
  REQUIRE(head.mountId == "abc123");
}

TEST_CASE("the mount's service is given the request without the mount's prefix",
          "[mounts][front-door]") {
  const std::string bytes =
    "POST /hosted/abc123/hello?x=1 HTTP/1.1\r\nHost: h\r\nContent-Length: 2\r\n\r\nhi";

  const auto given = front_door::forMount(bytes, front_door::readHead(bytes));

  REQUIRE(given ==
    "POST /hello?x=1 HTTP/1.1\r\nHost: h\r\nContent-Length: 2\r\n\r\nhi");
}

TEST_CASE("a request for the mount itself is a request for its root",
          "[mounts][front-door]") {
  for (const std::string target : {"/hosted/abc123", "/hosted/abc123?x=1"})
  {
    const std::string bytes = "GET " + target + " HTTP/1.1\r\n\r\n";
    const auto given = front_door::forMount(bytes, front_door::readHead(bytes));
    REQUIRE(given.rfind("GET /", 0) == 0);
    REQUIRE(given.find("/hosted") == std::string::npos);
  }
}

TEST_CASE("anything else is the api's", "[mounts][front-door]") {
  REQUIRE(front_door::readHead("GET /runtimes HTTP/1.1\r\n\r\n").mountId.empty());
  // Only the prefix itself, not a path that happens to start with the word.
  REQUIRE(front_door::readHead("GET /hostedness HTTP/1.1\r\n\r\n").mountId.empty());
  REQUIRE_FALSE(front_door::readHead("nonsense").valid);
}

namespace
{
/** Who is handed a connection to the id, or nobody. */
std::string answering(FrontDoor& door, const std::string& mountId)
{
  const auto adopter = door.find(mountId);
  if (!adopter)
  {
    return "nobody";
  }
  // What an adopter is given is a socket; these only say who they are.
  boost::asio::io_context io;
  MountedConnection connection{boost::asio::ip::tcp::socket(io), "", ""};
  std::string who;
  g_answered = &who;
  adopter(std::move(connection));
  g_answered = nullptr;
  return who;
}
}

TEST_CASE("an old service cannot unmount the replacement at the same address",
          "[mounts][front-door]") {
  FrontDoor door("front-secret");

  const auto releaseOld = door.mount("stable", named("old"));
  const auto releaseReplacement = door.mount("stable", named("replacement"));
  REQUIRE(answering(door, "stable") == "replacement");

  releaseOld();
  REQUIRE(answering(door, "stable") == "replacement");

  releaseReplacement();
  REQUIRE(answering(door, "stable") == "nobody");
}

TEST_CASE("an address goes back to the claim before it when the newer one is given up",
          "[mounts][front-door]") {
  FrontDoor door("front-secret");
  const auto releaseFirst = door.mount("stable", named("first"));
  const auto releaseSecond = door.mount("stable", named("second"));

  releaseSecond();

  REQUIRE(answering(door, "stable") == "first");
  releaseFirst();
}

TEST_CASE("a deployed board answers at its address, whoever claimed it last",
          "[mounts][front-door]") {
  // A board open in a client and the same board deployed derive the same
  // address. Opening it must not take the address, and leaving must not take
  // the address away.
  FrontDoor door("front-secret");
  const auto releaseDeployed = door.mount("stable", named("deployed"), true);
  const auto releaseClient = door.mount("stable", named("client"));
  REQUIRE(answering(door, "stable") == "deployed");

  releaseClient();
  REQUIRE(answering(door, "stable") == "deployed");

  releaseDeployed();
  REQUIRE(answering(door, "stable") == "nobody");
}

TEST_CASE("a client's copy answers once the deployed board lets go",
          "[mounts][front-door]") {
  FrontDoor door("front-secret");
  const auto releaseClient = door.mount("stable", named("client"));
  const auto releaseDeployed = door.mount("stable", named("deployed"), true);

  releaseDeployed();

  REQUIRE(answering(door, "stable") == "client");
  releaseClient();
}

TEST_CASE("a mount is given up with its handle", "[mounts][front-door]") {
  FrontDoor door("front-secret");
  {
    MountHandle held("hook", "http://h/hosted/a", door.mount("a", [](MountedConnection) {}));
    REQUIRE(held);
    REQUIRE(held.name() == "hook");
    REQUIRE(static_cast<bool>(door.find("a")));
  }
  REQUIRE_FALSE(static_cast<bool>(door.find("a")));
}

TEST_CASE("a handle assigned over releases the mount it held",
          "[mounts][front-door]") {
  FrontDoor door("front-secret");
  MountHandle held("old", "http://h/hosted/a", door.mount("a", [](MountedConnection) {}));

  held = MountHandle("new", "http://h/hosted/b", door.mount("b", [](MountedConnection) {}));

  REQUIRE_FALSE(static_cast<bool>(door.find("a")));
  REQUIRE(static_cast<bool>(door.find("b")));
  REQUIRE(held.url() == "http://h/hosted/b");

  held.release();
  REQUIRE_FALSE(held);
  REQUIRE_FALSE(static_cast<bool>(door.find("b")));
}

TEST_CASE("a handle outliving its front door releases nothing",
          "[mounts][front-door]") {
  MountHandle held;
  {
    FrontDoor door("front-secret");
    held = MountHandle("hook", "http://h/hosted/a", door.mount("a", [](MountedConnection) {}));
  }
  held.release();
  REQUIRE_FALSE(held);
}

TEST_CASE("the api is told who called, and nobody else can say so",
          "[mounts][front-door]") {
  const std::string bytes =
    "GET /runtimes HTTP/1.1\r\n"
    "Host: h\r\n"
    "x-hkp-front: guessed\r\n"
    "X-Hkp-Client: 127.0.0.1\r\n"
    "Connection: keep-alive\r\n"
    "Authorization: Bearer t\r\n"
    "\r\nbody";

  const auto passed = front_door::forApi(bytes, "the-secret", "203.0.113.9");

  // What the caller claimed about itself is gone; what this process says is
  // there once.
  REQUIRE(passed.find("guessed") == std::string::npos);
  REQUIRE(passed.find("X-Hkp-Client: 127.0.0.1") == std::string::npos);
  REQUIRE(passed.find("X-Hkp-Front: the-secret\r\n") != std::string::npos);
  REQUIRE(passed.find("X-Hkp-Client: 203.0.113.9\r\n") != std::string::npos);
  // One request per connection: who a connection belongs to is decided once.
  REQUIRE(passed.find("keep-alive") == std::string::npos);
  REQUIRE(passed.find("Connection: close\r\n") != std::string::npos);
  // The rest is as it came, body included.
  REQUIRE(passed.rfind("GET /runtimes HTTP/1.1\r\n", 0) == 0);
  REQUIRE(passed.find("Authorization: Bearer t\r\n") != std::string::npos);
  REQUIRE(passed.substr(passed.size() - 8) == "\r\n\r\nbody");
}

TEST_CASE("an upgrade is passed through as one", "[mounts][front-door]") {
  const std::string bytes =
    "GET /notifications HTTP/1.1\r\n"
    "Connection: Upgrade\r\n"
    "Upgrade: websocket\r\n"
    "\r\n";

  const auto passed = front_door::forApi(bytes, "s", "127.0.0.1");

  REQUIRE(passed.find("Connection: Upgrade\r\n") != std::string::npos);
  REQUIRE(passed.find("Connection: close") == std::string::npos);
  REQUIRE(passed.find("Upgrade: websocket\r\n") != std::string::npos);
}

TEST_CASE("only a WebSocket is passed through as an upgrade", "[mounts][front-door]") {
  for (const std::string claim : {"Connection: Upgrade\r\n", "connection: keep-alive, upgrade\r\n",
                                  "Connection: Upgrade\r\nUpgrade: h2c\r\n", "Upgrade: websocket\r\n"})
  {
    INFO(claim);
    const auto passed = front_door::forApi(
      "GET /runtimes HTTP/1.1\r\n" + claim + "\r\n", "s", "203.0.113.9");
    REQUIRE(passed.find("Connection: close\r\n") != std::string::npos);
    REQUIRE(passed.find("pgrade") == std::string::npos);
  }
}

namespace
{

class TextService final : public Service
{
public:
  explicit TextService(const std::string& id) : Service(id, "text") {}
  std::string getServiceId() const override { return "text"; }
  json getState() const override { return json::object(); }
  Data process(Data) override { return Data(std::string("<p>hello</p>")); }
};

}

TEST_CASE("a page served at a mount says its connection ends", "[mounts][front-door]") {
  // Closing without saying so leaves a proxy to find out with somebody's next
  // request, which it may not be able to send again.
  using tcp = boost::asio::ip::tcp;
  nested_fixture::NestedHost host;
  host.mountBase = "http://127.0.0.1:1";
  auto endpoint = std::make_shared<HttpServerSubservices>("mine");
  host.addService(endpoint);
  host.instances["page"] = std::make_shared<TextService>("page");
  endpoint->configure(Data(json{
    {"onRequest", json::array({{{"instanceId", "page"}, {"serviceId", "text"}}})},
    {"bypass", false},
  }));
  REQUIRE(host.adopter);

  boost::asio::io_context io;
  tcp::acceptor acceptor(io, {boost::asio::ip::address_v4::loopback(), 0});
  tcp::socket caller(io);
  caller.connect(acceptor.local_endpoint());
  host.adopter(MountedConnection{
    acceptor.accept(), "GET / HTTP/1.1\r\nHost: h\r\n\r\n", "/hosted/mine"});

  std::string answer;
  boost::system::error_code ended;
  boost::asio::read(caller, boost::asio::dynamic_buffer(answer), ended);
  REQUIRE(answer.find("text/html") != std::string::npos);
  REQUIRE(answer.find("<p>hello</p>") != std::string::npos);
  REQUIRE(answer.find("Connection: close") != std::string::npos);
  endpoint->shutdown();
}

TEST_CASE("a mount answers one request on a connection, and no other's",
          "[mounts][front-door]") {
  // A browser or a proxy sends its next request on the connection it has open,
  // and that may be one for the api or for somebody else's mount.
  using tcp = boost::asio::ip::tcp;
  nested_fixture::NestedHost host;
  host.mountBase = "http://127.0.0.1:1";
  auto endpoint = std::make_shared<HttpServerSubservices>("mine");
  host.addService(endpoint);
  nested_fixture::FakeItemService::seen().clear();
  host.instances["seen"] = std::make_shared<nested_fixture::FakeItemService>("seen");
  endpoint->configure(Data(json{
    {"onRequest", json::array({{{"instanceId", "seen"}, {"serviceId", "fake"}}})},
    {"bypass", false},
  }));
  REQUIRE(host.adopter);

  for (const std::string next : {"/runtimes", "/hosted/other/ui", "/hosted/mine/again"})
  {
    INFO(next);
    boost::asio::io_context io;
    tcp::acceptor acceptor(io, {boost::asio::ip::address_v4::loopback(), 0});
    tcp::socket caller(io);
    caller.connect(acceptor.local_endpoint());
    auto accepted = acceptor.accept();
    const auto before = nested_fixture::FakeItemService::seen().size();
    host.adopter(MountedConnection{
      std::move(accepted),
      "GET /first HTTP/1.1\r\nHost: h\r\nConnection: keep-alive\r\n\r\n",
      "/hosted/mine"});
    boost::system::error_code ignored;
    boost::asio::write(caller,
      boost::asio::buffer("GET " + next + " HTTP/1.1\r\nHost: h\r\n\r\n"), ignored);

    std::string answer;
    boost::system::error_code ended;
    boost::asio::read(caller, boost::asio::dynamic_buffer(answer), ended);
    REQUIRE(answer.find("Connection: close") != std::string::npos);
    REQUIRE(answer.find("/first") != std::string::npos);
    REQUIRE(answer.find("HTTP/1.1", 1) == std::string::npos);
    REQUIRE(nested_fixture::FakeItemService::seen().size() == before + 1);
  }
  endpoint->shutdown();
}
