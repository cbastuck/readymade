#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <memory>
#include <thread>

#include <app.h>

#include "deadlock_watchdog.h"
#include "main_thread.h"

using namespace hkp;

// Catch2 runs a test on the main thread, so a test here stands for the process:
// nothing takes work for the main thread unless the test does.

TEST_CASE("serve takes the work asked of the main thread until its body returns", "[main-thread]")
{
  DeadlockWatchdog watchdog("the main thread does not take the work asked of it");

  const auto here = std::this_thread::get_id();
  std::thread::id bodyThread;
  std::thread::id workThread;
  bool ran = false;

  main_thread::serve([&]() {
    bodyThread = std::this_thread::get_id();
    ran = main_thread::run([&]() { workThread = std::this_thread::get_id(); });
  });

  REQUIRE(ran);
#if defined(__APPLE__)
  REQUIRE(bodyThread != here);
#endif
  REQUIRE(workThread == here);

  // And again: one serving leaves nothing behind that ends the next.
  std::atomic<int> count{0};
  main_thread::serve([&]() {
    for (int i = 0; i < 3; ++i)
    {
      main_thread::run([&]() { ++count; });
    }
  });
  REQUIRE(count == 3);
}

#if defined(__APPLE__)

TEST_CASE("a thread waiting for the main thread is let go when that waits for it", "[main-thread]")
{
  DeadlockWatchdog watchdog("a thread waits for the main thread, which waits for that thread");

  std::atomic<bool> waiting{false};
  std::atomic<bool> answer{true};
  std::thread worker([&]() {
    waiting = true;
    answer = main_thread::run([]() {});
  });
  while (!waiting)
  {
    std::this_thread::yield();
  }
  std::this_thread::sleep_for(std::chrono::milliseconds(50));

  main_thread::join(worker);
  REQUIRE_FALSE(answer);

  // Nothing is left to wait for, here as for a thread never started.
  main_thread::join(worker);
}

TEST_CASE("a thread asking while the main thread is blocked is turned away", "[main-thread]")
{
  DeadlockWatchdog watchdog("a thread waits for a main thread known to be blocked");

  std::atomic<bool> answer{true};
  main_thread::Blocked blocked;
  std::thread worker([&]() { answer = main_thread::run([]() {}); });
  worker.join();
  REQUIRE_FALSE(answer);
}

TEST_CASE("an app goes away while its event loop needs the main thread", "[main-thread]")
{
  DeadlockWatchdog watchdog("the app waits for its event loop, which waits for the main thread");

  auto app = std::make_unique<App>();
  std::atomic<bool> waiting{false};
  std::atomic<bool> answer{true};
  app->postCallback([&]() {
    waiting = true;
    answer = main_thread::run([]() {});
  });
  while (!waiting)
  {
    std::this_thread::yield();
  }
  app.reset();
  REQUIRE_FALSE(answer);
}

#endif // __APPLE__
