#include <catch2/catch_test_macros.hpp>
#include <catch2/generators/catch_generators.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <future>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include <app.h>
#include <service.h>
#include <types/data.h>

#include "deadlock_watchdog.h"
#include "main_thread_caller.h"

using namespace hkp;

// ──────────────────────────────────────────────────────────────────────────────
// A board is edited while it runs: a service is added, moved or removed on one
// thread while another is in the middle of the pipeline. A run goes to its end
// through the services it started with; the next one sees the edit.
// ──────────────────────────────────────────────────────────────────────────────

namespace {

// The services called, in order.
class Trace {
public:
  void add(const std::string& id) {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_ids.push_back(id);
  }
  std::vector<std::string> take() {
    std::lock_guard<std::mutex> lock(m_mutex);
    return std::exchange(m_ids, {});
  }

private:
  std::mutex m_mutex;
  std::vector<std::string> m_ids;
};

Trace g_trace;

class Step final : public Service {
public:
  explicit Step(const std::string& id) : Service(id, serviceId()) {}
  static std::string serviceId() { return "test-edit-step"; }
  std::string getServiceId() const override { return serviceId(); }
  Data process(Data data) override {
    g_trace.add(getId());
    return data;
  }
};

// Holds the run in place until it is let go, then passes the value on: by
// returning it, or by calling the services after it as a cache does on a miss.
class Gate final : public Service {
public:
  explicit Gate(const std::string& id) : Service(id, serviceId()) {}
  ~Gate() { s_destroyedOn = std::this_thread::get_id(); s_alive = false; }
  static std::string serviceId() { return "test-edit-gate"; }
  std::string getServiceId() const override { return serviceId(); }
  Data process(Data data) override {
    g_trace.add(getId());
    s_alive = true;
    s_entered.set_value();
    s_release.get_future().wait();
    return s_pulls ? next(data) : data;
  }
  void shutdown() override { s_shutDown = true; }
  static void reset(bool pulls) {
    s_shutDown = false;
    s_entered = std::promise<void>();
    s_release = std::promise<void>();
    s_pulls = pulls;
  }
  static inline std::promise<void> s_entered;
  static inline std::promise<void> s_release;
  static inline bool s_pulls = false;
  static inline std::atomic<bool> s_alive{false};
  static inline std::atomic<bool> s_shutDown{false};
  static inline std::atomic<std::thread::id> s_destroyedOn{};
};

// Emits on a thread of its own, from when it is told to start until it is shut
// down, as fast as it can.
class Source final : public Service {
public:
  explicit Source(const std::string& id) : Service(id, serviceId()) {}
  ~Source() { shutdown(); }
  static std::string serviceId() { return "test-edit-source"; }
  std::string getServiceId() const override { return serviceId(); }
  Data process(Data data) override { return data; }
  json configure(Data data) override {
    const auto config = getJSONFromData(data);
    if (config && config->contains("start"))
      m_thread = std::thread([this] {
        while (!m_stop) {
          next(json{{"n", 1}});
          ++s_runs;
          // The reports of each run queue up on the event loop.
          if (s_runs % 64 == 0)
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
      });
    return Service::configure(data);
  }
  void shutdown() override {
    m_stop = true;
    if (m_thread.joinable())
      m_thread.join();
  }
  static inline std::atomic<int> s_runs{0};

private:
  std::atomic<bool> m_stop{false};
  std::thread m_thread;
};

// Emits when asked to, from wherever it is asked.
class Emitter final : public Service {
public:
  explicit Emitter(const std::string& id) : Service(id, serviceId()) {}
  static std::string serviceId() { return "test-edit-emitter"; }
  std::string getServiceId() const override { return serviceId(); }
  Data process(Data data) override { return data; }
  // Its last emission comes after it was shut down, as it is destroyed.
  ~Emitter() { s_lastWasNull = isNull(next(json{{"late", true}})); }
  static inline bool s_lastWasNull = false;
};

json nested(const std::string& serviceId, const std::string& id) {
  return {{"serviceId", serviceId}, {"instanceId", id}};
}

json service(const std::string& serviceId, const std::string& id) {
  return {{"serviceId", serviceId}, {"uuid", id}};
}

std::shared_ptr<App> appWith(json services) {
  g_trace.take();
  auto app = std::make_shared<App>();
  app->registerService<Step>();
  app->registerService<Gate>();
  app->registerService<Source>();
  app->registerService<Emitter>();
  app->createRuntime(json{{"id", "rt-1"}, {"name", "Runtime"}, {"services", std::move(services)}});
  return app;
}

void append(App& app, const std::string& serviceId, const std::string& id) {
  ServiceConfiguration config;
  config.serviceId = serviceId;
  config.instanceId = id;
  app.appendService("rt-1", config);
}

using Ids = std::vector<std::string>;

// What every service holding a pipeline takes into it: a value for an If to
// match, a key for a cache, a whole group for a Gather.
const json INPUT = {
  {"value", 1}, {"key", "k"}, {"cacheOptions", {{"strategy", "no-cache"}}},
  {"item", 1}, {"group", "g"}, {"index", 0}, {"total", 1},
};

// A service holding a pipeline: what it is configured with besides, and where
// in its configuration the pipeline goes.
struct Holder {
  std::string serviceId;
  json config;
  json::json_pointer pipelineAt;

