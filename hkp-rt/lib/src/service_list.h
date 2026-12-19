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
//
// The same holds for what else a run goes through: a service holding a pipeline
// of its own gives the one an edit replaced to retire().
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
      m_list.acquire();
      m_services = m_list.m_current.load();
    }
    ~Reader() { m_list.release(); }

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
    , m_owned(std::make_shared<const Services>())
    , m_current(m_owned.get())
  {
  }
  ~ServiceList() { destroy(m_replaced); }

  ServiceList(const ServiceList&) = delete;
  ServiceList& operator=(const ServiceList&) = delete;

  // Between these two nothing that was replaced is freed. What a Reader does,
  // for somebody reading something else than the list.
  //
  // Called before what is to be read is looked up. An edit does it the other
  // way round, publishing before it looks at the count, so one of the two
  // always notices the other.
  void acquire() const { m_readers.fetch_add(1); }
  void release() const
  {
    if (m_readers.fetch_sub(1) == 1 && m_hasReplaced.load())
    {
      m_onReclaimable();
    }
  }

  // Keeps `replaced` until nobody is reading. To be called once nobody can
  // begin to read it any more.
  void retire(std::shared_ptr<const void> replaced)
  {
    {
      std::lock_guard<std::mutex> lock(m_mutex);
      m_replaced.push_back(std::move(replaced));
      m_hasReplaced.store(true);
    }
    reclaim();
  }

  // Gives `change` a copy of the list and publishes it, unless `change` answers
  // false. Edits wait for each other, never for a run.
  bool edit(const std::function<bool(Services&)>& change)
  {
    {
      std::lock_guard<std::mutex> lock(m_mutex);
      auto next = std::make_shared<Services>(*m_owned);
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
  //
  // One thread frees at a time, in the order things were replaced, because a
  // pipeline refers to the service holding it and is always replaced before
  // that service is. A second thread leaves its share to the first rather than
  // waiting for it, since what is destroyed may itself wait for threads.
  void reclaim()
  {
    std::unique_lock<std::mutex> lock(m_mutex);
    if (m_reclaiming)
    {
      return;
    }
    m_reclaiming = true;
    while (!m_replaced.empty() && m_readers.load() == 0)
    {
      auto freed = std::exchange(m_replaced, {});
      m_hasReplaced.store(false);
      lock.unlock();
      destroy(freed);
      lock.lock();
    }
    m_reclaiming = false;
  }

private:
  using Replaced = std::vector<std::shared_ptr<const void>>;

  static void destroy(Replaced& replaced)
  {
    for (auto& one : replaced)
    {
      one.reset();
    }
  }

  std::function<void()> m_onReclaimable;

  std::mutex m_mutex; // the three below, and publishing
  std::shared_ptr<const Services> m_owned;
  Replaced m_replaced;
  bool m_reclaiming = false;

  std::atomic<const Services*> m_current;
  mutable std::atomic<int> m_readers{0};
  std::atomic<bool> m_hasReplaced{false};
};

}
