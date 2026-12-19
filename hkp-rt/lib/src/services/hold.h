#pragma once

#include <atomic>
#include <memory>
#include <string>

#include <types/types.h>
#include <service.h>
#include <types/data.h>

// For the host's slots(): Service forward-declares RuntimeHost, and reaching a
// member of it needs the definition.
#include "../runtime_host.h"
#include "../published.h"

/**
 * Service Documentation
 * Service ID: hold
 * Service Name: Hold
 * Runtime: hkp-rt
 * Modes: none — either a slot with a declared role, or a property that discriminates
 * Key Config: slot + op, or property
 * IO: in=anything -> out=the held value, or Null while nothing is held
 * Arrays: an array carries no property, so it reads
 * Binary: holdable in a slot; a property cannot discriminate on one
 * MixedData: same
 *
 * Sample-and-hold: a pipeline entered from two sides — a producer that runs on
 * its own schedule and a consumer that arrives whenever it arrives — needs the
 * producer's latest value to survive between runs. Hold keeps it.
 *
 * **Which side is calling can be said two ways**, and a board picks one.
 *
 * With a `slot`, the board says outright: `op` is `write` or `read`, and two
 * Holds naming one slot are the two ends of it. Nothing inspects the value, so
 * anything can be held — bytes, a ring buffer, a document — and the two ends
 * may sit in pipelines that never meet, which is what an endpoint's separate
 * entry points are. Where the cells live is the host's to decide
 * (RuntimeHost::slots): the service owning both pipelines, or the runtime.
 *
 * With a `property` and no slot, the input says: an input carrying that
 * property is the producer, its value replaces what is held, and every call —
 * that one included — emits the held value under the same property name, so the
 * services after Hold cannot tell the two sides apart. That is the older
 * arrangement, and the only one available where the two sides share one
 * pipeline, since there is nothing but the value to tell them apart. A null
 * held value is an empty one, so a producer cannot hold null.
 *
 * Mirrors hkp-node's and hkp-python's `hold`.
 */
namespace hkp {

class Hold : public Service
{
public:
  static std::string serviceId() { return "hold"; }

  Hold(const std::string& instanceId)
    : Service(instanceId, serviceId())
  {
  }

  std::string getServiceId() const override
  {
    return serviceId();
  }

  json configure(Data data) override
  {
    auto j = getJSONFromData(data);
    if (j)
    {
      m_settings.edit([&](Settings& next) { change(next, *j); });
    }

    sendNotification(holdState(*m_settings.view()));
    return Service::configure(data);
  }

  json getState() const override
  {
    return Service::mergeStateWith(holdState(*m_settings.view()));
  }

  // Bypass is handled by Service::startProcess, which passes the input straight
  // through without calling this at all.
  Data process(Data data) override
  {
    const auto settings = m_settings.view();
    if (!settings->slot.empty())
    {
      return useSlot(*settings, data);
    }

    // Nothing named is nothing to hold: an unconfigured Hold is a wire.
    if (settings->property.empty())
    {
      return data;
    }

    if (const auto incoming = carriedValue(*settings, data); !incoming.is_null())
    {
      write(*settings, Data(incoming));
      ++settings->cell->writeCount;
    }
    else
    {
      ++settings->cell->readCount;
    }

    sendNotification(holdState(*settings));

    const auto held = getJSONFromData(read(*settings));
    if (!held || held->is_null())
    {
      return Null();
    }

    return Data(json{ { settings->property, *held } });
  }

private:
  // What is held, and how often each side has called for it.
  struct Cell
  {
    // What is held when no slot names somewhere else to hold it. A store of
    // one, under no name, for what it takes care of between threads.
    SlotStore own;
    std::atomic<int> readCount{0};
    std::atomic<int> writeCount{0};
  };

  struct Settings
  {
    std::string property;
    std::string slot;
    std::string op = "read";
    // Goes with what it was written for: a run still under the settings before
    // an edit writes into the cell of those, not into this one's.
    std::shared_ptr<Cell> cell = std::make_shared<Cell>();
  };

  void change(Settings& next, const json& config)
  {
    if (config.contains("property") && config["property"].is_string())
    {
      const std::string property = config["property"].get<std::string>();
      if (property != next.property)
      {
        // What is held belongs to the property it was written for.
        forget(next);
      }
      next.property = property;
    }

    if (config.contains("slot") && config["slot"].is_string())
    {
      const std::string slot = config["slot"].get<std::string>();
      if (slot != next.slot)
      {
        // A slot is an address, and what was held belongs to the old one —
        // but it belongs to whoever else is still reading it, so only this
        // service's own cell is cleared, never the host's.
        next.cell = std::make_shared<Cell>();
      }
      next.slot = slot;
    }

    if (config.contains("op") && config["op"].is_string())
    {
      const std::string op = config["op"].get<std::string>();
      if (op == "read" || op == "write")
      {
        next.op = op;
      }
    }

    if (config.contains("action") && config["action"] == "clear")
    {
      forget(next);
    }
  }

