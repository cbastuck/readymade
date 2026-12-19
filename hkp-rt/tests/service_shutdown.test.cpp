#include <catch2/catch_test_macros.hpp>

#include <memory>
#include <string>
#include <vector>

#include <app.h>
#include <service.h>
#include <types/data.h>

using namespace hkp;

// ──────────────────────────────────────────────────────────────────────────────
// A service is shut down while it still has its place, however it goes: alone,
// with its runtime, with the service it is nested in, or because the pipeline
// around it was edited. What it emits until then reaches the services after it.
// ──────────────────────────────────────────────────────────────────────────────

namespace {

// Stands for a service whose own thread is emitting when it is shut down: the
// emission a join would wait for is made by shutdown() itself.
class LastWord final : public Service {
public:
  explicit LastWord(const std::string& instanceId)
    : Service(instanceId, serviceId()) {}
  static std::string serviceId() { return "test-last-word"; }
  std::string getServiceId() const override { return serviceId(); }
  Data process(Data data) override { return data; }
  void shutdown() override {
    if (!m_said) {
      m_said = true;
      emit(json{{"word", getId()}});
    }
  }

private:
  bool m_said = false;
};

class Listener final : public Service {
public:
  explicit Listener(const std::string& instanceId)
    : Service(instanceId, serviceId()) {}
  static std::string serviceId() { return "test-last-word-listener"; }
  std::string getServiceId() const override { return serviceId(); }
  Data process(Data data) override {
    if (const auto j = getJSONFromData(data); j && j->contains("word"))
      heard().push_back((*j)["word"].get<std::string>());
    return data;
  }
  static std::vector<std::string>& heard() {
    static std::vector<std::string> words;
    return words;
  }
};

// Says something as soon as it is configured, as a service starting a thread may.
class FirstWord final : public Service {
public:
  explicit FirstWord(const std::string& instanceId)
    : Service(instanceId, serviceId()) {}
  static std::string serviceId() { return "test-first-word"; }
  std::string getServiceId() const override { return serviceId(); }
  Data process(Data data) override { return data; }
  json configure(Data data) override {
    emit(json{{"word", getId()}});
    return Service::configure(data);
  }
};

using Words = std::vector<std::string>;

json lastWord(const std::string& id) {
  return {{"serviceId", LastWord::serviceId()}, {"instanceId", id}, {"uuid", id}};
}

json holding(const std::string& serviceId, const std::string& id, json pipeline) {
  return {{"serviceId", serviceId}, {"instanceId", id}, {"uuid", id},
          {"state", {{"pipeline", std::move(pipeline)}}}};
}

// `service`, and a listener after it.
std::shared_ptr<App> appWith(json service) {
  Listener::heard().clear();
  auto app = std::make_shared<App>();
  app->registerService<LastWord>();
  app->registerService<FirstWord>();
  app->registerService<Listener>();
  app->createRuntime(json{
    {"id", "rt-1"}, {"name", "Runtime"},
    {"services", json::array({
      std::move(service),
      json{{"serviceId", Listener::serviceId()}, {"uuid", "listener"}},
    })},
  });
  return app;
}

} // namespace

TEST_CASE("a service removed on its own is shut down in its place", "[runtime][teardown]") {
  auto app = appWith(lastWord("a"));
  REQUIRE_FALSE(app->removeService("rt-1", "a").is_null());
  REQUIRE(Listener::heard() == Words{"a"});
  REQUIRE(app->getServices("rt-1").size() == 1);
}

TEST_CASE("a nested service is shut down with the one holding it", "[runtime][teardown]") {
  const auto twoDeep = holding("sub-service", "outer",
    json::array({holding("sub-service", "inner", json::array({lastWord("a")}))}));

  SECTION("when the runtime goes") {
    auto app = appWith(twoDeep);
    REQUIRE(app->removeRuntime("rt-1"));
    REQUIRE(Listener::heard() == Words{"a"});
  }
  SECTION("when the service holding it goes") {
    auto app = appWith(twoDeep);
    REQUIRE_FALSE(app->removeService("rt-1", "outer").is_null());
    REQUIRE(Listener::heard() == Words{"a"});
  }
}

TEST_CASE("a nested service is shut down when the pipeline around it is edited",
          "[runtime][teardown]") {
  auto app = appWith(holding("sub-service", "outer", json::array({lastWord("a")})));

  app->configureService("rt-1", "outer", json{{"pipeline", json::array({lastWord("b")})}});
  REQUIRE(Listener::heard() == Words{"a"});

  // The one replaced is not shut down again.
  REQUIRE(app->removeRuntime("rt-1"));
  REQUIRE(Listener::heard() == Words{"a", "b"});
}

TEST_CASE("an endpoint shuts down the services nested in it", "[runtime][teardown][http]") {
  auto app = appWith(json{
    {"serviceId", "http-server-subservices"}, {"uuid", "endpoint"},
    {"state", {{"port", 0}, {"onRequest", json::array({lastWord("a")})}}},
  });
  REQUIRE(app->removeRuntime("rt-1"));
  REQUIRE(Listener::heard() == Words{"a"});
}

TEST_CASE("a nested service may emit while it is configured", "[runtime]") {
  // In its place before it starts, with the one after it.
  auto app = appWith(holding("sub-service", "outer", json::array({
    json{{"serviceId", FirstWord::serviceId()}, {"instanceId", "a"}, {"state", json::object()}},
    json{{"serviceId", Listener::serviceId()}, {"instanceId", "nested-listener"}},
  })));
  REQUIRE(Listener::heard() == Words{"a", "a"});
}
