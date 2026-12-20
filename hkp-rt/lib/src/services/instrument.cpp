#include "./instrument.h"

#include "../mount.h"

#include <assets.h>
#include <main_thread.h>

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstring>
#include <stdexcept>
#include <utility>

#include <boost/beast/core/detail/base64.hpp>

namespace hkp {

namespace {

constexpr double kMinSampleRate = 8000.0;
constexpr double kMaxSampleRate = 384000.0;
constexpr int kMinBlockSize = 1;

// How often a changed format is told at most. A tempo can change with every
// block.
constexpr auto kLiveNewsInterval = std::chrono::milliseconds(250);

// How long a plugin may take to act on an edit made in its window.
constexpr auto kSoundSettles = std::chrono::seconds(2);

std::string encodePresetBase64(const std::vector<uint8_t>& bytes)
{
  if (bytes.empty())
  {
    return {};
  }
  std::string out(boost::beast::detail::base64::encoded_size(bytes.size()), '\0');
  const auto written = boost::beast::detail::base64::encode(out.data(), bytes.data(), bytes.size());
  out.resize(written);
  return out;
}

std::optional<std::vector<uint8_t>> decodePresetBase64(const std::string& text)
{
  if (text.empty())
  {
    return std::vector<uint8_t>{};
  }
  auto decoded = ::hkp::decodeBase64(text);
  if (!decoded)
  {
    return std::nullopt;
  }
  return std::vector<uint8_t>(decoded->begin(), decoded->end());
}

int hexNibble(char c)
{
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
  if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
  return -1;
}

// Parses a hex string like "90 3C 64" or "903c64" (ignoring spaces, commas,
// colons, and optional 0x prefixes) into raw bytes.
bool parseHexBytes(const std::string& text, std::vector<uint8_t>& out, std::string& error)
{
  std::string digits;
  digits.reserve(text.size());
  for (std::size_t i = 0; i < text.size(); ++i)
  {
    const char c = text[i];
    if (std::isspace(static_cast<unsigned char>(c)) || c == ',' || c == ':' || c == '-')
    {
      continue;
    }
    if (c == '0' && i + 1 < text.size() && (text[i + 1] == 'x' || text[i + 1] == 'X'))
    {
      ++i;
      continue;
    }
    if (hexNibble(c) < 0)
    {
      error = "invalid hex character in MIDI string";
      return false;
    }
    digits.push_back(c);
  }
  if (digits.size() % 2 != 0)
  {
    error = "odd number of hex digits in MIDI string";
    return false;
  }
  out.reserve(out.size() + digits.size() / 2);
  for (std::size_t i = 0; i < digits.size(); i += 2)
  {
    const uint8_t byte = static_cast<uint8_t>((hexNibble(digits[i]) << 4) | hexNibble(digits[i + 1]));
    out.push_back(byte);
  }
  return true;
}

bool parseByteArrayJson(const json& arr, std::vector<uint8_t>& out, std::string& error)
{
  if (!arr.is_array())
  {
    error = "MIDI bytes must be an array of integers (0..255)";
    return false;
  }
  out.reserve(out.size() + arr.size());
  for (const auto& item : arr)
  {
    if (!item.is_number_integer() && !item.is_number_unsigned())
    {
      error = "MIDI byte array elements must be integers (0..255)";
      return false;
    }
    const auto val = item.get<int64_t>();
    if (val < 0 || val > 255)
    {
      error = "MIDI byte out of range (0..255)";
      return false;
    }
    out.push_back(static_cast<uint8_t>(val));
  }
  return true;
}

// Parses a JSON value carrying raw MIDI in any of the supported shapes:
//   - hex string: "90 3C 64"
//   - flat byte array: [144, 60, 100, ...]
//   - array of byte arrays: [[144, 60, 100], [144, 64, 100]]
//   - array of timed objects: [{"frame": 0, "bytes": [144, 60, 100]}, ...]
//   - single timed object: {"frame": 0, "bytes": [144, 60, 100]}
bool parseMidiJson(const json& value, std::vector<plugin::RawMidiEvent>& events, std::string& error)
{
  if (value.is_null())
  {
    return true;
  }
  if (value.is_string())
  {
    std::vector<uint8_t> raw;
    if (!parseHexBytes(value.get<std::string>(), raw, error))
    {
      return false;
    }
    auto parsed = plugin::parseRawMidiBytes(raw.data(), raw.size(), 0);
    events.insert(events.end(),
                  std::make_move_iterator(parsed.begin()),
                  std::make_move_iterator(parsed.end()));
    return true;
  }
  if (value.is_object())
  {
    if (!value.contains("bytes"))
    {
      error = "MIDI event object must contain a 'bytes' field";
      return false;
    }
    const int frame = value.contains("frame") && value["frame"].is_number_integer()
      ? value["frame"].get<int>()
      : 0;
    std::vector<uint8_t> raw;
    if (value["bytes"].is_string())
    {
      if (!parseHexBytes(value["bytes"].get<std::string>(), raw, error))
      {
        return false;
      }
    }
    else if (!parseByteArrayJson(value["bytes"], raw, error))
    {
      return false;
    }
    auto parsed = plugin::parseRawMidiBytes(raw.data(), raw.size(), frame);
    events.insert(events.end(),
                  std::make_move_iterator(parsed.begin()),
                  std::make_move_iterator(parsed.end()));
    return true;
  }
  if (!value.is_array())
  {
    error = "MIDI payload must be a byte array, event array, object, or hex string";
    return false;
  }
  if (value.empty())
  {
    return true;
  }

  // Flat byte array: [0x90, 60, 100, ...]
  if (value[0].is_number_integer() || value[0].is_number_unsigned())
  {
    std::vector<uint8_t> raw;
    if (!parseByteArrayJson(value, raw, error))
    {
      return false;
    }
    auto parsed = plugin::parseRawMidiBytes(raw.data(), raw.size(), 0);
    events.insert(events.end(),
                  std::make_move_iterator(parsed.begin()),
                  std::make_move_iterator(parsed.end()));
    return true;
  }

  // Array of messages (byte arrays, hex strings, or {frame, bytes} objects)
  for (const auto& entry : value)
  {
    if (!parseMidiJson(entry, events, error))
    {
      return false;
    }
  }
  return true;
}

bool isHttpRequestEnvelope(const json& j)
{
  return j.is_object()
      && j.contains("meta")
      && j["meta"].is_object()
      && j["meta"].contains("method")
      && j["meta"]["method"].is_string();
}

bool pathEndsWith(const std::string& path, const std::string& suffix)
{
  return path.size() >= suffix.size()
      && path.compare(path.size() - suffix.size(), suffix.size(), suffix) == 0;
}

// Whether something done in the plugin's window may change its sound. A drag
// counts when it ends.
bool mayEdit(const plugin::UiInputEvent& event)
{
  return event.type != "mouseMove" && event.type != "mouseDown" && event.type != "keyUp";
}

bool parseBoolParam(const json& value, bool& out)
{
  if (value.is_boolean())
  {
    out = value.get<bool>();
    return true;
  }
  if (value.is_string())
  {
    const auto s = value.get<std::string>();
    if (s == "true" || s == "1" || s == "yes")
    {
      out = true;
      return true;
    }
    if (s == "false" || s == "0" || s == "no")
    {
      out = false;
      return true;
    }
  }
  return false;
}

bool parseDoubleParam(const json& value, double& out)
{
  if (value.is_number())
  {
    out = value.get<double>();
    return std::isfinite(out);
  }
  if (value.is_string())
  {
    try
    {
      const double v = std::stod(value.get<std::string>());
      if (std::isfinite(v))
      {
        out = v;
        return true;
      }
    }
    catch (...) {}
  }
  return false;
}

bool parseIntParam(const json& value, int& out)
{
  if (value.is_number_integer())
  {
    out = value.get<int>();
    return true;
  }
  if (value.is_string())
  {
    try
    {
      out = std::stoi(value.get<std::string>());
      return true;
    }
    catch (...) {}
  }
  return false;
}

json transportToJson(const plugin::Transport& t)
{
  return json{
    {"bpm", t.bpm},
    {"beat", t.beat},
    {"playing", t.playing},
    {"numerator", t.numerator},
    {"denominator", t.denominator},
  };
}

void applyTransportJson(const json& t, plugin::Transport& transport)
{
  if (!t.is_object())
  {
    return;
  }
  if (t.contains("bpm") && t["bpm"].is_number())
  {
    const double bpm = t["bpm"].get<double>();
    if (std::isfinite(bpm) && bpm > 0.0)
    {
      transport.bpm = bpm;
    }
  }
  if (t.contains("beat") && t["beat"].is_number())
  {
    const double beat = t["beat"].get<double>();
    if (std::isfinite(beat))
    {
      transport.beat = beat;
    }
  }
  if (t.contains("playing") && t["playing"].is_boolean())
  {
    transport.playing = t["playing"].get<bool>();
  }
  if (t.contains("numerator") && t["numerator"].is_number_integer())
  {
    const int num = t["numerator"].get<int>();
    if (num > 0)
    {
      transport.numerator = num;
    }
  }
  if (t.contains("denominator") && t["denominator"].is_number_integer())
  {
    const int den = t["denominator"].get<int>();
    if (den > 0)
    {
      transport.denominator = den;
    }
  }
}

// What a caller said about its transport somewhere inside the block.
struct TransportChange
{
  int frame = 0;
  json transport;
};

// Reads `[{ "frame": 256, "bpm": 90, "beat": 4 }, ...]`, sorted by frame.
bool parseTransportChanges(const json& value, std::vector<TransportChange>& changes, std::string& error)
{
  if (!value.is_array())
  {
    error = "transportChanges must be an array";
    return false;
  }
  for (const auto& entry : value)
  {
    if (!entry.is_object() || !entry.contains("frame") || !entry["frame"].is_number_integer())
    {
      error = "a transport change must be an object with an integer 'frame'";
      return false;
    }
    changes.push_back({entry["frame"].get<int>(), entry});
  }
  std::stable_sort(changes.begin(), changes.end(), [](const TransportChange& a, const TransportChange& b) {
    return a.frame < b.frame;
  });
  return true;
}

} // namespace

Instrument::Instrument(const std::string& instanceId)
  : Service(instanceId, serviceId())
  , m_soundRevision(std::chrono::duration_cast<std::chrono::milliseconds>(
      std::chrono::system_clock::now().time_since_epoch()).count())
{
}

Instrument::~Instrument()
{
  plugin::AudioPluginPtr plugin;
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    plugin = std::move(m_plugin);
  }
  if (plugin)
  {
    plugin->closeEditor();
  }
}

