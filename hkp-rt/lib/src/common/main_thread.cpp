#include "main_thread.h"

#include <condition_variable>
#include <memory>
#include <mutex>
#include <utility>

#if defined(__APPLE__)
#include <TargetConditionals.h>
#include <dispatch/dispatch.h>
#include <pthread.h>
#endif

namespace hkp::main_thread {

#if defined(__APPLE__)

namespace {

std::mutex s_mutex;
std::condition_variable s_changed;
// How many Blocked are held, and how often one was taken: a waiter leaves when
// the second moves on from what it saw, even if the first is back at zero by
// the time it looks.
int s_blocked = 0;
unsigned long s_blockedCount = 0;

struct Job
{
  std::function<void()> work;
  bool abandoned = false; // under s_mutex
  bool done = false;      // under s_mutex
};

void runJob(void* context)
{
  std::unique_ptr<std::shared_ptr<Job>> held(static_cast<std::shared_ptr<Job>*>(context));
  Job& job = **held;
  bool abandoned = false;
  {
    std::lock_guard<std::mutex> lock(s_mutex);
    abandoned = job.abandoned;
  }
  if (!abandoned)
  {
    job.work();
  }
  // Let go of here rather than by whoever drops the job last: what the work
  // holds may belong to the main thread.
  job.work = nullptr;
  {
    std::lock_guard<std::mutex> lock(s_mutex);
    job.done = true;
  }
  s_changed.notify_all();
}

} // namespace

bool isCurrent()
{
  return pthread_main_np() != 0;
}

bool run(std::function<void()> work)
{
  if (isCurrent())
  {
    work();
    return true;
  }

  auto job = std::make_shared<Job>();
  job->work = std::move(work);

  std::unique_lock<std::mutex> lock(s_mutex);
  if (s_blocked > 0)
  {
    return false;
  }
  const auto seen = s_blockedCount;
  dispatch_async_f(dispatch_get_main_queue(), new std::shared_ptr<Job>(job), runJob);
  s_changed.wait(lock, [&]() { return job->done || s_blockedCount != seen; });
  if (!job->done)
  {
    job->abandoned = true;
    return false;
  }
  return true;
}

void post(std::function<void()> work)
{
  if (isCurrent())
  {
    work();
    return;
  }
  auto job = std::make_shared<Job>();
  job->work = std::move(work);
  dispatch_async_f(dispatch_get_main_queue(), new std::shared_ptr<Job>(std::move(job)), runJob);
}

Blocked::Blocked()
  : m_active(isCurrent())
{
  if (m_active)
  {
    {
      std::lock_guard<std::mutex> lock(s_mutex);
      ++s_blocked;
      ++s_blockedCount;
    }
    s_changed.notify_all();
  }
}

Blocked::~Blocked()
{
  if (m_active)
  {
    std::lock_guard<std::mutex> lock(s_mutex);
    --s_blocked;
  }
}

#else

bool isCurrent()
{
  return false;
}

bool run(std::function<void()> work)
{
  work();
  return true;
}

void post(std::function<void()> work)
{
  work();
}

Blocked::Blocked()
  : m_active(false)
{
}

Blocked::~Blocked() = default;

#endif

void join(std::thread& thread)
{
  if (thread.joinable())
  {
    Blocked blocked;
    thread.join();
  }
}

// On macOS it is in main_thread_mac.mm.
#if !defined(__APPLE__) || !TARGET_OS_OSX
void serve(std::function<void()> body)
{
  body();
}
#endif

} // namespace hkp::main_thread
