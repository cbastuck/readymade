#include <catch2/catch_test_macros.hpp>

#include <array>
#include <chrono>
#include <map>
#include <memory>
#include <string>
#include <thread>

#include <boost/asio/connect.hpp>
#include <boost/asio/io_context.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <boost/asio/read.hpp>
#include <boost/asio/read_until.hpp>
#include <boost/asio/streambuf.hpp>
#include <boost/asio/write.hpp>

#include <crow.h>

#include <app.h>
#include <server.h>

#include "listening_fixture.h"

using namespace hkp;
using boost::asio::ip::tcp;
using listening::Listening;
using listening::Reply;

// ──────────────────────────────────────────────────────────────────────────────
// A page in somebody's browser against a runtime server listening on their
// machine.
//
// Every request here is sent over a real loopback socket to a real server, with
// the headers a browser would put on it — a page cannot choose its `Origin`,
// its `Sec-Fetch-Site` or its `Host`, which is what makes them worth checking.
// The rule itself is pinned row by row in origins.test.cpp; this is that it is
// applied, to every way in.
// ──────────────────────────────────────────────────────────────────────────────

namespace {

const std::string kEvil = "https://evil.example";
// A runtime a page would create to get at the machine.
const std::string kRuntime = R"({"id":"planted","name":"planted","services":[]})";

// Exposed with auth and nobody allowed: every token is refused, so the only
// way in is the one a loopback caller is given.
AuthConfig jwtWithNobodyAllowed()
{
  AuthConfig config;
  config.mode = AuthMode::Jwt;
  return config;
}

}

TEST_CASE("a caller that is not a browser drives a loopback server as before",
          "[server][origins]") {
  Listening rt("");

  const auto listed = rt.send("GET", "/runtimes");
  REQUIRE(listed.status == 200);
  REQUIRE_FALSE(listed.has("access-control-allow-origin"));

  const auto created = rt.send("POST", "/runtimes", {{"Content-Type", "application/json"}}, kRuntime);
  REQUIRE(created.status == 200);
  REQUIRE(rt.runtimeCount() == 1);
}

TEST_CASE("a foreign page cannot create a runtime with a request that needs no preflight",
          "[server][origins]") {
  Listening rt("");

  // text/plain is one of the types a browser sends cross-origin without asking
  // first, and the server reads a body whatever it is called.
  const auto refused = rt.send("POST", "/runtimes",
                               {{"Origin", kEvil}, {"Content-Type", "text/plain"}}, kRuntime);

  REQUIRE(refused.status == 403);
  // Nothing that lets the page read the answer, so it cannot tell this from a
  // server that is not running.
  REQUIRE_FALSE(refused.has("access-control-allow-origin"));
  INFO(refused.body);
  REQUIRE(refused.body.size() < 32);
  REQUIRE(rt.runtimeCount() == 0);
}

TEST_CASE("a foreign page is refused whatever it asks for", "[server][origins]") {
  Listening rt("");
  REQUIRE(rt.send("POST", "/runtimes", {{"Content-Type", "application/json"}}, kRuntime).status == 200);

  const std::map<std::string, std::string> evil{{"Origin", kEvil}, {"Content-Type", "application/json"}};
  REQUIRE(rt.send("GET", "/runtimes", evil).status == 403);
  REQUIRE(rt.send("GET", "/identity", evil).status == 403);
  REQUIRE(rt.send("POST", "/runtimes/planted/services", evil,
                  R"({"serviceId":"filesystem","instanceId":"fs"})").status == 403);
  REQUIRE(rt.send("POST", "/runtimes/planted", evil, R"({"path":"/etc/hosts"})").status == 403);
  REQUIRE(rt.send("DELETE", "/runtimes/planted", evil).status == 403);
  REQUIRE(rt.send("POST", "/discover", evil).status == 403);

  REQUIRE(rt.runtimeCount() == 1);
}

