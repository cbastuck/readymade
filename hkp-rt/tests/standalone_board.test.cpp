#include <catch2/catch_test_macros.hpp>

#include <fstream>
#include <string>

#include <standalone_board.h>
#include <types/validation.h>

using namespace hkp;
using nlohmann::json;

// ──────────────────────────────────────────────────────────────────────────────
// A board handed to a standalone hkp-rt.
//
// The server runs the one runtime the board means for it — what a coordinator
// would have sent it — and refuses, saying why, whenever that is not plain.
// ──────────────────────────────────────────────────────────────────────────────

namespace {

json board(json runtimes, json services)
{
  return json{
    {"boardName", "A Board"},
    {"runtimes", std::move(runtimes)},
    {"services", std::move(services)},
  };
}

json rest(const std::string& id, const std::string& remote = "")
{
  json runtime = {{"id", id}, {"name", id + " name"}, {"type", "rest"}};
  if (!remote.empty())
  {
    runtime["remote"] = remote;
  }
  return runtime;
}

json browser(const std::string& id)
{
  return json{{"id", id}, {"name", id}, {"type", "browser"}};
}

json service(const std::string& uuid)
{
  return json{{"uuid", uuid}, {"serviceId", "monitor"}, {"serviceName", "Monitor"}};
}

}

TEST_CASE("A runtime config is not mistaken for a board", "[standalone-board]")
{
  CHECK_FALSE(isBoardDocument(json{{"id", "rt"}, {"name", "rt"}, {"services", json::array()}}));
  CHECK(isBoardDocument(board(json::array(), json::object())));
}

TEST_CASE("The embedded runtime is taken without being named", "[standalone-board]")
{
  const auto taken = runtimeFromBoard(board(
    json::array({browser("ui"), rest("node", "node"), rest("remote", "embedded")}),
    json{{"ui", json::array({service("a")})}, {"remote", json::array({service("b")})}}));

  REQUIRE(taken.error.empty());
  CHECK(taken.config["id"] == "remote");
  CHECK(taken.config["name"] == "remote name");
  CHECK(taken.config["boardName"] == "A Board");
  CHECK(taken.config["services"] == json::array({service("b")}));
}

TEST_CASE("A board's only REST runtime is taken without being named", "[standalone-board]")
{
  const auto taken = runtimeFromBoard(board(
    json::array({browser("ui"), rest("rt", "")}),
    json{{"rt", json::array({service("x")})}}));

  REQUIRE(taken.error.empty());
  CHECK(taken.config["id"] == "rt");
}

TEST_CASE("More than one candidate has to be named", "[standalone-board]")
{
  const auto runtimes = json::array({rest("one"), rest("two")});
  const auto services = json{{"one", json::array()}, {"two", json::array({service("s")})}};

  const auto ambiguous = runtimeFromBoard(board(runtimes, services));
  CHECK(ambiguous.error.find("one, two") != std::string::npos);

  const auto named = runtimeFromBoard(board(runtimes, services), "two");
  REQUIRE(named.error.empty());
  CHECK(named.config["services"] == json::array({service("s")}));
}

TEST_CASE("Only a REST runtime that exists is run", "[standalone-board]")
{
  const auto b = board(json::array({browser("ui"), rest("rt")}), json::object());

  CHECK(runtimeFromBoard(b, "nope").error.find("no runtime \"nope\"") != std::string::npos);
  CHECK(runtimeFromBoard(b, "ui").error.find("browser runtime") != std::string::npos);
  CHECK_FALSE(runtimeFromBoard(board(json::array({browser("ui")}), json::object())).error.empty());
}

TEST_CASE("A runtime using a block is refused rather than run without it", "[standalone-board]")
{
  const auto taken = runtimeFromBoard(board(
    json::array({rest("rt")}),
    json{{"rt", json::array({
      {{"uuid", "outer"}, {"serviceId", "sub-service"},
       {"state", {{"pipeline", json::array({{{"block", "my-block"}, {"params", json::object()}}})}}}},
    })}}));

  CHECK(taken.error.find("my-block") != std::string::npos);
}

TEST_CASE("The runtime's state and the board's assets go with it", "[standalone-board]")
{
  auto runtime = rest("rt");
  runtime["state"] = {{"logging", true}};
  auto b = board(json::array({runtime}), json{{"rt", json::array()}});
  b["assets"] = json::array({{{"id", "page"}, {"mediaType", "text/html"}, {"text", "<p>hi</p>"}}});

  const auto taken = runtimeFromBoard(b);
  REQUIRE(taken.error.empty());
  CHECK(taken.config["state"]["logging"] == true);
  CHECK(taken.config["assets"] == b["assets"]);
}

TEST_CASE("The remote instrument demo board yields a runtime hkp-rt accepts", "[standalone-board]")
{
  std::ifstream file(std::string(HKP_RT_LIB_DIR) + "/../../boards/remote-instrument-demo-board.json");
  REQUIRE(file.is_open());
  const auto document = json::parse(file);

  const auto taken = runtimeFromBoard(document);
  REQUIRE(taken.error.empty());
  CHECK(taken.config["id"] == "remote");

  const auto validated = validateRuntime(taken.config);
  REQUIRE(validated);
  REQUIRE(validated->services.size() == 2);
  CHECK(validated->services[0].serviceId == "http-server-subservices");
  CHECK(validated->services[0].instanceId == "endpoint");
  CHECK(validated->boardName == "Remote Instrument");
}