void Instrument::ensureScannedLocked() const
{
  if (!m_scanned)
  {
    m_availablePlugins = plugin::scanPlugins(/*instrumentsOnly=*/true);
    m_scanned = true;
  }
}

// Keeps what the loaded plugin sounds like now, for reloadPluginLocked() to give
// to the next instance.
void Instrument::captureSoundLocked()
{
  if (!m_plugin)
  {
    return;
  }
  auto captured = m_plugin->state();
  if (!captured.empty())
  {
    m_presetBytes = std::move(captured);
  }
}

void Instrument::soundMayHaveChangedLocked()
{
  ++m_soundRevision;
  m_soundSettlesAt = std::chrono::steady_clock::now() + kSoundSettles;
}

int64_t Instrument::soundRevisionLocked()
{
  if (m_soundSettlesAt && std::chrono::steady_clock::now() >= *m_soundSettlesAt)
  {
    ++m_soundRevision;
    m_soundSettlesAt.reset();
  }
  return m_soundRevision;
}

json Instrument::toJson(const Format& format)
{
  return json{
    {"sampleRate", format.sampleRate},
    {"channels", format.channels},
    {"offline", format.offline},
    {"transport", transportToJson(format.transport)},
  };
}

std::optional<json> Instrument::liveNewsLocked()
{
  m_played = true;
  json live = toJson(m_live);
  // Time passing is not news.
  json news = live;
  news["transport"].erase("beat");
  const auto now = std::chrono::steady_clock::now();
  if (news == m_toldLive || now - m_toldLiveAt < kLiveNewsInterval)
  {
    return std::nullopt;
  }
  m_toldLive = std::move(news);
  m_toldLiveAt = now;
  return json{{"live", std::move(live)}};
}

