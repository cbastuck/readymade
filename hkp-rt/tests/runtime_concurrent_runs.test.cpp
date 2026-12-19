#include <catch2/catch_test_macros.hpp>
#include <catch2/generators/catch_generators.hpp>

#include <atomic>
#include <barrier>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <future>
#include <iterator>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>

#include <app.h>
#include <service.h>
#include <types/data.h>
#include <types/message.h>

#include "deadlock_watchdog.h"
#include "files_fixture.h"
#include "main_thread_caller.h"

using namespace hkp;

// ──────────────────────────────────────────────────────────────────────────────
// Several runs are in one runtime at once: a timer, a request, an audio buffer.
// Each passes its own result on, whatever the others are doing.
// ──────────────────────────────────────────────────────────────────────────────

namespace {

// Stops a run that says `hold` until it is let go.
class Door final : public Service {
public:
  explicit Door(const std::string& id) : Service(id, serviceId()) {}
  static std::string serviceId() { return "test-runs-door"; }
  std::string getServiceId() const override { return serviceId(); }
  Data process(Data data) override {
    const auto input = getJSONFromData(data);
    if (input && input->contains("hold")) {
      s_entered.set_value();
      s_release.get_future().wait();
    }
    return data;
  }
  static inline std::promise<void> s_entered;
  static inline std::promise<void> s_release;
};

// Calls the services after it itself, as a cache does on a miss.
class Puller final : public Service {
public:
  explicit Puller(const std::string& id) : Service(id, serviceId()) {}
  static std::string serviceId() { return "test-runs-puller"; }
  std::string getServiceId() const override { return serviceId(); }
  Data process(Data data) override { return makeEarlyReturn(next(data)); }
};

class Thrower final : public Service {
public:
  explicit Thrower(const std::string& id) : Service(id, serviceId()) {}
  static std::string serviceId() { return "test-runs-thrower"; }
  std::string getServiceId() const override { return serviceId(); }
  Data process(Data data) override {
    const auto input = getJSONFromData(data);
    if (input && input->contains("throw"))
      throw std::runtime_error("as asked");
    return data;
  }
};

// Begins a run whose result it waits for, as an HTTP endpoint does.
class Asker final : public Service {
public:
  explicit Asker(const std::string& id) : Service(id, serviceId()) {}
  static std::string serviceId() { return "test-runs-asker"; }
  std::string getServiceId() const override { return serviceId(); }
  Data process(Data data) override { return data; }
  json configure(Data data) override {
    const auto config = getJSONFromData(data);
    if (config && config->contains("ask"))
      nextAsync(json{{"asked", true}}, [](Data) {});
    return Service::configure(data);
  }
};

// Answers a key with a long value made of it.
class Maker final : public Service {
public:
  explicit Maker(const std::string& id) : Service(id, serviceId()) {}
  static std::string serviceId() { return "test-runs-maker"; }
  std::string getServiceId() const override { return serviceId(); }
  Data process(Data data) override { return made(); }
  static json made() { return json{{"text", std::string(400'000, 'x')}}; }
};

struct Fixture {
  explicit Fixture(json services) : app(std::make_shared<App>()) {
    app->registerService<Door>();
    app->registerService<Puller>();
    app->registerService<Thrower>();
    app->registerService<Asker>();
    app->registerService<Maker>();
    app->createRuntime(json{{"id", "rt-1"}, {"name", "Runtime"}, {"services", std::move(services)}});
    app->setRuntimeOutputSink("rt-1", App::RuntimeOutputSink{
      [this](const Data&, MessagePurpose purpose, const std::string&, const ProcessContext*) {
        if (purpose == MessagePurpose::RESULT || purpose == MessagePurpose::RESULT_WITH_REQUEST_ID)
          ++results;
        else if (purpose == MessagePurpose::RESULT_AWAITING_RESPONSE)
          ++awaited;
      }, nullptr});
  }
  // Nothing arrives after it: the counts are read by a sink on the event loop.
  ~Fixture() { app->clearRuntimeOutputSink("rt-1"); settle(); }
  // What was sent until now has arrived.
  void settle() {
    std::promise<void> done;
    app->postCallback([&] { done.set_value(); });
    done.get_future().wait();
  }
  std::atomic<int> results{0};
  std::atomic<int> awaited{0};
  std::shared_ptr<App> app;
};

json service(const std::string& serviceId, const std::string& id, json state = json::object()) {
  return {{"serviceId", serviceId}, {"uuid", id}, {"state", std::move(state)}};
}

} // namespace

TEST_CASE("a run passes its result on while another is in progress", "[runtime][runs]") {
  Fixture fixture(json::array({
    service(Asker::serviceId(), "asker"), service(Door::serviceId(), "door"),
    service(Puller::serviceId(), "puller"), service(Thrower::serviceId(), "last"),
  }));
  Door::s_entered = std::promise<void>();
  Door::s_release = std::promise<void>();
  std::thread held([&] { fixture.app->processRuntime("rt-1", Data(json{{"hold", true}})); });
  Door::s_entered.get_future().wait();

  fixture.app->processRuntime("rt-1", Data(json{{"n", 1}}));
  fixture.settle();
  const int results = fixture.results;
  // A request waiting for the board's answer is one nobody else answers.
  fixture.app->configureService("rt-1", "asker", json{{"ask", true}});
  fixture.settle();
  const int awaited = fixture.awaited;

  Door::s_release.set_value();
  held.join();
  fixture.settle();
  CHECK(results == 1);
  CHECK(awaited == 1);
  CHECK(fixture.results == 2);
}

TEST_CASE("a run that fails does not keep back the results after it", "[runtime][runs]") {
  Fixture fixture(json::array({
    service(Puller::serviceId(), "puller"), service(Thrower::serviceId(), "thrower"),
  }));
  REQUIRE_THROWS(fixture.app->processRuntime("rt-1", Data(json{{"throw", true}})));
  fixture.settle();
  REQUIRE(fixture.results == 0);

  fixture.app->processRuntime("rt-1", Data(json{{"n", 1}}));
  fixture.settle();
  REQUIRE(fixture.results == 1);
}

TEST_CASE("every one of many runs passes on one result", "[runtime][runs][stress]") {
  DeadlockWatchdog watchdog("runs wait for each other", 60);
  Fixture fixture(json::array({
    service(Asker::serviceId(), "asker"), service(Puller::serviceId(), "puller"),
    service(Thrower::serviceId(), "last"),
  }));
  constexpr int THREADS = 4;
  constexpr int RUNS = 500;
  std::vector<std::thread> threads;
  for (int t = 0; t < THREADS; ++t)
    threads.emplace_back([&, t] {
      for (int i = 0; i < RUNS; ++i) {
        fixture.app->processRuntime("rt-1", Data(json{{"n", i}}));
        // Each keeps its place among the awaited ones, or finds none free.
        if (i % 100 == t)
          fixture.app->configureService("rt-1", "asker", json{{"ask", true}});
      }
    });
  for (auto& thread : threads)
    thread.join();
  fixture.settle();
  REQUIRE(fixture.results == THREADS * RUNS);
  REQUIRE(fixture.awaited == THREADS * RUNS / 100);
}

TEST_CASE("runs share what a cache holds", "[runtime][runs][cache][stress]") {
  DeadlockWatchdog watchdog("runs wait for each other in a cache", 60);
  FilesFixture files;
  const std::string cache = GENERATE("cache", "cache-subservices");
  const std::string mode = GENERATE("memory", "sha", "filename");
  CAPTURE(cache, mode);
  json state{{"key", "key"}};
  if (mode != "memory")
    state.update({{"persistRoot", "cached"}, {"persistMode", mode}});
  Fixture fixture(json::array({
    service(cache, "cache", state), service(Maker::serviceId(), "maker"),
  }));

  // Both ask for the same new key at about the same time, and for an old one.
  constexpr int ROUNDS = 60;
  std::barrier round(2);
  std::atomic<int> wrong{0};
  const auto whole = [&](const Data& answer) {
    const auto value = getJSONFromData(answer);
    if (!value)
      return false;
    if (mode != "filename")
      return *value == Maker::made();
    std::ifstream file((*value)["path"].get<std::string>(), std::ios::binary);
    const std::string content((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
    return content == Maker::made().dump();
  };
  const auto ask = [&](int thread) {
    for (int i = 0; i < ROUNDS; ++i) {
      round.arrive_and_wait();
      for (const int key : {i, i / 2, i * 1000 + thread})
        if (!whole(fixture.app->processRuntime("rt-1", Data(json{{"key", "k" + std::to_string(key)}}))))
          ++wrong;
    }
  };
  std::thread other(ask, 1);
  ask(2);
  other.join();
  REQUIRE(wrong == 0);
}