TEST_CASE("a preflight is answered for any page, and the request it allows is refused",
          "[server][origins]") {
  Listening rt("");

  // Answered before the headers naming the page are read, so the same for
  // everyone; what keeps a foreign page out is the request that follows.
  const auto preflight = rt.send("OPTIONS", "/runtimes",
                                 {{"Origin", kEvil},
                                  {"Access-Control-Request-Method", "POST"},
                                  {"Access-Control-Request-Headers", "content-type"}});
  REQUIRE(preflight.headers.at("access-control-allow-origin") == "*");

  const auto refused = rt.send("POST", "/runtimes",
                               {{"Origin", kEvil}, {"Content-Type", "application/json"}}, kRuntime);
  REQUIRE(refused.status == 403);
  REQUIRE_FALSE(refused.has("access-control-allow-origin"));
  REQUIRE(rt.runtimeCount() == 0);
}

TEST_CASE("a cross-site request sent without an origin is refused", "[server][origins]") {
  Listening rt("");

  // What an <img> or <script> on another site's page produces.
  REQUIRE(rt.send("GET", "/runtimes", {{"Sec-Fetch-Site", "cross-site"}}).status == 403);
  // The address typed into the address bar.
  REQUIRE(rt.send("GET", "/runtimes", {{"Sec-Fetch-Site", "none"}}).status == 200);
}

TEST_CASE("a page that resolved its own name to this machine is refused",
          "[server][origins]") {
  Listening rt("");

  // DNS rebinding: same-origin to the browser, so no Origin on a GET and the
  // page's own on a POST.
  REQUIRE(rt.send("GET", "/runtimes", {{"Host", "attacker.example:8887"}}).status == 403);
  REQUIRE(rt.send("POST", "/runtimes",
                  {{"Host", "attacker.example:8887"},
                   {"Origin", "http://attacker.example:8887"},
                   {"Content-Type", "text/plain"}},
                  kRuntime).status == 403);
  REQUIRE(rt.send("GET", "/runtimes", {{"Host", "localhost:8887"}}).status == 200);
  REQUIRE(rt.runtimeCount() == 0);
}

TEST_CASE("the apps and pages served from this machine are answered, and told so",
          "[server][origins]") {
  Listening rt("");

  for (const std::string origin : {"http://localhost:5173", "http://127.0.0.1:8555",
                                   "saucer://embedded", "hkp://app",
                                   "https://appassets.androidplatform.net"})
  {
    const auto listed = rt.send("GET", "/runtimes", {{"Origin", origin}});
    INFO(origin);
    REQUIRE(listed.status == 200);
    REQUIRE(listed.headers.at("access-control-allow-origin") == origin);
    REQUIRE(listed.headers.at("vary") == "Origin");
  }

  const auto preflight = rt.send("OPTIONS", "/runtimes",
                                 {{"Origin", "http://localhost:5173"},
                                  {"Access-Control-Request-Method", "POST"},
                                  {"Access-Control-Request-Headers", "content-type"}});
  REQUIRE(preflight.has("access-control-allow-origin"));
  REQUIRE(preflight.headers.at("access-control-allow-headers").find("Authorization") != std::string::npos);
}

TEST_CASE("the website is a site like any other until the host allows it",
          "[server][origins]") {
  Listening rt("");
  const std::map<std::string, std::string> website{{"Origin", "https://readymadeit.com"}};

  REQUIRE(rt.send("GET", "/runtimes", website).status == 403);

  // Allowed while the server runs, with no restart in between.
  rt.server().allowOrigins({"https://readymadeit.com"});
  const auto listed = rt.send("GET", "/runtimes", website);
  REQUIRE(listed.status == 200);
  REQUIRE(listed.headers.at("access-control-allow-origin") == "https://readymadeit.com");

  rt.server().allowOrigins({});
  REQUIRE(rt.send("GET", "/runtimes", website).status == 403);
}