// Switches the loaded plugin, and loads it again with its sound only where it
// cannot be switched.
bool Instrument::setOfflineLocked(bool offline)
{
  if (offline == m_live.offline)
  {
    return true;
  }
  m_live.offline = offline;
  if (!m_plugin || m_plugin->setOffline(offline))
  {
    return true;
  }
  captureSoundLocked();
  return reloadPluginLocked();
}

// Silence, and nothing queued.
bool Instrument::resetLocked()
{
  m_pendingMidi.clear();
  if (!m_plugin || m_plugin->reset())
  {
    return true;
  }
  captureSoundLocked();
  return reloadPluginLocked();
}

bool Instrument::reloadPluginLocked()
{
  if (m_plugin)
  {
    m_plugin->closeEditor();
  }
  m_plugin.reset();
  m_latencyCritical.reset();
  m_error.clear();

  // Drop MIDI queued for a prior plugin instance.
  m_pendingMidi.clear();

  if (m_pluginId.empty())
  {
    return true;
  }

  if (!plugin::pluginsSupported())
  {
    m_error = "audio plugin hosting is not enabled in this build";
    return false;
  }

  const auto format = plugin::parseFormat(m_pluginFormat);
  if (!format)
  {
    m_error = "unsupported plugin format: " + m_pluginFormat;
    return false;
  }

  ensureScannedLocked();

  const plugin::PluginRef target{*format, m_pluginId};
  auto it = std::find_if(m_availablePlugins.begin(),
                         m_availablePlugins.end(),
                         [&](const plugin::PluginInfo& p) { return p.ref == target; });

  plugin::PluginInfo info;
  if (it != m_availablePlugins.end())
  {
    info = *it;
  }
  else
  {
    // Allow loading by explicit AU code even if the scan cache predated install.
    info.ref = target;
    info.name = m_pluginId;
    info.instrument = true;
  }

  try
  {
    m_plugin = plugin::loadPlugin(info, m_live.sampleRate, m_blockSize, m_live.offline);
    if (!m_presetBytes.empty())
    {
      if (!m_plugin->setState(m_presetBytes))
      {
        m_error = "plugin loaded, but refused presetState";
      }
    }
    m_latencyCritical.emplace("Hosting an instrument plugin");
    return true;
  }
  catch (const std::exception& e)
  {
    m_plugin.reset();
    m_error = e.what();
    return false;
  }
}

