#pragma once

#include <chrono>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include <service.h>
#include <types/types.h>

#include "../common/latency_critical.h"
#include "../plugin/audio_plugin.h"

/**
 * Service Documentation
 * Service ID: instrument
 * Service Name: Instrument
 * Runtime: hkp-rt
 * Modes: unspecified
 * Key Config: pluginFormat, pluginId, sampleRate, blockSize, channels, transport, presetState
 * IO: in=raw MIDI (BinaryData / JSON / MixedData) + optional transport update -> out=FloatRingBuffer
 * Arrays: JSON array of raw MIDI bytes or {frame, bytes} event objects
 * Binary: raw MIDI byte stream input; FloatRingBuffer float32 audio output
 * MixedData: meta JSON (transport, blockSize/frameCount, reset) + binary raw MIDI bytes
 *
 * Hosts an installed local instrument plugin (Audio Units on macOS; VST3 to
 * follow). Each process() call feeds any incoming raw MIDI messages and
 * transport updates to the instantiated plugin, renders one audio block of
 * `blockSize` frames (or the per-call `blockSize` / `frameCount` override),
 * and emits the resulting float32 samples in a FloatRingBuffer (mono downmix
 * or stereo interleaved, configured via `channels`).
 *
 * A caller that renders faster than real time (a DAW bouncing) says so with
 * `offline`, and describes tempo changes and jumps inside a block with
 * `transportChanges`, so one call may cover several of its own blocks.
 *
 * A caller that lines the audio up with something else first sends its format to
 * `/format`. The answer names the plugin and says how many frames late it plays,
 * and no audio time passes.
 *
 * A caller that keeps the plugin's sound (a DAW, with its project) gives it to
 * `/sound`. `/format` says which revision of the sound the plugin has, and
 * GET `/ui/sound` hands out the sound itself.
 *
 * What a caller says it plays with (`sampleRate`, `channels`, `offline`,
 * `transport`) is in effect until the next one says otherwise, and is reported
 * as `live`. The configuration keeps the values the board gives for callers
 * that say nothing, and is all that a saved board holds.
 *
 * Calls with no MIDI input (Undefined, Null, empty JSON, or transport-only
 * ticks) still render a full block so self-generating instruments,
 * arpeggiators, and note release tails work cleanly.
 *
 * Every call returns a buffer of its own, so callers on different threads each
 * get the block rendered for them. They still share the one plugin and its time.
 */
namespace hkp {

class Instrument : public Service
{
public:
  static std::string serviceId() { return "instrument"; }

  explicit Instrument(const std::string& instanceId);
  ~Instrument();

  json configure(Data data) override;
  std::string getServiceId() const override { return serviceId(); }
  json getState() const override;
  Data process(Data data = Undefined()) override;

private:
  // What audio is rendered with.
  struct Format
  {
    double sampleRate = 44100.0;
    int channels = 1;
    bool offline = false;
    plugin::Transport transport;
  };
  static json toJson(const Format& format);

  void ensureScannedLocked() const;
  bool reloadPluginLocked();
  void captureSoundLocked();
  void soundMayHaveChangedLocked();
  int64_t soundRevisionLocked();
  bool setOfflineLocked(bool offline);
  bool resetLocked();
  Data failLocked(const std::string& message);
  // What there is to tell about a format that has changed, if it is time to.
  std::optional<json> liveNewsLocked();
  std::optional<Data> handleUiRequest(const json& envelope);

  mutable std::mutex m_mutex;

  // Configuration
  std::string m_pluginFormat = "au";
  std::string m_pluginId;
  Format m_configured;
  int m_blockSize = 512;
  std::string m_presetStateBase64;

  // In effect: as configured, until a caller says otherwise.
  Format m_live;
  bool m_played = false;
  json m_toldLive;
  std::chrono::steady_clock::time_point m_toldLiveAt;
  // The sound the plugin is given when it is loaded: the configured one, or the
  // one it had before it was loaded again.
  std::vector<uint8_t> m_presetBytes;
  // Counts up whenever the sound may have changed. It starts somewhere else in
  // every instance, so that a caller does not take one for another.
  int64_t m_soundRevision;
  // A plugin may take a moment to act on an edit, so it counts once more then.
  std::optional<std::chrono::steady_clock::time_point> m_soundSettlesAt;

  // Discovery cache (lazy-initialized on first getState / load / rescan)
  mutable bool m_scanned = false;
  mutable std::vector<plugin::PluginInfo> m_availablePlugins;

  // Loaded plugin instance and reusable render scratch
  plugin::AudioPluginPtr m_plugin;
  // Held exactly while m_plugin is: whoever plays it, often another app on this
  // machine, needs its blocks on time with this one in the background.
  std::optional<LatencyCritical> m_latencyCritical;
  std::vector<plugin::RawMidiEvent> m_pendingMidi;
  std::vector<float> m_left;
  std::vector<float> m_right;
  std::vector<float> m_interleaved;

  std::string m_error;
};

} // namespace hkp