TEST_CASE("a star does not open a server without auth to every page",
          "[server][origins]") {
  Listening rt("*");

  REQUIRE(rt.send("POST", "/runtimes",
                  {{"Origin", kEvil}, {"Content-Type", "text/plain"}}, kRuntime).status == 403);
  REQUIRE(rt.send("GET", "/runtimes", {{"Origin", "http://localhost:5173"}}).status == 200);
  REQUIRE(rt.runtimeCount() == 0);
}

TEST_CASE("a list replaces who may call unasked", "[server][origins]") {
  Listening rt("https://app.example");

  REQUIRE(rt.send("GET", "/runtimes", {{"Origin", "https://app.example"}}).status == 200);
  REQUIRE(rt.send("GET", "/runtimes", {{"Origin", "http://localhost:5173"}}).status == 403);
  REQUIRE(rt.send("GET", "/runtimes").status == 200);
}

TEST_CASE("a foreign page cannot open the notification socket", "[server][origins]") {
  Listening rt("");

  REQUIRE(rt.upgrade({{"Origin", kEvil}}).status != 101);
  REQUIRE(rt.upgrade({{"Origin", "http://attacker.example:8887"},
                      {"Host", "attacker.example:8887"}}).status != 101);
  REQUIRE(rt.upgrade({{"Origin", "http://localhost:5173"}}).status == 101);
  REQUIRE(rt.upgrade().status == 101);
}

TEST_CASE("with auth on, being local lets a caller in and a foreign page is asked for a token",
          "[server][origins]") {
  Listening rt("", jwtWithNobodyAllowed());

  // The owner's own tools and app, on this machine.
  REQUIRE(rt.send("GET", "/runtimes").status == 200);
  REQUIRE(rt.send("GET", "/runtimes", {{"Origin", "saucer://embedded"}}).status == 200);
  REQUIRE(rt.upgrade().status == 101);

  // A page in the owner's browser is on this machine too. It is not refused
  // outright, since it may carry a credential — but it has to.
  const auto asked = rt.send("POST", "/runtimes",
                             {{"Origin", kEvil}, {"Content-Type", "text/plain"}}, kRuntime);
  REQUIRE(asked.status == 401);
  REQUIRE_FALSE(asked.has("access-control-allow-origin"));
  REQUIRE(rt.send("GET", "/runtimes", {{"Host", "attacker.example:8887"}}).status == 401);
  REQUIRE(rt.upgrade({{"Origin", kEvil}}).status != 101);
  REQUIRE(rt.runtimeCount() == 0);
}

TEST_CASE("a request a proxy on this machine passed on is not local",
          "[server][origins][proxy]") {
  // nginx or Caddy in front of the server: every caller arrives from
  // loopback, and says where it really came from in a header.
  Listening open("");
  REQUIRE(open.send("POST", "/runtimes", {{"Content-Type", "application/json"},
                                          {"X-Forwarded-For", "203.0.113.9"}}, kRuntime).status == 403);
  REQUIRE(open.send("GET", "/runtimes", {{"Forwarded", "for=203.0.113.9"}}).status == 403);
  REQUIRE(open.upgrade({{"X-Real-IP", "203.0.113.9"}}).status != 101);
  REQUIRE(open.runtimeCount() == 0);

  Listening authed("", jwtWithNobodyAllowed());
  REQUIRE(authed.send("GET", "/runtimes").status == 200);
  REQUIRE(authed.send("GET", "/runtimes", {{"X-Forwarded-For", "203.0.113.9"}}).status == 401);
  REQUIRE(authed.upgrade({{"X-Forwarded-For", "203.0.113.9"}}).status != 101);
}