json Instrument::configure(Data data)
{
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    auto cfg = getJSONFromData(data);
    if (cfg && cfg->is_object())
    {
      bool needReload = false;
      const auto wasPlugin = std::pair(m_pluginFormat, m_pluginId);

      if (cfg->contains("rescan") && (*cfg)["rescan"].is_boolean() && (*cfg)["rescan"].get<bool>())
      {
        m_availablePlugins = plugin::scanPlugins(/*instrumentsOnly=*/true);
        m_scanned = true;
      }

      if (cfg->contains("pluginFormat") && (*cfg)["pluginFormat"].is_string())
      {
        const auto fmt = (*cfg)["pluginFormat"].get<std::string>();
        if (fmt != m_pluginFormat)
        {
          m_pluginFormat = fmt;
          needReload = true;
        }
      }

      if (cfg->contains("pluginId") && (*cfg)["pluginId"].is_string())
      {
        const auto id = (*cfg)["pluginId"].get<std::string>();
        if (id != m_pluginId)
        {
          m_pluginId = id;
          m_presetBytes.clear();
          m_presetStateBase64.clear();
          needReload = true;
        }
      }

      // Convenience object form: {"plugin": {"format": "au", "id": "..."}}
      if (cfg->contains("plugin") && (*cfg)["plugin"].is_object())
      {
        const auto& p = (*cfg)["plugin"];
        if (p.contains("format") && p["format"].is_string())
        {
          const auto fmt = p["format"].get<std::string>();
          if (fmt != m_pluginFormat)
          {
            m_pluginFormat = fmt;
            needReload = true;
          }
        }
        if (p.contains("id") && p["id"].is_string())
        {
          const auto id = p["id"].get<std::string>();
          if (id != m_pluginId)
          {
            m_pluginId = id;
            m_presetBytes.clear();
            m_presetStateBase64.clear();
            needReload = true;
          }
        }
      }

      if (cfg->contains("sampleRate") && (*cfg)["sampleRate"].is_number())
      {
        const double sr = (*cfg)["sampleRate"].get<double>();
        if (std::isfinite(sr) && sr >= kMinSampleRate && sr <= kMaxSampleRate)
        {
          m_configured.sampleRate = sr;
          needReload = needReload || sr != m_live.sampleRate;
          m_live.sampleRate = sr;
        }
      }

      if (cfg->contains("channels") && (*cfg)["channels"].is_number_integer())
      {
        const int ch = (*cfg)["channels"].get<int>();
        if (ch == 1 || ch == 2)
        {
          m_configured.channels = ch;
          m_live.channels = ch;
        }
      }

      if (cfg->contains("blockSize") && (*cfg)["blockSize"].is_number_integer())
      {
        const int maxForRing = static_cast<int>(FloatRingBuffer::getInternalBufferSize()) / m_live.channels;
        const int bs = std::clamp((*cfg)["blockSize"].get<int>(), kMinBlockSize, maxForRing);
        if (bs != m_blockSize)
        {
          m_blockSize = bs;
          if (m_plugin && m_blockSize > m_plugin->maxFrames())
          {
            needReload = true;
          }
        }
      }

      if (cfg->contains("offline") && (*cfg)["offline"].is_boolean())
      {
        const bool offline = (*cfg)["offline"].get<bool>();
        m_configured.offline = offline;
        if (needReload)
        {
          m_live.offline = offline;
        }
        else
        {
          setOfflineLocked(offline);
        }
      }

      if (cfg->contains("transport") && (*cfg)["transport"].is_object())
      {
        applyTransportJson((*cfg)["transport"], m_configured.transport);
        applyTransportJson((*cfg)["transport"], m_live.transport);
      }

      bool presetUpdated = false;
      if (cfg->contains("presetState") && (*cfg)["presetState"].is_string())
      {
        const auto b64 = (*cfg)["presetState"].get<std::string>();
        if (b64.empty())
        {
          m_presetBytes.clear();
          m_presetStateBase64.clear();
        }
        else if (auto decoded = decodePresetBase64(b64))
        {
          m_presetBytes = std::move(*decoded);
          m_presetStateBase64 = b64;
          presetUpdated = true;
        }
        else
        {
          m_error = "presetState is not valid base64";
        }
      }

      const bool otherPlugin = wasPlugin != std::pair(m_pluginFormat, m_pluginId);
      const bool givesSound = cfg->contains("presetState") && (*cfg)["presetState"].is_string();
      if (otherPlugin || givesSound)
      {
        soundMayHaveChangedLocked();
      }

      if (needReload || (!m_pluginId.empty() && !m_plugin))
      {
        if (!otherPlugin && !givesSound)
        {
          captureSoundLocked();
        }
        reloadPluginLocked();
      }
      else if (presetUpdated && m_plugin && !m_presetBytes.empty())
      {
        if (!m_plugin->setState(m_presetBytes))
        {
          m_error = "plugin refused presetState";
        }
        else
        {
          m_error.clear();
        }
      }

      if (cfg->contains("reset") && (*cfg)["reset"].is_boolean() && (*cfg)["reset"].get<bool>())
      {
        resetLocked();
      }

      if (cfg->contains("capturePreset") && (*cfg)["capturePreset"].is_boolean()
          && (*cfg)["capturePreset"].get<bool>())
      {
        if (m_plugin)
        {
          m_presetBytes = m_plugin->state();
          m_presetStateBase64 = encodePresetBase64(m_presetBytes);
        }
      }
    }
  }

  return Service::configure(data);
}

json Instrument::getState() const
{
  std::lock_guard<std::mutex> lock(m_mutex);
  ensureScannedLocked();

  json plugins = json::array();
  for (const auto& p : m_availablePlugins)
  {
    plugins.push_back(plugin::toJson(p));
  }

  json state{
    {"pluginsSupported", plugin::pluginsSupported()},
    {"availablePlugins", plugins},
    {"pluginFormat", m_pluginFormat},
    {"pluginId", m_pluginId},
    {"pluginName", m_plugin ? m_plugin->info().name : std::string()},
    {"pluginVendor", m_plugin ? m_plugin->info().vendor : std::string()},
    {"loaded", m_plugin != nullptr},
    {"hasEditor", m_plugin ? m_plugin->hasEditor() : false},
    {"blockSize", m_blockSize},
    {"latency", m_plugin ? m_plugin->latency() : 0},
    {"pendingMidi", m_pendingMidi.size()},
    {"error", m_error},
  };
  state.update(toJson(m_configured));
  if (m_played)
  {
    state["live"] = toJson(m_live);
    state[LIVE_FIELD] = json::array({"live"});
  }
  if (!m_presetStateBase64.empty())
  {
    state["presetState"] = m_presetStateBase64;
  }
  return Service::mergeStateWith(state);
}

Data Instrument::failLocked(const std::string& message)
{
  m_error = message;
  sendNotification(json{{"error", m_error}});
  return Data(json{{"error", m_error}});
}