  /**
   * A call on a Hold whose role is declared rather than inferred.
   *
   * A write emits **its input unchanged**, so the pass it belongs to carries on
   * as though the Hold were not there; a read emits what is held, **raw**, so
   * it can be the whole of what a pipeline answers with. Neither looks at the
   * value, which is what lets a slot hold what a property never could.
   */
  Data useSlot(const Settings& settings, Data data)
  {
    if (settings.op == "write")
    {
      write(settings, data);
      ++settings.cell->writeCount;
      sendNotification(holdState(settings));
      return data;
    }

    ++settings.cell->readCount;
    sendNotification(holdState(settings));
    const auto held = read(settings);
    // Nothing held is nothing to pass on, the same as everywhere else — a
    // consumer that arrives before the producer has run stops here.
    if (isUndefined(held))
    {
      return Null();
    }
    return held;
  }

  /** What is held, from wherever this Hold holds it. */
  Data read(const Settings& settings) const
  {
    auto* host = settings.slot.empty() ? nullptr : parentHost();
    return host ? host->slots().get(settings.slot) : settings.cell->own.get("");
  }

  void write(const Settings& settings, Data value)
  {
    auto* host = settings.slot.empty() ? nullptr : parentHost();
    if (host)
    {
      host->slots().set(settings.slot, std::move(value));
      return;
    }
    // No store to share through — a Hold outside any host that provides one
    // still holds, for itself alone, rather than dropping what it was given.
    settings.cell->own.set("", std::move(value));
  }

  /**
   * The value an input carries for the held property, if it carries one at all
   * — anything else makes the call a read rather than a write. A null value is
   * indistinguishable from an absent one on purpose: neither is something to
   * hold.
   */
  static json carriedValue(const Settings& settings, const Data& data)
  {
    const auto inputJson = getJSONFromData(data);
    if (!inputJson || !inputJson->is_object() || !inputJson->contains(settings.property))
    {
      return json();
    }
    return (*inputJson)[settings.property];
  }

  /**
   * Back to how the service started. The counts go with the value: they say how
   * often each side has called for what is held now, and left running across a
   * clear they would describe a value that is gone.
   */
  void forget(Settings& next)
  {
    next.cell = std::make_shared<Cell>();
    if (!next.slot.empty())
    {
      if (auto* host = parentHost())
      {
        host->slots().set(next.slot, Data());
      }
    }
  }

  json holdState(const Settings& settings) const
  {
    // Only the arrangement in use is reported. A state property a service does
    // not act on is one a board keeps and a reader has to discount, and an
    // omitted one is erased from the board the next time it is saved.
    json state = settings.slot.empty()
      ? json{ { "property", settings.property } }
      : json{ { "slot", settings.slot }, { "op", settings.op } };
    state["held"] = reportable(read(settings));
    state["readCount"] = settings.cell->readCount.load();
    state["writeCount"] = settings.cell->writeCount.load();
    return state;
  }

  /**
   * What is held, as something safe to put in state.
   *
   * State is read back into the board and sent to everyone watching, so what a
   * Hold reports has to be worth carrying. A value that is bytes, or simply
   * large — a rendered document, an audio buffer — is described instead of
   * copied: the size is what a reader is looking for at that point, and the
   * value itself is on its way to whatever asked for it regardless.
   */
  static json reportable(const Data& value)
  {
    if (isUndefined(value) || isNull(value))
    {
      return json();
    }
    if (const auto bytes = getBinaryFromData(value))
    {
      return "[" + std::to_string(bytes->size()) + " bytes]";
    }
    const auto asJson = getJSONFromData(value);
    if (!asJson)
    {
      return "[" + stringify(value) + "]";
    }
    const auto dumped = asJson->dump();
    if (dumped.size() > kReportableLimit)
    {
      return "[" + std::to_string(dumped.size()) + " characters]";
    }
    return *asJson;
  }

  // Beyond this, what is held is described rather than sent.
  static constexpr size_t kReportableLimit = 2048;

  Published<Settings> m_settings{*this, std::make_shared<Settings>()};
};

}
