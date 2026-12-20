#pragma once

#include <atomic>
#include <memory>
#include <mutex>
#include <type_traits>
#include <utility>

#include <service.h>

#include "./runtime_host.h"
#include "./sub_runtime.h"

namespace hkp
{

// A value that configure() replaces while process() may be using it: a
// service's settings, the pipeline nested in it, a connection it holds.
//
// An edit never changes the value in place, it publishes another one. A run
// takes a view, and what the view shows stays the same until the view is gone,
// so a run never waits for an edit and never sees half of one. What was
// replaced is freed once nobody runs anything in the runtime any more, and
// never by a run, which may be on an audio device's realtime thread
// (RuntimeHost::retire).
//
// This holds for each Published on its own. Settings that have to match each
// other belong together in one struct.
//
//   // Settings
//   const auto settings = m_settings.view();                            // process()
//   m_settings.edit([&](Settings& next) { next.key = (*j)["key"]; });   // configure()
//
//   // A nested pipeline
//   const auto nested = m_pipeline.view();                              // process()
//   return nested ? nested->process(data) : data;
//   m_pipeline.publish(createSubRuntime(config));                       // configure()
template <typename T>
class Published
{
public:
  class View
  {
  public:
    View() = default;
    explicit operator bool() const { return m_value != nullptr; }
    T* operator->() const { return m_value; }
    T& operator*() const { return *m_value; }

  private:
    friend class Published;
    // The use is declared before what is looked up: see ServiceList::acquire.
    explicit View(const Published& published)
      : m_use(published.m_owner.parentHost())
      , m_value(published.m_current.load())
    {
    }
    HostUse m_use;
    T* m_value = nullptr;
  };

  // `owner` is the service this is a member of.
  explicit Published(const Service& owner, std::shared_ptr<T> initial = nullptr)
    : m_owner(owner)
    , m_owned(std::move(initial))
    , m_current(m_owned.get())
  {
  }
  Published(const Published&) = delete;
  Published& operator=(const Published&) = delete;

  // From any thread. Takes no lock and frees nothing.
  View view() const { return View(*this); }

  // For configure(), which is what replaces it and so needs no view of it.
  const std::shared_ptr<T>& current() const { return m_owned; }

  // The services of a replaced pipeline are shut down here, whether or not a
  // run is still inside it: what they drive themselves ends with the edit.
  void publish(std::shared_ptr<T> next)
  {
    std::shared_ptr<T> replaced;
    {
      std::lock_guard<std::mutex> lock(m_editing);
      replaced = replace(std::move(next));
    }
    if (!replaced)
    {
      return;
    }
    if constexpr (std::is_same_v<T, SubRuntime>)
    {
      replaced->shutdown();
    }
    retire(std::move(replaced));
  }

  // Gives `change` a copy of what is published, and publishes that. From any
  // thread, a run included: edits wait for each other, never for a run. When
  // `change` throws, nothing changes.
  //
  // A view the caller itself holds is not to be used after this: outside a
  // runtime, what it shows is freed here.
  template <typename Change>
  void edit(Change change)
  {
    std::shared_ptr<T> replaced;
    {
      std::lock_guard<std::mutex> lock(m_editing);
      auto next = std::make_shared<T>(*m_owned);
      change(*next);
      replaced = replace(std::move(next));
    }
    retire(std::move(replaced));
  }

private:
  std::shared_ptr<T> replace(std::shared_ptr<T> next)
  {
    auto replaced = std::exchange(m_owned, std::move(next));
    m_current.store(m_owned.get());
    return replaced;
  }

  void retire(std::shared_ptr<T> replaced)
  {
    if (auto* host = m_owner.parentHost())
    {
      host->retire(std::move(replaced));
    }
  }

  const Service& m_owner;
  std::mutex m_editing; // m_owned, and publishing
  std::shared_ptr<T> m_owned;
  std::atomic<T*> m_current;
};

}