  json with(json pipeline) const {
    auto result = config;
    result[pipelineAt] = std::move(pipeline);
    return result;
  }
  // The pipeline alone. A track is named by the list it is in.
  json edit(json pipeline) const {
    if (pipelineAt.to_string().starts_with("/tracks"))
      return with(std::move(pipeline));
    json result;
    result[pipelineAt] = std::move(pipeline);
    return result;
  }
};

const Holder SUB_SERVICE{"sub-service", json::object(), "/pipeline"_json_pointer};
const Holder ITERATOR{"iterator", json::object(), "/pipeline"_json_pointer};
const Holder GATHER{"gather", json::object(), "/pipeline"_json_pointer};
const Holder IF{"if", {{"condition", {{"value", 1}}}}, "/pipeline"_json_pointer};
const Holder CACHE{"cache-subservices", {{"key", "key"}}, "/pipeline"_json_pointer};
const Holder TRACK{"tracks", {{"tracks", json::array({json{{"name", "t"}}})}},
                   "/tracks/0/pipeline"_json_pointer};
const Holder REDUCER{"tracks", {{"tracks", json::array({json{{"name", "t"}}})}},
                     "/reduce"_json_pointer};
const Holder ENDPOINT{"http-server-subservices", {{"port", 0}, {"bypass", false}},
                      "/onProcess"_json_pointer};

json holding(const Holder& holder, const std::string& id, json pipeline) {
  return {{"serviceId", holder.serviceId}, {"uuid", id}, {"instanceId", id},
          {"state", holder.with(std::move(pipeline))}};
}

// A run that is held inside the gate, on a thread of its own.
struct HeldRun {
  explicit HeldRun(App& app, bool pulls = false) {
    Gate::reset(pulls);
    thread = std::thread([this, &app] {
      id = std::this_thread::get_id();
      result = app.processRuntime("rt-1", Data(INPUT));
    });
    Gate::s_entered.get_future().wait();
  }
  void finish() {
    Gate::s_release.set_value();
    thread.join();
  }
  std::thread::id id;
  std::thread thread;
  Data result;
};

} // namespace

TEST_CASE("a run goes on through the services it started with", "[runtime][edit]") {
  auto app = appWith(json::array({
    service(Step::serviceId(), "a"), service(Gate::serviceId(), "gate"),
    service(Step::serviceId(), "b"), service(Step::serviceId(), "c"),
  }));
  HeldRun run(*app);

  SECTION("when one ahead of it is removed") {
    REQUIRE_FALSE(app->removeService("rt-1", "b").is_null());
    run.finish();
    REQUIRE(g_trace.take() == Ids{"a", "gate", "b", "c"});

    HeldRun next(*app);
    next.finish();
    REQUIRE(g_trace.take() == Ids{"a", "gate", "c"});
  }
  SECTION("when one is added") {
    append(*app, Step::serviceId(), "d");
    run.finish();
    REQUIRE(g_trace.take() == Ids{"a", "gate", "b", "c"});

    HeldRun next(*app);
    next.finish();
    REQUIRE(g_trace.take() == Ids{"a", "gate", "b", "c", "d"});
  }
  SECTION("when they are rearranged") {
    REQUIRE_FALSE(app->rearrangeServices("rt-1", {"c", "gate", "a", "b"}).is_null());
    run.finish();
    REQUIRE(g_trace.take() == Ids{"a", "gate", "b", "c"});

    HeldRun next(*app);
    next.finish();
    REQUIRE(g_trace.take() == Ids{"c", "gate", "a", "b"});
  }
}

TEST_CASE("a service removed while it is running finishes the run", "[runtime][edit]") {
  auto app = appWith(json::array({
    service(Gate::serviceId(), "gate"), service(Step::serviceId(), "after"),
  }));
  // Returning its result, and calling the services after it itself.
  const bool pulls = GENERATE(false, true);
  HeldRun run(*app, pulls);

  REQUIRE_FALSE(app->removeService("rt-1", "gate").is_null());
  REQUIRE(app->getServices("rt-1").size() == 1);
  REQUIRE(Gate::s_alive);

  run.finish();
  REQUIRE(g_trace.take()[1] == "after");
  REQUIRE_FALSE(isNull(run.result));

  // Destroyed once nobody is running it, and not by the run: that may be a
  // realtime thread, or the service's own.
  REQUIRE(waitUntil([] { return !Gate::s_alive; }));
  REQUIRE(Gate::s_destroyedOn.load() != run.id);
}

TEST_CASE("a removed service is destroyed at once when nothing runs", "[runtime][edit]") {
  auto app = appWith(json::array({service(Gate::serviceId(), "gate")}));
  Gate::s_alive = true;
  REQUIRE_FALSE(app->removeService("rt-1", "gate").is_null());
  REQUIRE_FALSE(Gate::s_alive);
}

TEST_CASE("what a service emits after it was removed goes nowhere", "[runtime][edit]") {
  auto app = appWith(json::array({
    service(Emitter::serviceId(), "emitter"), service(Step::serviceId(), "after"),
  }));
  Emitter::s_lastWasNull = false;
  REQUIRE_FALSE(app->removeService("rt-1", "emitter").is_null());
  REQUIRE(Emitter::s_lastWasNull);
  REQUIRE(g_trace.take().empty());
}

TEST_CASE("services are added, moved and removed while a source emits", "[runtime][edit][stress]") {
  DeadlockWatchdog watchdog("editing a runtime waits for its runs", 60);
  auto app = appWith(json::array({
    service(Source::serviceId(), "source"), service(Step::serviceId(), "a"),
    service(Step::serviceId(), "last"),
  }));
  app->configureService("rt-1", "source", json{{"start", true}});
  const int before = Source::s_runs;
  std::atomic<bool> stop{false};
  std::thread reader([&] {
    while (!stop) {
      app->getServices("rt-1");
      app->getServiceState("rt-1", "a");
      g_trace.take();
    }
  });
  for (int i = 0; i < 400; ++i) {
    append(*app, Step::serviceId(), "b");
    app->rearrangeServices("rt-1", {"source", "b", "a", "last"});
    app->removeService("rt-1", "b");
  }
  const bool ran = waitUntil([&] { return Source::s_runs > before + 100; });
  stop = true;
  reader.join();
  REQUIRE(ran);
  REQUIRE(app->getServices("rt-1").size() == 3);
}

TEST_CASE("a run goes on through the nested pipeline it entered", "[runtime][edit][nested]") {
  const auto holder = GENERATE(SUB_SERVICE, ITERATOR, GATHER, IF, CACHE, TRACK, REDUCER, ENDPOINT);
  CAPTURE(holder.serviceId, holder.pipelineAt.to_string());
  auto app = appWith(json::array({holding(holder, "outer", json::array({
    nested(Gate::serviceId(), "gate"), nested(Step::serviceId(), "old"),
  }))}));
  HeldRun run(*app);

  app->configureService("rt-1", "outer",
                        holder.edit(json::array({nested(Step::serviceId(), "new")})));
  // What the replaced pipeline drives itself ends with the edit.
  REQUIRE(Gate::s_shutDown);
  REQUIRE(Gate::s_alive);

  const bool removed = GENERATE(false, true);
  if (removed) {
    // The service goes as well, with a run still in the pipeline it held.
    REQUIRE_FALSE(app->removeService("rt-1", "outer").is_null());
  }
  run.finish();
  REQUIRE(g_trace.take() == Ids{"gate", "old"});
  REQUIRE(waitUntil([] { return !Gate::s_alive; }));
  REQUIRE(Gate::s_destroyedOn.load() != run.id);

  app->processRuntime("rt-1", Data(INPUT));
  REQUIRE(g_trace.take() == (removed ? Ids{} : Ids{"new"}));
}

TEST_CASE("a nested pipeline is edited while runs enter it", "[runtime][edit][nested][stress]") {
  DeadlockWatchdog watchdog("editing a nested pipeline waits for its runs", 60);
  const auto holder = GENERATE(SUB_SERVICE, IF, CACHE, TRACK, REDUCER);
  CAPTURE(holder.serviceId, holder.pipelineAt.to_string());
  const auto edited = [&holder](int steps) {
    auto pipeline = json::array();
    for (int i = 0; i < steps; ++i)
      pipeline.push_back(nested(Step::serviceId(), "s" + std::to_string(i)));
    return holder.edit(std::move(pipeline));
  };
  auto app = appWith(json::array({holding(holder, "outer", json::array())}));

  std::atomic<bool> stop{false};
  std::atomic<int> runs{0};
  std::thread runner([&] {
    while (!stop) {
      app->processRuntime("rt-1", Data(INPUT));
      if (++runs % 64 == 0)
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
  });
  for (int i = 0; i < 150; ++i)
    app->configureService("rt-1", "outer", edited(1 + i % 3));
  const bool ran = waitUntil([&] { return runs > 100; });
  stop = true;
  runner.join();
  REQUIRE(ran);
}

TEST_CASE("a nested pipeline is edited while a service beside it emits",
          "[runtime][edit][nested][stress]") {
  // The source's own thread enters the inner pipeline, with no run of the
  // runtime around it.
  DeadlockWatchdog watchdog("editing a nested pipeline waits for its runs", 60);
  auto app = appWith(json::array({holding(SUB_SERVICE, "outer", json::array({
    nested(Source::serviceId(), "source"),
    holding(SUB_SERVICE, "inner", json::array({nested(Step::serviceId(), "a")})),
  }))}));
  app->configureService("rt-1", "outer.source", json{{"start", true}});
  const int before = Source::s_runs;
  for (int i = 0; i < 300; ++i) {
    app->configureService("rt-1", "outer.inner",
                          json{{"appendService", nested(Step::serviceId(), "b")}});
    app->configureService("rt-1", "outer.inner", json{{"removeService", "b"}});
  }
  REQUIRE(waitUntil([&] { return Source::s_runs > before + 100; }));
}

TEST_CASE("an If's condition is changed while runs are matched against it",
          "[runtime][edit][stress]") {
  DeadlockWatchdog watchdog("changing a condition waits for the runs", 60);
  // Every condition matches: a run that gets past the If saw one that nobody set.
  const std::vector<json> conditions{
    {{"value", 1}},
    {{"key", "k"}, {"cacheOptions", {{"strategy", "no-cache"}}}},
    {{"value", 1}, {"group", "g"}, {"total", 1}},
  };
  auto app = appWith(json::array({
    holding(IF, "if", json::array({nested(Step::serviceId(), "inside")})),
    service(Step::serviceId(), "after"),
  }));

  std::atomic<bool> stop{false};
  std::atomic<int> runs{0};
  std::atomic<int> missed{0};
  std::thread runner([&] {
    while (!stop) {
      app->processRuntime("rt-1", Data(INPUT));
      if (g_trace.take() != Ids{"inside"})
        ++missed;
      if (++runs % 64 == 0)
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
  });
  for (int i = 0; i < 3000; ++i) {
    const auto& condition = conditions[i % conditions.size()];
    const auto state = app->configureService("rt-1", "if", json{{"condition", condition}});
    if (i == 0)
      CHECK(state.dump().find(condition.dump()) != std::string::npos);
  }
  const bool ran = waitUntil([&] { return runs > 100; });
  stop = true;
  runner.join();
  REQUIRE(ran);
  REQUIRE(missed == 0);
}

namespace {

// A service whose settings are changed, what it is changed between, and what a
// run may answer: each of these belongs to one of the settings as a whole.
struct Edited {
  std::string name;
  std::string serviceId;
  json initial;
  std::vector<json> edits;
  std::vector<json> answers;
};

// Long enough to live on the heap, where a value read while it is replaced is
// gone rather than merely mixed.
const std::string LONG_A(200, 'a');
const std::string LONG_B(300, 'b');

std::vector<Edited> editedServices() {
  return {
    {"map", "map", json::object(),
     {{{"template", {{"a=", "params.value + 1"}, {"text", LONG_A}}}, {"mode", "replace"}},
      {{"template", {{"b=", "[params.key, params.group]"}, {"text", LONG_B}}}, {"mode", "replace"}},
      {{"template", {{"c", 1}}}, {"mode", "add"}}},
     {{{"a", 2}, {"text", LONG_A}},
      {{"b", {"k", "g"}}, {"text", LONG_B}},
      [] { json merged = INPUT; merged["c"] = 1; return merged; }()}},
    // What a pass warns about is part of the state.
    {"map that warns", "map", json::object(),
     {{{"template", {{"a=", "params." + LONG_A}}}}, {{"template", {{"b=", "params." + LONG_B}}}}},
     {{{"a", nullptr}}, {{"b", nullptr}}}},
    // The first template matches under AND only, the second under OR only.
    {"filter", "filter", {{"open", true}},
     {{{"template", {{"value", 1}, {"key", "k"}}}, {"mode", "AND"}},
      {{"template", {{"value", 1}, {"absent", LONG_A}}}, {"mode", "OR"}}},
     {INPUT}},
    {"cache", "cache", json::object(),
     {{{"key", "key"}, {"outputKey", LONG_A}, {"excluded", {"^no", "^nor"}}},
      {{"key", "group"}, {"outputKey", LONG_B}, {"excluded", {"^neither"}}}},
     {INPUT}},
    {"cache-subservices", "cache-subservices", json::object(),
     {{{"key", "key"}, {"outputKey", LONG_A}, {"excluded", {"^no", "^nor"}}},
      {{"key", "group"}, {"outputKey", LONG_B}, {"excluded", {"^neither"}}}},
     {INPUT}},
    // One property's value is never answered under the other's name.
    {"hold", "hold", json::object(),
     {{{"property", "value"}}, {{"property", "key"}}},
     {{{"value", 1}}, {{"key", "k"}}}},
    {"hold with a slot", "hold", {{"op", "write"}},
     {{{"slot", LONG_A}}, {{"slot", LONG_B}}},
     {INPUT}},
  };
}

} // namespace

TEST_CASE("a service's settings are changed while runs use them", "[runtime][edit][settings][stress]") {
  for (const auto& edited : editedServices()) {
    DYNAMIC_SECTION(edited.name) {
      DeadlockWatchdog watchdog("changing settings waits for the runs", 60);
      auto config = edited.initial;
      config.update(edited.edits.back());
      auto app = appWith(json::array({
        json{{"serviceId", edited.serviceId}, {"uuid", "edited"}, {"state", config}},
        service(Step::serviceId(), "after"),
      }));

      std::atomic<bool> stop{false};
      std::atomic<int> runs{0};
      std::atomic<int> mixed{0};
      std::thread runner([&] {
        while (!stop) {
          const auto answer = getJSONFromData(app->processRuntime("rt-1", Data(INPUT)));
          const bool whole = answer &&
            std::find(edited.answers.begin(), edited.answers.end(), *answer) != edited.answers.end();
          if (!whole || g_trace.take() != Ids{"after"})
            ++mixed;
          if (++runs % 64 == 0)
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
      });
      std::thread reader([&] {
        while (!stop)
          app->getServiceState("rt-1", "edited");
      });
      for (int i = 0; i < 1500; ++i)
        app->configureService("rt-1", "edited", edited.edits[i % edited.edits.size()]);
      const bool ran = waitUntil([&] { return runs > 100; });
      stop = true;
      runner.join();
      reader.join();
      REQUIRE(ran);
      REQUIRE(mixed == 0);
    }
  }
}

TEST_CASE("a Map learns its template from one run and maps the next", "[runtime][edit][settings][stress]") {
  // Sensing changes the settings from inside a run, beside edits of them and
  // beside a run the Map is told to make itself.
  DeadlockWatchdog watchdog("sensing waits for the runs", 60);
  auto app = appWith(json::array({
    json{{"serviceId", "map"}, {"uuid", "map"}}, service(Step::serviceId(), "after"),
  }));
  std::atomic<bool> stop{false};
  std::thread runner([&] {
    int runs = 0;
    while (!stop) {
      app->processRuntime("rt-1", Data(json{{"text", LONG_A}}));
      if (++runs % 64 == 0)
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
  });
  for (int i = 0; i < 500; ++i) {
    app->configureService("rt-1", "map", json{{"sensingMode", true}});
    app->configureService("rt-1", "map", json{{"mode", i % 2 ? "add" : "replace"}});
    app->configureService("rt-1", "map",
                          json{{"command", {{"action", "inject"}, {"params", {{"text", LONG_A}}}}}});
  }
  const bool learned = waitUntil([&] {
    return app->getServiceState("rt-1", "map")["sensingMode"] == false;
  });
  stop = true;
  runner.join();
  REQUIRE(learned);
  REQUIRE(app->getServiceState("rt-1", "map")["template"] == json{{"text", LONG_A}});
}
