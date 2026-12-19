#include "latency_critical.h"

#include <atomic>

#if defined(__APPLE__)
#include <TargetConditionals.h>
#endif

namespace hkp {

namespace {
std::atomic<int> s_held{0};
} // namespace

// On macOS they are in latency_critical_mac.mm.
#if defined(__APPLE__) && TARGET_OS_OSX
void* beginLatencyCriticalActivity(const char* reason);
void endLatencyCriticalActivity(void* activity);
#else
static void* beginLatencyCriticalActivity(const char*) { return nullptr; }
static void endLatencyCriticalActivity(void*) {}
#endif

LatencyCritical::LatencyCritical(const char* reason)
  : m_activity(beginLatencyCriticalActivity(reason))
{
  s_held.fetch_add(1, std::memory_order_relaxed);
}

LatencyCritical::~LatencyCritical()
{
  endLatencyCriticalActivity(m_activity);
  s_held.fetch_sub(1, std::memory_order_relaxed);
}

int LatencyCritical::heldCount() noexcept
{
  return s_held.load(std::memory_order_relaxed);
}

} // namespace hkp