std::optional<Data> Instrument::handleUiRequest(const json& envelope)
{
  if (!isHttpRequestEnvelope(envelope))
  {
    return std::nullopt;
  }
  const auto& meta = envelope["meta"];
  if (!meta.contains("path") || !meta["path"].is_string())
  {
    return std::nullopt;
  }
  const std::string path = meta["path"].get<std::string>();
  const bool isUiInfo   = pathEndsWith(path, "/ui") || pathEndsWith(path, "/ui/info");
  const bool isUiFrame  = pathEndsWith(path, "/ui/frame");
  const bool isUiInput  = pathEndsWith(path, "/ui/input");
  const bool isUiParams = pathEndsWith(path, "/ui/parameters");
  const bool isUiParam  = pathEndsWith(path, "/ui/parameter");
  const bool isUiClose  = pathEndsWith(path, "/ui/close");
  const bool isUiSound  = pathEndsWith(path, "/ui/sound");

  if (!isUiSound && !isUiInfo && !isUiFrame && !isUiInput && !isUiParams && !isUiParam && !isUiClose)
  {
    return std::nullopt;
  }

  // Acquire the plugin shared_ptr under lock, then release m_mutex so UI
  // capture / AppKit dispatch never blocks concurrent audio block rendering.
  plugin::AudioPluginPtr plugin;
  std::string err;
  json sound;
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    if (!m_plugin && !m_pluginId.empty())
    {
      reloadPluginLocked();
    }
    plugin = m_plugin;
    err = m_error;
    // Taken before the sound is read: an edit made meanwhile makes it newer.
    sound = {
      {"pluginFormat", m_pluginFormat},
      {"pluginId", m_pluginId},
      {"sound", soundRevisionLocked()},
    };
  }
  const auto edited = [this] {
    std::lock_guard<std::mutex> lock(m_mutex);
    soundMayHaveChangedLocked();
  };
  if (!plugin)
  {
    return Data(json{
      {"meta", {{"status", 503}, {"contentType", "application/json"}}},
      {"body", {{"error", err.empty() ? "instrument: no plugin loaded" : err}}},
    });
  }

  const json query = (meta.contains("query") && meta["query"].is_object()) ? meta["query"] : json::object();
  const json body  = envelope.contains("body") ? envelope["body"] : json(nullptr);

  if (isUiSound)
  {
    // Where a DAW reads it as well, and between two edits made in its window.
    auto state = std::make_shared<std::vector<uint8_t>>();
    if (!main_thread::run([plugin, state] { *state = plugin->state(); }) || state->empty())
    {
      return Data(json{
        {"meta", {{"status", 503}, {"contentType", "application/json"}}},
        {"body", {{"error", "the plugin's sound could not be read"}}},
      });
    }
    sound["state"] = encodePresetBase64(*state);
    return Data(json{
      {"meta", {{"status", 200}, {"contentType", "application/json"}, {"headers", {{"cache-control", "no-store"}}}}},
      {"body", std::move(sound)},
    });
  }

  if (isUiClose)
  {
    plugin->closeEditor();
    return Data(json{{"ok", true}, {"open", false}});
  }

  if (isUiParams)
  {
    json params = json::array();
    for (const auto& p : plugin->parameters())
    {
      params.push_back(plugin::toJson(p));
    }
    return Data(json{{"parameters", params}});
  }

  if (isUiParam)
  {
    uint64_t address = 0;
    bool hasAddress = false;
    double value = 0.0;
    bool hasValue = false;

    const auto readAddress = [](const json& v, uint64_t& out) -> bool {
      if (v.is_number_unsigned())
      {
        out = v.get<uint64_t>();
        return true;
      }
      if (v.is_number_integer() && v.get<int64_t>() >= 0)
      {
        out = static_cast<uint64_t>(v.get<int64_t>());
        return true;
      }
      if (v.is_string())
      {
        try
        {
          out = std::stoull(v.get<std::string>());
          return true;
        }
        catch (...) {}
      }
      return false;
    };

    if (body.is_object())
    {
      if (body.contains("address")) hasAddress = readAddress(body["address"], address);
      if (body.contains("value"))   hasValue   = parseDoubleParam(body["value"], value);
    }
    if (!hasAddress && query.contains("address")) hasAddress = readAddress(query["address"], address);
    if (!hasValue && query.contains("value"))     hasValue   = parseDoubleParam(query["value"], value);

    if (!hasAddress || !hasValue)
    {
      return Data(json{
        {"meta", {{"status", 400}, {"contentType", "application/json"}}},
        {"body", {{"error", "parameter update requires numeric 'address' and 'value'"}}},
      });
    }
    const bool ok = plugin->setParameter(address, static_cast<float>(value));
    if (ok)
    {
      edited();
    }
    return Data(json{
      {"ok", ok},
      {"address", std::to_string(address)},
      {"value", value},
    });
  }

  if (!plugin->hasEditor())
  {
    return Data(json{
      {"meta", {{"status", 404}, {"contentType", "application/json"}}},
      {"body", {{"error", "plugin has no editor UI"}}},
    });
  }

  auto editor = plugin->openEditor();
  if (!editor || !editor->isOpen())
  {
    return Data(json{
      {"meta", {{"status", 500}, {"contentType", "application/json"}}},
      {"body", {{"error", "failed to open plugin editor UI"}}},
    });
  }

  if (isUiInfo)
  {
    const auto [w, h] = editor->size();
    json params = json::array();
    for (const auto& p : plugin->parameters())
    {
      params.push_back(plugin::toJson(p));
    }
    return Data(json{
      {"hasEditor", true},
      {"open", editor->isOpen()},
      {"width", w},
      {"height", h},
      {"pluginId", plugin->info().ref.id},
      {"pluginName", plugin->info().name},
      {"pluginVendor", plugin->info().vendor},
      {"parameters", params},
    });
  }

  if (isUiFrame)
  {
    std::string format = "jpeg";
    if (query.contains("format") && query["format"].is_string())
    {
      const auto f = query["format"].get<std::string>();
      if (f == "png" || f == "jpeg" || f == "jpg")
      {
        format = (f == "jpg") ? "jpeg" : f;
      }
    }
    double quality = 0.8;
    if (query.contains("quality"))
    {
      parseDoubleParam(query["quality"], quality);
    }

    auto frame = editor->captureFrame(format, static_cast<float>(quality));
    if (!frame || frame->bytes.empty())
    {
      return Data(json{
        {"meta", {{"status", 500}, {"contentType", "application/json"}}},
        {"body", {{"error", "failed to capture plugin UI frame"}}},
      });
    }

    MixedData answer;
    answer.meta = json{
      {"status", 200},
      {"contentType", frame->contentType},
      {"headers", {
        {"cache-control", "no-store"},
        {"access-control-expose-headers", "X-UI-Width, X-UI-Height"},
        {"x-ui-width", std::to_string(frame->width)},
        {"x-ui-height", std::to_string(frame->height)},
      }},
    };
    answer.binary = std::move(frame->bytes);
    return Data(std::move(answer));
  }

  // POST /ui/input
  std::vector<plugin::UiInputEvent> inputEvents;
  if (body.is_array())
  {
    for (const auto& item : body)
    {
      if (auto ev = plugin::uiInputEventFromJson(item))
      {
        inputEvents.push_back(std::move(*ev));
      }
    }
  }
  else if (auto ev = plugin::uiInputEventFromJson(body))
  {
    inputEvents.push_back(std::move(*ev));
  }

  if (inputEvents.empty())
  {
    return Data(json{
      {"meta", {{"status", 400}, {"contentType", "application/json"}}},
      {"body", {{"error", "invalid UI input event payload"}}},
    });
  }

  int dispatched = 0;
  for (const auto& ev : inputEvents)
  {
    if (editor->sendInput(ev))
    {
      ++dispatched;
    }
  }
  if (dispatched > 0 && std::any_of(inputEvents.begin(), inputEvents.end(), mayEdit))
  {
    edited();
  }
  const auto [w, h] = editor->size();
  return Data(json{
    {"ok", dispatched > 0},
    {"dispatched", dispatched},
    {"width", w},
    {"height", h},
  });
}

