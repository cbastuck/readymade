#pragma once

#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include <nlohmann/json.hpp>

namespace hkp::plugin {

enum class Format
{
  au,
};

std::string_view formatName(Format format);
std::optional<Format> parseFormat(std::string_view name);

// Identifies an installed plugin. For Audio Units this is the three four-char
// codes separated by single spaces ("aumu dls  appl"), matching Beatblocs.
struct PluginRef
{
  Format format = Format::au;
  std::string id;

  bool operator==(const PluginRef&) const = default;
};

struct PluginInfo
{
  PluginRef ref;
  std::string name;
  std::string vendor;
  std::string version;
  bool instrument = false;
  std::string path;
};

// A raw MIDI message scheduled `frame` samples into the block being rendered.
struct RawMidiEvent
{
  int frame = 0;
  std::vector<uint8_t> bytes;
};

// Musical timing at the start of a rendered block. Plugins that follow host
// tempo or transport (arpeggiators, step sequencers, synced LFOs) read this.
struct Transport
{
  double bpm = 120.0;
  double beat = 0.0;
  bool playing = false;
  int numerator = 4;
  int denominator = 4;
};

// Splits a raw MIDI byte stream (1/2/3-byte channel/system messages, running
// status, real-time bytes, and SysEx 0xF0..0xF7) into individual messages.
std::vector<RawMidiEvent> parseRawMidiBytes(const uint8_t* data, std::size_t size, int frame = 0);

// One instantiated audio plugin configured for a fixed sample rate and max
// render block size, producing stereo planar float32 output.
class AudioPlugin
{
public:
  virtual ~AudioPlugin() = default;

  AudioPlugin(const AudioPlugin&) = delete;
  AudioPlugin& operator=(const AudioPlugin&) = delete;

  const PluginInfo& info() const { return m_info; }
  double sampleRate() const { return m_sampleRate; }
  int maxFrames() const { return m_maxFrames; }

  // Renders `frames` samples into `left` and `right` in place. `events` must
  // be ordered by `frame` (caller may pass more frames than `maxFrames()` —
  // this chunks automatically and advances `transport.beat` across chunks).
  void process(float* left,
               float* right,
               int frames,
               const std::vector<RawMidiEvent>& events,
               const Transport& transport);

  // Silences held notes, delay lines, and internal tails.
  virtual void reset() = 0;

  // Opaque preset state in the plugin format's native representation
  // (XML .aupreset plist for Audio Units). Empty if unavailable.
  virtual std::vector<uint8_t> state() = 0;
  virtual bool setState(const std::vector<uint8_t>& state) = 0;

  // Reported processing latency in frames.
  virtual int latency() = 0;

protected:
  AudioPlugin(PluginInfo info, double sampleRate, int maxFrames);

  // Renders `frames <= maxFrames()`. Events in `[events, events + eventCount)`
  // fall within `[frameOffset, frameOffset + frames)`.
  virtual void run(float* left,
                   float* right,
                   int frames,
                   const RawMidiEvent* events,
                   std::size_t eventCount,
                   int frameOffset,
                   const Transport& transport) = 0;

  PluginInfo m_info;
  double m_sampleRate;
  int m_maxFrames;
};

using AudioPluginPtr = std::shared_ptr<AudioPlugin>;

// True when at least one plugin backend is compiled into this build.
bool pluginsSupported();

// Scans plugins installed on the local machine, sorted by vendor then name.
std::vector<PluginInfo> scanPlugins(bool instrumentsOnly = false);

// Instantiates a plugin at `sampleRate` ready to render up to `maxFrames` per
// internal chunk. Throws std::runtime_error on failure.
AudioPluginPtr loadPlugin(const PluginInfo& info,
                          double sampleRate,
                          int maxFrames = 512,
                          bool offline = false);

nlohmann::json toJson(const PluginInfo& info);
std::optional<PluginInfo> pluginInfoFromJson(const nlohmann::json& j);

namespace detail {
#if HKP_AU_PLUGINS_ENABLED
std::vector<PluginInfo> scanAudioUnits(bool instrumentsOnly);
AudioPluginPtr loadAudioUnit(const PluginInfo& info, double sampleRate, int maxFrames, bool offline);
#endif
} // namespace detail

} // namespace hkp::plugin
