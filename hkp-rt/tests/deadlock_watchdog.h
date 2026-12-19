#pragma once

#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <thread>

// Ends the process when a test is still running after `seconds`. A main thread
// that is deadlocked cannot be unwound, so there is no failing more gently.
class DeadlockWatchdog
{
public:
  explicit DeadlockWatchdog(const char* what, int seconds = 8)
    : m_thread([this, what, seconds]() {
        std::unique_lock<std::mutex> lock(m_mutex);
        if (!m_cv.wait_for(lock, std::chrono::seconds(seconds), [this]() { return m_done; }))
        {
          std::fprintf(stderr, "DEADLOCK: %s\n", what);
          std::fflush(stderr);
          std::_Exit(1);
        }
      })
  {
  }

  ~DeadlockWatchdog()
  {
    {
      std::lock_guard<std::mutex> lock(m_mutex);
      m_done = true;
    }
    m_cv.notify_all();
    m_thread.join();
  }

private:
  std::mutex m_mutex;
  std::condition_variable m_cv;
  bool m_done = false;
  std::thread m_thread;
};