Data Instrument::process(Data data)
{
  // Handle /ui/* HTTP requests before acquiring the audio render mutex so UI
  // capture and event injection never stall audio block rendering.
  if (auto j = getJSONFromData(data); j && isHttpRequestEnvelope(*j))
  {
    if (auto uiResponse = handleUiRequest(*j))
    {
      return *uiResponse;
    }
  }

  std::unique_lock<std::mutex> lock(m_mutex);
  // Says what has changed once the next caller may go on.
  const auto unlockAndTell = [&] {
    const auto news = liveNewsLocked();
    lock.unlock();
    if (news)
    {
      sendNotification(*news);
    }
  };

  if (!m_plugin)
  {
    if (!m_pluginId.empty())
    {
      reloadPluginLocked();
    }
    if (!m_plugin)
    {
      return failLocked(m_error.empty() ? "instrument: no plugin loaded" : m_error);
    }
  }

  int frames = m_blockSize;
  std::vector<plugin::RawMidiEvent> events;
  bool resetBeforeRender = false;
  bool shouldRender = true;
  bool describe = false;
  bool takesSound = false;
  json given; // the body of a request to take a sound
  std::string parseError;
  // Callers (e.g. a DAW plugin streaming from this instrument) may dictate the
  // render format per request so the remote instrument matches their clock.
  double requestedSampleRate = 0.0;
  int requestedChannels = 0;
  std::optional<bool> requestedOffline;
  std::vector<TransportChange> transportChanges;

  auto applyQueryParams = [&](const json& query) {
    if (!query.is_object())
    {
      return;
    }
    double dval = 0.0;
    int ival = 0;
    bool bval = false;
    if (query.contains("bpm") && parseDoubleParam(query["bpm"], dval) && dval > 0.0)
    {
      m_live.transport.bpm = dval;
    }
    if (query.contains("beat") && parseDoubleParam(query["beat"], dval))
    {
      m_live.transport.beat = dval;
    }
    if (query.contains("playing") && parseBoolParam(query["playing"], bval))
    {
      m_live.transport.playing = bval;
    }
    if (query.contains("numerator") && parseIntParam(query["numerator"], ival) && ival > 0)
    {
      m_live.transport.numerator = ival;
    }
    if (query.contains("denominator") && parseIntParam(query["denominator"], ival) && ival > 0)
    {
      m_live.transport.denominator = ival;
    }
    if (query.contains("blockSize") && parseIntParam(query["blockSize"], ival) && ival > 0)
    {
      frames = ival;
    }
    else if (query.contains("frameCount") && parseIntParam(query["frameCount"], ival) && ival > 0)
    {
      frames = ival;
    }
    if (query.contains("sampleRate") && parseDoubleParam(query["sampleRate"], dval))
    {
      requestedSampleRate = dval;
    }
    if (query.contains("channels") && parseIntParam(query["channels"], ival))
    {
      requestedChannels = ival;
    }
    if (query.contains("offline") && parseBoolParam(query["offline"], bval))
    {
      requestedOffline = bval;
    }
    if (query.contains("reset") && parseBoolParam(query["reset"], bval))
    {
      resetBeforeRender = bval;
    }
    if (query.contains("render") && parseBoolParam(query["render"], bval))
    {
      shouldRender = bval;
    }
  };

  auto applyHttpMeta = [&](const json& meta) {
    if (!meta.is_object())
    {
      return;
    }
    if (meta.contains("path") && meta["path"].is_string())
    {
      const auto p = meta["path"].get<std::string>();
      if (pathEndsWith(p, "/midi"))
      {
        shouldRender = false;
      }
      describe = pathEndsWith(p, "/format");
      takesSound = pathEndsWith(p, "/sound");
    }
    if (meta.contains("query"))
    {
      applyQueryParams(meta["query"]);
    }
  };

  std::function<bool(const json&)> parseJsonPayload = [&](const json& j) -> bool {
    if (j.is_object())
    {
      if (takesSound)
      {
        given = j;
      }
      // Automatically unwrap an HTTP request envelope from http-server-subservices
      // ({ meta: { method, path, query, ... }, body?: ... }) so an endpoint can
      // pipe straight into instrument without a glue service.
      if (isHttpRequestEnvelope(j))
      {
        applyHttpMeta(j["meta"]);
        if (j.contains("body") && !j["body"].is_null())
        {
          return parseJsonPayload(j["body"]);
        }
        return true;
      }
      if (j.contains("transport") && j["transport"].is_object())
      {
        applyTransportJson(j["transport"], m_live.transport);
      }
      if (j.contains("transportChanges")
          && !parseTransportChanges(j["transportChanges"], transportChanges, parseError))
      {
        return false;
      }
      if (j.contains("blockSize") && j["blockSize"].is_number_integer())
      {
        const int req = j["blockSize"].get<int>();
        if (req > 0)
        {
          frames = req;
        }
      }
      else if (j.contains("frameCount") && j["frameCount"].is_number_integer())
      {
        const int req = j["frameCount"].get<int>();
        if (req > 0)
        {
          frames = req;
        }
      }
      if (j.contains("sampleRate") && j["sampleRate"].is_number())
      {
        requestedSampleRate = j["sampleRate"].get<double>();
      }
      if (j.contains("channels") && j["channels"].is_number_integer())
      {
        requestedChannels = j["channels"].get<int>();
      }
      if (j.contains("offline") && j["offline"].is_boolean())
      {
        requestedOffline = j["offline"].get<bool>();
      }
      if (j.contains("reset") && j["reset"].is_boolean())
      {
        resetBeforeRender = j["reset"].get<bool>();
      }
      if (j.contains("render") && j["render"].is_boolean())
      {
        shouldRender = j["render"].get<bool>();
      }
      if (j.contains("midi"))
      {
        if (!parseMidiJson(j["midi"], events, parseError))
        {
          return false;
        }
      }
      if (j.contains("bytes"))
      {
        if (!parseMidiJson(j, events, parseError))
        {
          return false;
        }
      }
      return true;
    }
    if (j.is_array() || j.is_string())
    {
      return parseMidiJson(j, events, parseError);
    }
    if (j.is_null())
    {
      return true;
    }
    parseError = "instrument expects raw MIDI bytes, JSON, MixedData, or empty input";
    return false;
  };

  if (auto mixed = getMixedDataFromData(data))
  {
    if (!mixed->meta.is_null())
    {
      if (mixed->meta.is_object() && mixed->meta.contains("method") && mixed->meta["method"].is_string())
      {
        applyHttpMeta(mixed->meta);
      }
      else if (!parseJsonPayload(mixed->meta))
      {
        return failLocked("instrument: " + parseError);
      }
    }
    if (!mixed->binary.empty())
    {
      auto parsed = plugin::parseRawMidiBytes(mixed->binary.data(), mixed->binary.size(), 0);
      events.insert(events.end(),
                    std::make_move_iterator(parsed.begin()),
                    std::make_move_iterator(parsed.end()));
    }
  }
  else if (auto bin = getBinaryFromData(data))
  {
    if (!bin->empty())
    {
      events = plugin::parseRawMidiBytes(bin->data(), bin->size(), 0);
    }
  }
  else if (auto j = getJSONFromData(data))
  {
    if (!parseJsonPayload(*j))
    {
      return failLocked("instrument: " + parseError);
    }
  }
  else if (auto s = getStringFromData(data))
  {
    if (!s->empty())
    {
      std::vector<uint8_t> raw;
      if (!parseHexBytes(*s, raw, parseError))
      {
        return failLocked("instrument: " + parseError);
      }
      events = plugin::parseRawMidiBytes(raw.data(), raw.size(), 0);
    }
  }
  else if (!isUndefined(data) && !isNull(data))
  {
    return failLocked("instrument expects raw MIDI bytes, JSON, MixedData, or empty input");
  }

  if (requestedChannels == 1 || requestedChannels == 2)
  {
    m_live.channels = requestedChannels;
  }

  // POST /sound: only a plugin of the same kind can do anything with it.
  std::vector<uint8_t> sound;
  std::string soundProblem;
  if (takesSound)
  {
    const auto text = [&given](const char* name) {
      return given.contains(name) && given[name].is_string() ? given[name].get<std::string>() : std::string();
    };
    const auto decoded = decodePresetBase64(text("state"));
    if (text("pluginFormat") != m_pluginFormat || text("pluginId") != m_pluginId)
    {
      soundProblem = "the sound is of another plugin";
    }
    else if (!decoded || decoded->empty())
    {
      soundProblem = "state is not valid base64";
    }
    else
    {
      sound = *decoded;
    }
  }
  bool loadedWithSound = false;

  if (std::isfinite(requestedSampleRate)
      && requestedSampleRate >= kMinSampleRate
      && requestedSampleRate <= kMaxSampleRate
      && requestedSampleRate != m_live.sampleRate)
  {
    // Keep the current sound across the sample-rate switch. One reload covers a
    // change of mode that comes with it.
    captureSoundLocked();
    if (!sound.empty())
    {
      m_presetBytes = sound;
      loadedWithSound = true;
    }
    m_live.offline = requestedOffline.value_or(m_live.offline);
    m_live.sampleRate = requestedSampleRate;
    if (!reloadPluginLocked() || !m_plugin)
    {
      return failLocked(m_error.empty() ? "instrument: reload at new sample rate failed" : m_error);
    }
    if (loadedWithSound)
    {
      soundProblem = m_error;
    }
  }

  if (requestedOffline && (!setOfflineLocked(*requestedOffline) || !m_plugin))
  {
    return failLocked(m_error.empty() ? "instrument: switching offline rendering failed" : m_error);
  }

  if (resetBeforeRender && (!resetLocked() || !m_plugin))
  {
    return failLocked(m_error.empty() ? "instrument: reset failed" : m_error);
  }

  if (takesSound)
  {
    if (!sound.empty() && !loadedWithSound)
    {
      if (m_plugin->setState(sound))
      {
        m_presetBytes = std::move(sound);
      }
      else
      {
        soundProblem = "the plugin refused the sound";
      }
    }
    const bool applied = soundProblem.empty();
    if (applied)
    {
      // The caller has it, so there is nothing to wait for.
      ++m_soundRevision;
      m_soundSettlesAt.reset();
    }
    json answer{
      {"pluginFormat", m_pluginFormat},
      {"pluginId", m_pluginId},
      {"applied", applied},
      {"sound", soundRevisionLocked()},
    };
    if (!applied)
    {
      answer["error"] = soundProblem;
    }
    m_error.clear();
    unlockAndTell();
    return Data(answer);
  }

  // POST /format: the caller has said what it plays with, and learns what it
  // plays. Only a plugin set up for that format knows its latency.
  if (describe)
  {
    m_error.clear();
    const json answer{
      {"pluginFormat", m_pluginFormat},
      {"pluginId", m_pluginId},
      {"pluginName", m_plugin->info().name},
      {"pluginVendor", m_plugin->info().vendor},
      {"latency", m_plugin->latency()},
      {"sound", soundRevisionLocked()},
    };
    unlockAndTell();
    return Data(answer);
  }

  // Enqueue-only path (e.g. POST /midi or { midi: [...], render: false }):
  // buffer incoming raw MIDI for the next rendered audio block without
  // advancing audio time or emitting an extra block.
  if (!shouldRender)
  {
    const std::size_t queued = events.size();
    m_pendingMidi.insert(m_pendingMidi.end(),
                         std::make_move_iterator(events.begin()),
                         std::make_move_iterator(events.end()));
    m_error.clear();
    return Data(json{
      {"queued", queued},
      {"pending", m_pendingMidi.size()},
    });
  }

  // Prepend any queued MIDI events so they play at the start of this block.
  if (!m_pendingMidi.empty())
  {
    m_pendingMidi.insert(m_pendingMidi.end(),
                         std::make_move_iterator(events.begin()),
                         std::make_move_iterator(events.end()));
    events = std::move(m_pendingMidi);
    m_pendingMidi.clear();
  }

  const int maxForRing = static_cast<int>(FloatRingBuffer::getInternalBufferSize()) / m_live.channels;
  frames = std::clamp(frames, kMinBlockSize, maxForRing);

  for (auto& e : events)
  {
    e.frame = std::clamp(e.frame, 0, frames - 1);
  }
  std::stable_sort(events.begin(), events.end(), [](const plugin::RawMidiEvent& a, const plugin::RawMidiEvent& b) {
    return a.frame < b.frame;
  });

  const auto n = static_cast<std::size_t>(frames);
  m_left.assign(n, 0.0f);
  m_right.assign(n, 0.0f);

  // Renders up to each change of the transport and goes on from there. The
  // musical beat advances while playing, so calls without an explicit `beat`
  // stay continuous; a subsequent transport update snaps cleanly.
  auto change = transportChanges.cbegin();
  auto event = events.begin();
  for (int done = 0; done < frames;)
  {
    for (; change != transportChanges.cend() && change->frame <= done; ++change)
    {
      applyTransportJson(change->transport, m_live.transport);
    }
    const int end = change != transportChanges.cend() ? std::min(change->frame, frames) : frames;

    std::vector<plugin::RawMidiEvent> part;
    for (; event != events.end() && event->frame < end; ++event)
    {
      part.push_back({event->frame - done, std::move(event->bytes)});
    }
    m_plugin->process(m_left.data() + done, m_right.data() + done, end - done, part, m_live.transport);

    if (m_live.transport.playing && m_live.sampleRate > 0.0)
    {
      m_live.transport.beat += static_cast<double>(end - done) * (m_live.transport.bpm / 60.0 / m_live.sampleRate);
    }
    done = end;
  }

  const std::size_t totalSamples = n * static_cast<std::size_t>(m_live.channels);
  m_interleaved.resize(totalSamples);
  if (m_live.channels == 1)
  {
    for (std::size_t i = 0; i < n; ++i)
    {
      m_interleaved[i] = 0.5f * (m_left[i] + m_right[i]);
    }
  }
  else
  {
    for (std::size_t i = 0; i < n; ++i)
    {
      m_interleaved[i * 2]     = m_left[i];
      m_interleaved[i * 2 + 1] = m_right[i];
    }
  }

  // A buffer of its own for every block: the caller reads it after m_mutex is
  // released, when another caller may already be rendering the next one.
  auto output = std::make_shared<FloatRingBuffer>(getId());
  output->appendBinary(reinterpret_cast<const char*>(m_interleaved.data()),
                       static_cast<unsigned int>(totalSamples * sizeof(float)));
  m_error.clear();
  unlockAndTell();
  return Data(output);
}

} // namespace hkp
