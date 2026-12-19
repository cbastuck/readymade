#pragma once

#include <atomic>
#include <memory>
#include <type_traits>
#include <utility>

#include <service.h>

#include "./runtime_host.h"
#include "./sub_runtime.h"

namespace hkp
{

// What a service runs and an edit replaces, usually the pipeline nested in it.
//
// configure() publishes another one on one thread while process() is in the
// middle of it on another. Whoever runs it takes a view, and what the view
// shows stays until the view is gone. What an edit replaced is freed once
// nobody runs anything in the runtime any more, and never by a run, which may
// be on an audio device's realtime thread (RuntimeHost::retire).
//
//   // process():
//   const auto nested = m_pipeline.view();
//   return nested ? nested->process(data) : data;
//
//   // configure():
//   m_pipeline.publish(createSubRuntime(config));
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
    const auto replaced = std::exchange(m_owned, std::move(next));
    m_current.store(m_owned.get());
    if (!replaced)
    {
      return;
    }
    if constexpr (std::is_same_v<T, SubRuntime>)
    {
      replaced->shutdown();
    }
    if (auto* host = m_owner.parentHost())
    {
      host->retire(replaced);
    }
  }

private:
  const Service& m_owner;
  std::shared_ptr<T> m_owned;
  std::atomic<T*> m_current;
};

}