TEST_CASE("only a connection's first request is known to come from this machine",
          "[server][origins][front-door]") {
  // Behind the front door every request reaches the api from this process. A
  // second one on a connection, which nobody vouched for, would look local
  // whoever sent it, and need no token.
  Listening rt("", jwtWithNobodyAllowed(), true);
  const auto ask = [](const std::string& headers) {
    return "GET /runtimes HTTP/1.1\r\nHost: 127.0.0.1\r\n" + headers + "\r\n";
  };
  const auto admitted = [](const std::string& answers) {
    std::size_t count = 0;
    for (auto at = answers.find("HTTP/1.1 200"); at != std::string::npos;
         at = answers.find("HTTP/1.1 200", at + 1))
    {
      ++count;
    }
    return count;
  };

  REQUIRE(admitted(rt.converse({ask("")})) == 1);
  for (const std::string claim : {"", "Connection: keep-alive\r\n", "Connection: Upgrade\r\n",
                                  "Connection: keep-alive, Upgrade\r\n",
                                  "Connection: Upgrade\r\nUpgrade: h2c\r\n"})
  {
    INFO(claim);
    REQUIRE(admitted(rt.converse({ask(claim), ask("")})) == 1);
    REQUIRE(admitted(rt.converse({ask(claim), ask("")}, true)) == 1);
  }
  REQUIRE(admitted(rt.converse({ask("Connection: Upgrade\r\nUpgrade: websocket\r\n"), ask("")})) == 0);

  // The notification socket still opens through it.
  REQUIRE(rt.upgrade().status == 101);
}

TEST_CASE("the api says that a connection ends with its answer",
          "[server][front-door]") {
  // A proxy believes what an answer says, and keeps a connection that is about
  // to close for the next request, which then fails. Crow says Keep-Alive
  // whatever it does next, unless changed (3rdparty/crow/http_connection.h).
  Listening rt("", jwtWithNobodyAllowed(), true);

  for (const std::string path : {"/runtimes", "/no-such-route"})
  {
    INFO(path);
    const auto answer = rt.converse(
      {"GET " + path + " HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n"});
    REQUIRE(answer.find("Connection: close\r\n") != std::string::npos);
    REQUIRE(answer.find("Keep-Alive") == std::string::npos);
  }
  // A preflight is answered like a route that is not there.
  REQUIRE(rt.converse({"OPTIONS /runtimes HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"})
            .find("Connection: close\r\n") != std::string::npos);
  // Refused before any route is asked.
  const auto refused = rt.converse(
    {"GET /runtimes HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: " + kEvil + "\r\n\r\n"});
  REQUIRE(refused.find("HTTP/1.1 401") == 0);
  REQUIRE(refused.find("Connection: close\r\n") != std::string::npos);
}

TEST_CASE("a ticket opens the notification socket once, without a token in the address",
          "[server][origins][tickets]") {
  Listening rt("", jwtWithNobodyAllowed());
  // Behind a proxy a caller is not local, so the socket asks for a credential.
  const std::map<std::string, std::string> proxied{{"X-Forwarded-For", "203.0.113.9"}};
  REQUIRE(rt.upgrade(proxied).status != 101);

  // Minted for whoever the request was let in as — here, this machine.
  const auto minted = rt.send("POST", "/ws-tickets");
  REQUIRE(minted.status == 200);
  const auto body = nlohmann::json::parse(minted.body);
  REQUIRE(body["expiresInMs"] == 30000);
  const auto ticket = body["ticket"].get<std::string>();
  REQUIRE(ticket.size() == 64);

  REQUIRE(rt.upgrade(proxied, "?ticket=" + ticket).status == 101);
  // Used: it opens nothing again.
  REQUIRE(rt.upgrade(proxied, "?ticket=" + ticket).status != 101);
  REQUIRE(rt.upgrade(proxied, "?ticket=made-up").status != 101);

  // Not minted for a caller nobody let in.
  REQUIRE(rt.send("POST", "/ws-tickets", proxied).status == 401);
}

TEST_CASE("with auth on and a star, any page may read that it needs a token",
          "[server][origins]") {
  Listening rt("*", jwtWithNobodyAllowed());

  const auto asked = rt.send("GET", "/runtimes", {{"Origin", kEvil}});
  REQUIRE(asked.status == 401);
  // What lets a page that does hold a token learn it was not accepted.
  REQUIRE(asked.headers.at("access-control-allow-origin") == kEvil);
}

