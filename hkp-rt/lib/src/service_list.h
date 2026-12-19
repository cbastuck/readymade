#pragma once

#include <atomic>
#include <functional>
#include <memory>
#include <mutex>
#include <utility>
#include <vector>

namespace hkp
{

class Service;

// The ordered services of a runtime, read by every run and edited while runs
// are in progress.
//
// A list is never changed once it is published. An edit publishes a new one, so
// a run goes through the list it started with to its end, whatever is added,
// moved or removed meanwhile.
//
// Reading neither locks nor allocates, and frees nothing: a run may be on an
// audio device's realtime thread, and letting go of a removed service there
// would destroy it there. What an edit replaced is therefore kept until nobody
// is reading, and freed by reclaim().
class ServiceList
{
public:
  using Services = std::vector<std::shared_ptr<Service>>;

  // Holds the current list in place for as long as it stands.
  class Reader
  {
  public:
    explicit Reader(const ServiceList& list)
      : m_list(list)
    {
      // Counted before the list is looked up. An edit does it the other way
      // round, publishing before it looks at the count, so one of the two
      // always notices the other.
      m_list.m_readers.fetch_add(1);
      m_services = m_list.m_current.load();
    }

    ~Reader()
    {
      if (m_list.m_readers.fetch_sub(1) == 1 && m_list.m_hasReplaced.load())
      {
        m_list.m_onReclaimable();
      }
    }

    Reader(const Reader&) = delete;
    Reader& operator=(const Reader&) = delete;

    const Services& operator*() const { return *m_services; }
    const Services* operator->() const { return m_services; }

  private:
    const ServiceList& m_list;
    const Services* m_services;
  };

  // `onReclaimable` is called by the last reader to finish while something
  // replaced is waiting to be freed. It runs on that reader's thread, so it
  // arranges for reclaim() to be called on another rather than calling it.
  explicit ServiceList(std::function<void()> onReclaimable)
    : m_onReclaimable(std::move(onReclaimable))
    , m_owned(std::make_unique<const Services>())
    , m_current(m_owned.get())
  {
  }

  ServiceList(const ServiceList&) = delete;
  ServiceList& operator=(const ServiceList&) = delete;

  // Gives `change` a copy of the list and publishes it, unless `change` answers
  // false. Edits wait for each other, never for a run.
  bool edit(const std::function<bool(Services&)>& change)
  {
    {
      std::lock_guard<std::mutex> lock(m_mutex);
      auto next = std::make_unique<Services>(*m_owned);
      if (!change(*next))
      {
        return false;
      }
      m_replaced.push_back(std::move(m_owned));
      m_owned = std::move(next);
      m_current.store(m_owned.get());
      m_hasReplaced.store(true);
    }
    reclaim();
    return true;
  }

  // Frees what edits replaced, and with it the services no longer in the list,
  // on the calling thread. Does nothing while somebody is reading: the last of
  // them says when to try again.
  void reclaim()
  {
    std::vector<std::unique_ptr<const Services>> freed; // after the lock is released
    std::lock_guard<std::mutex> lock(m_mutex);
    if (m_readers.load() == 0)
    {
      freed.swap(m_replaced);
      m_hasReplaced.store(false);
    }
  }

private:
  std::function<void()> m_onReclaimable;

  std::mutex m_mutex; // the two below, and publishing
  std::unique_ptr<const Services> m_owned;
  std::vector<std::unique_ptr<const Services>> m_replaced;

  std::atomic<const Services*> m_current;
  mutable std::atomic<int> m_readers{0};
  std::atomic<bool> m_hasReplaced{false};
};

}
