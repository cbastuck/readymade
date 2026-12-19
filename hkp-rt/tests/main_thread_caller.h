#pragma once

#include <atomic>
#include <chrono>
#include <functional>
#include <string>
#include <thread>

#include <service.h>
#include <types/data.h>

#include "main_thread.h"

// Stands for any service with work only the main thread may do: it asks for a
// turn there on every call, and counts the calls that got that far.
class MainThreadCaller final : public hkp::Service
{
public:
  explicit MainThreadCaller(const std::string& instanceId)
    : Service(instanceId, serviceId())
  {
  }
  static std::string serviceId() { return "test-main-thread-caller"; }
  std::string getServiceId() const override { return serviceId(); }

  hkp::Data process(hkp::Data data) override
  {
    ++calls();
    hkp::main_thread::run([]() {});
    return data;
  }

  static std::atomic<int>& calls()
  {
    static std::atomic<int> count{0};
    return count;
  }
};

inline bool waitUntil(const std::function<bool()>& check)
{
  for (int i = 0; i < 300 && !check(); ++i)
  {
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }
  return check();
}