// ──────────────────────────────────────────────────────────────────────────────
// A request a host hands over in-process.
//
// The desktop app's page reaches its embedded runtime through the app, not
// through a socket: the scheme handler builds a request and passes it to
// Server::handleRequest. Such a request never crossed the network, so none of
// the above applies to it — and it never passed the middleware either, so it
// carries no context a handler could read a caller from.
//
// Regression: configuring a service this way read the caller out of a context
// that was not there, and took the app down with it.
// ──────────────────────────────────────────────────────────────────────────────

namespace {

crow::response inProcess(Server& server, crow::HTTPMethod method, const std::string& url,
                         const std::string& body = "")
{
  crow::request request;
  request.method = method;
  request.url = url;
  request.body = body;
  // What the app's page sends along, which a handler must not trip over.
  request.headers.insert({"Origin", "saucer://embedded"});
  request.headers.insert({"Content-Type", "application/json"});
  crow::response response;
  server.handleRequest(request, response);
  return response;
}

}

TEST_CASE("a request handed over in-process is served, and names nobody",
          "[server][origins][in-process]") {
  // Listening, as the app's runtime is: routes answer once the server runs.
  Listening rt("");
  auto& server = rt.server();

  const auto created = inProcess(
    server, crow::HTTPMethod::Post, "/runtimes",
    R"({"id":"local","name":"local","services":[{"uuid":"clock","serviceId":"timer","serviceName":"Timer"}]})");
  REQUIRE(created.code == 200);

  // Each of these asks who the caller is.
  const auto configured = inProcess(
    server, crow::HTTPMethod::Post, "/runtimes/local/services/clock", R"({"periodic":false})");
  REQUIRE(configured.code == 200);

  const auto processedService = inProcess(
    server, crow::HTTPMethod::Post, "/runtimes/local/services/clock/process", R"({"tick":1})");
  REQUIRE(processedService.code < 500);

  const auto processed = inProcess(
    server, crow::HTTPMethod::Post, "/runtimes/local", R"({"tick":1})");
  REQUIRE(processed.code < 500);
}

// ──────────────────────────────────────────────────────────────────────────────
// A server that goes while its app is still saying things.
//
// An app outlives its server, and what its services report reaches the server
// from the app's own loop — which can be in the middle of handing a report
// over when the server is destroyed.
//
// Regression: the loop went on into a server that was no longer there.
// ──────────────────────────────────────────────────────────────────────────────

TEST_CASE("a server can go while its app's services are still reporting",
          "[server][lifecycle]") {
  auto app = std::make_shared<App>();
  app->createRuntime(json::parse(
    R"({"id":"local","name":"local","services":[{"uuid":"clock","serviceId":"timer","serviceName":"Timer"}]})"));
  // Several reports per tick, a tick every millisecond.
  app->configureService("local", "clock", json{
    {"periodic", true}, {"periodicValue", 1}, {"periodicUnit", "ms"}, {"restart", true},
  });

  for (int round = 0; round < 50; ++round)
  {
    Server server(app, "test-rt", "", "", {});
    std::this_thread::sleep_for(std::chrono::milliseconds(2));
  }
  SUCCEED("every server was destroyed with nothing still inside it");
}

TEST_CASE("notification WebSockets reply to empty close frames without a reserved wire status", "[server][websocket][close]") {
  Listening listening("");
  const auto reply = listening.closeReply(false);
  REQUIRE(static_cast<unsigned char>(reply[0]) == 0x88);
  REQUIRE(static_cast<unsigned char>(reply[1]) == 0);
  REQUIRE(reply.size() == 2);
}

TEST_CASE("notification WebSockets echo a normal close status", "[server][websocket][close]") {
  Listening listening("");
  const auto reply = listening.closeReply(true);
  REQUIRE(static_cast<unsigned char>(reply[0]) == 0x88);
  REQUIRE(static_cast<unsigned char>(reply[1]) == 2);
  REQUIRE(reply.substr(2) == std::string("\x03\xe8", 2));
}
