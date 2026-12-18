#include "./audio_plugin.h"

#include <algorithm>
#include <cctype>
#include <stdexcept>
#include <utility>

namespace hkp::plugin {

namespace {

int expectedMessageLength(uint8_t status)
{
  if (status >= 0xF8)
  {
    return 1; // System Real-Time
  }
  if (status >= 0xF0)
  {
    switch (status)
    {
      case 0xF1: // MIDI Time Code Quarter Frame
      case 0xF3: // Song Select
        return 2;
      case 0xF2: // Song Position Pointer
        return 3;
      case 0xF6: // Tune Request
        return 1;
      default:
        return 0; // 0xF0 handled as SysEx, 0xF4/F5/F7 ignored standalone
    }
  }
  switch (status & 0xF0)
  {
    case 0xC0: // Program Change
    case 0xD0: // Channel Pressure
      return 2;
    case 0x80: // Note Off
    case 0x90: // Note On
    case 0xA0: // Polyphonic Key Pressure
    case 0xB0: // Control Change
    case 0xE0: // Pitch Bend
      return 3;
    default:
      return 0;
  }
}

std::string toLowerAscii(std::string s)
{
  std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return s;
}

} // namespace

std::string_view formatName(Format format)
{
  switch (format)
  {
    case Format::au:
      return "au";
  }
  return "au";
}

std::optional<Format> parseFormat(std::string_view name)
{
  if (name == "au")
  {
    return Format::au;
  }
  return std::nullopt;
}

std::vector<RawMidiEvent> parseRawMidiBytes(const uint8_t* data, std::size_t size, int frame)
{
  std::vector<RawMidiEvent> out;
  if (!data || size == 0)
  {
    return out;
  }

  uint8_t runningStatus = 0;
  std::size_t i = 0;

  while (i < size)
  {
    const uint8_t b = data[i];

    // System Real-Time messages are single-byte and do not affect running status.
    if (b >= 0xF8)
    {
      out.push_back(RawMidiEvent{frame, {b}});
      ++i;
      continue;
    }

    // SysEx: 0xF0 ... 0xF7 (cancels running status).
    if (b == 0xF0)
    {
      runningStatus = 0;
      RawMidiEvent ev;
      ev.frame = frame;
      ev.bytes.push_back(b);
      ++i;
      while (i < size)
      {
        const uint8_t s = data[i];
        if (s >= 0xF8)
        {
          // Real-time byte interleaved inside SysEx
          out.push_back(RawMidiEvent{frame, {s}});
          ++i;
          continue;
        }
        if (s == 0xF7)
        {
          ev.bytes.push_back(s);
          ++i;
          break;
        }
        if (s >= 0x80)
        {
          // Unterminated SysEx interrupted by another status byte
          break;
        }
        ev.bytes.push_back(s);
        ++i;
      }
      out.push_back(std::move(ev));
      continue;
    }

    uint8_t status = 0;
    if (b >= 0x80)
    {
      status = b;
      ++i;
      if (status < 0xF0)
      {
        runningStatus = status;
      }
      else
      {
        runningStatus = 0; // System Common cancels running status
      }
    }
    else
    {
      if (runningStatus == 0)
      {
        // Stray data byte before any status byte
        ++i;
        continue;
      }
      status = runningStatus;
    }

    const int expected = expectedMessageLength(status);
    if (expected <= 0)
    {
      continue;
    }

    RawMidiEvent ev;
    ev.frame = frame;
    ev.bytes.reserve(static_cast<std::size_t>(expected));
    ev.bytes.push_back(status);

    while (static_cast<int>(ev.bytes.size()) < expected && i < size)
    {
      const uint8_t d = data[i];
      if (d >= 0xF8)
      {
        out.push_back(RawMidiEvent{frame, {d}});
        ++i;
        continue;
      }
      if (d >= 0x80)
      {
        // Truncated message interrupted by next status byte
        break;
      }
      ev.bytes.push_back(d);
      ++i;
    }

    if (static_cast<int>(ev.bytes.size()) == expected)
    {
      out.push_back(std::move(ev));
    }
  }

  return out;
}

AudioPlugin::AudioPlugin(PluginInfo info, double sampleRate, int maxFrames)
  : m_info(std::move(info))
  , m_sampleRate(sampleRate)
  , m_maxFrames(std::max(1, maxFrames))
{
}

void AudioPlugin::process(float* left,
                          float* right,
                          int frames,
                          const std::vector<RawMidiEvent>& events,
                          const Transport& transport)
{
  if (frames <= 0)
  {
    return;
  }

  Transport at = transport;
  const double beatsPerFrame = transport.bpm / 60.0 / m_sampleRate;
  std::size_t next = 0;

  for (int done = 0; done < frames;)
  {
    const int n = std::min(m_maxFrames, frames - done);
    const std::size_t first = next;
    while (next < events.size() && events[next].frame < done + n)
    {
      ++next;
    }
    const RawMidiEvent* slice = first < next ? (events.data() + first) : nullptr;
    run(left + done, right + done, n, slice, next - first, done, at);
    done += n;
    if (transport.playing)
    {
      at.beat = transport.beat + done * beatsPerFrame;
    }
  }
}

bool pluginsSupported()
{
#if HKP_AU_PLUGINS_ENABLED
  return true;
#else
  return false;
#endif
}

std::vector<PluginInfo> scanPlugins(bool instrumentsOnly)
{
  std::vector<PluginInfo> out;
#if HKP_AU_PLUGINS_ENABLED
  out = detail::scanAudioUnits(instrumentsOnly);
#else
  (void)instrumentsOnly;
#endif

  std::stable_sort(out.begin(), out.end(), [](const PluginInfo& a, const PluginInfo& b) {
    return std::pair(toLowerAscii(a.vendor), toLowerAscii(a.name))
         < std::pair(toLowerAscii(b.vendor), toLowerAscii(b.name));
  });
  return out;
}

AudioPluginPtr loadPlugin(const PluginInfo& info, double sampleRate, int maxFrames, bool offline)
{
  switch (info.ref.format)
  {
    case Format::au:
#if HKP_AU_PLUGINS_ENABLED
      return detail::loadAudioUnit(info, sampleRate, maxFrames, offline);
#else
      (void)sampleRate;
      (void)maxFrames;
      (void)offline;
      throw std::runtime_error("Audio Units are only supported on macOS builds with HKP_PLUGINS_ENABLED");
#endif
  }
  throw std::runtime_error("Unknown plugin format");
}

nlohmann::json toJson(const PluginInfo& info)
{
  return nlohmann::json{
    {"format", formatName(info.ref.format)},
    {"id", info.ref.id},
    {"name", info.name},
    {"vendor", info.vendor},
    {"version", info.version},
    {"instrument", info.instrument},
    {"path", info.path},
  };
}

nlohmann::json toJson(const ParameterInfo& param)
{
  nlohmann::json j{
    {"address", std::to_string(param.address)},
    {"identifier", param.identifier},
    {"name", param.name},
    {"value", param.value},
    {"min", param.minValue},
    {"max", param.maxValue},
    {"unit", param.unit},
  };
  if (!param.valueStrings.empty())
  {
    j["strings"] = param.valueStrings;
  }
  return j;
}

std::optional<PluginInfo> pluginInfoFromJson(const nlohmann::json& j)
{
  if (!j.is_object())
  {
    return std::nullopt;
  }
  const auto format = parseFormat(j.value("format", std::string()));
  const auto id = j.value("id", std::string());
  if (!format || id.empty())
  {
    return std::nullopt;
  }
  PluginInfo info;
  info.ref = {*format, id};
  info.name = j.value("name", std::string());
  info.vendor = j.value("vendor", std::string());
  info.version = j.value("version", std::string());
  info.instrument = j.value("instrument", false);
  info.path = j.value("path", std::string());
  return info;
}

std::optional<UiInputEvent> uiInputEventFromJson(const nlohmann::json& j)
{
  if (!j.is_object() || !j.contains("type") || !j["type"].is_string())
  {
    return std::nullopt;
  }
  UiInputEvent ev;
  ev.type = j["type"].get<std::string>();
  if (j.contains("x") && j["x"].is_number()) ev.x = j["x"].get<double>();
  if (j.contains("y") && j["y"].is_number()) ev.y = j["y"].get<double>();
  if (j.contains("x2") && j["x2"].is_number()) ev.x2 = j["x2"].get<double>();
  if (j.contains("y2") && j["y2"].is_number()) ev.y2 = j["y2"].get<double>();
  if (j.contains("button") && j["button"].is_number_integer()) ev.button = j["button"].get<int>();
  if (j.contains("clickCount") && j["clickCount"].is_number_integer()) ev.clickCount = j["clickCount"].get<int>();
  if (j.contains("deltaX") && j["deltaX"].is_number()) ev.deltaX = j["deltaX"].get<double>();
  if (j.contains("deltaY") && j["deltaY"].is_number()) ev.deltaY = j["deltaY"].get<double>();
  if (j.contains("key") && j["key"].is_string()) ev.key = j["key"].get<std::string>();
  if (j.contains("keyCode") && j["keyCode"].is_number_integer())
  {
    ev.keyCode = static_cast<uint16_t>(j["keyCode"].get<int>());
  }
  if (j.contains("modifiers") && j["modifiers"].is_object())
  {
    const auto& m = j["modifiers"];
    ev.shift = m.value("shift", false);
    ev.alt   = m.value("alt", false);
    ev.ctrl  = m.value("ctrl", false);
    ev.meta  = m.value("meta", false);
  }
  return ev;
}

void runMainUiLoop(std::function<void()> serverBody)
{
#if HKP_AU_PLUGINS_ENABLED
  detail::runMacMainUiLoop(std::move(serverBody));
#else
  if (serverBody)
  {
    serverBody();
  }
#endif
}

void stopMainUiLoop()
{
#if HKP_AU_PLUGINS_ENABLED
  detail::stopMacMainUiLoop();
#endif
}

} // namespace hkp::plugin
