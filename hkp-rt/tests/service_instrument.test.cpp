#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <sstream>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "click_instrument.h"
#include "deadlock_watchdog.h"
#include "main_thread.h"

#include <boost/asio/connect.hpp>
#include <boost/asio/io_context.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <boost/asio/read.hpp>
#include <boost/asio/write.hpp>

#include <types/data.h>

#include "nested_fixture.h"
#include "plugin/audio_plugin.h"
#include "services/audio_encode.h"
#include "services/http_server/http_server_subservices.h"
#include "services/instrument.h"

using namespace hkp;

namespace {

float peakAbs(const std::vector<float>& samples)
{
  float peak = 0.0f;
  for (float s : samples)
  {
    peak = std::max(peak, std::fabs(s));
  }
  return peak;
}

std::vector<float> drainBuffer(const Data& out)
{
  auto rb = getRingBufferFromData(out);
  REQUIRE(rb != nullptr);
  std::vector<float> samples;
  rb->consumeAvailable(samples, true);
  return samples;
}

} // namespace

// ──────────────────────────────────────────────────────────────────────────────
// Raw MIDI stream parsing
// ──────────────────────────────────────────────────────────────────────────────

TEST_CASE("parseRawMidiBytes splits concatenated, running-status, realtime, and SysEx messages",
          "[instrument][midi]")
{
  const std::vector<uint8_t> stream = {
    0x90, 0x3C, 0x64,             // Note On C4 vel 100
    0x40, 0x50,                   // Running status: Note On E4 vel 80
    0xF8,                         // System Real-Time clock (preserves running status)
    0x43, 0x00,                   // Running status: Note On G4 vel 0 (note off)
    0xC0, 0x05,                   // 2-byte Program Change
    0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7, // SysEx
    0x80, 0x3C, 0x00,             // Note Off C4
  };

  const auto events = plugin::parseRawMidiBytes(stream.data(), stream.size(), 42);
  REQUIRE(events.size() == 7);
  for (const auto& e : events)
  {
    REQUIRE(e.frame == 42);
  }
  REQUIRE(events[0].bytes == std::vector<uint8_t>{0x90, 0x3C, 0x64});
  REQUIRE(events[1].bytes == std::vector<uint8_t>{0x90, 0x40, 0x50});
  REQUIRE(events[2].bytes == std::vector<uint8_t>{0xF8});
  REQUIRE(events[3].bytes == std::vector<uint8_t>{0x90, 0x43, 0x00});
  REQUIRE(events[4].bytes == std::vector<uint8_t>{0xC0, 0x05});
  REQUIRE(events[5].bytes == std::vector<uint8_t>{0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7});
  REQUIRE(events[6].bytes == std::vector<uint8_t>{0x80, 0x3C, 0x00});
}

// ──────────────────────────────────────────────────────────────────────────────
// Service error handling without a plugin loaded
// ──────────────────────────────────────────────────────────────────────────────

TEST_CASE("instrument reports an error when processing before a plugin is loaded", "[instrument]")
{
  Instrument inst("inst");
  const auto state = inst.getState();
  REQUIRE(state["loaded"] == false);
  REQUIRE(state["blockSize"] == 512);
  REQUIRE(state["channels"] == 1);

  auto out = inst.process(Data(Undefined()));
  auto j = getJSONFromData(out);
  REQUIRE(j);
  REQUIRE(j->contains("error"));
}

#if HKP_AU_PLUGINS_ENABLED

namespace {

constexpr const char* kAppleDlsId = "aumu dls  appl";

bool hasAppleDls()
{
  const auto plugins = plugin::scanPlugins(/*instrumentsOnly=*/true);
  return std::any_of(plugins.begin(), plugins.end(), [](const plugin::PluginInfo& p) {
    return p.ref.format == plugin::Format::au && p.ref.id == kAppleDlsId;
  });
}

} // namespace

// ──────────────────────────────────────────────────────────────────────────────
// macOS Audio Unit hosting (Apple DLSMusicDevice)
// ──────────────────────────────────────────────────────────────────────────────

TEST_CASE("scanning local Audio Units discovers Apple DLSMusicDevice", "[instrument][au]")
{
  REQUIRE(plugin::pluginsSupported());
  const auto plugins = plugin::scanPlugins(/*instrumentsOnly=*/true);
  REQUIRE_FALSE(plugins.empty());
  REQUIRE(hasAppleDls());
}

TEST_CASE("instrument renders raw MIDI notes, transport-only ticks, channels, and block sizes",
          "[instrument][au]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }

  Instrument inst("dls");
  inst.configure(Data(json{
    {"pluginFormat", "au"},
    {"pluginId", kAppleDlsId},
    {"sampleRate", 44100},
    {"blockSize", 512},
    {"channels", 1},
  }));

  const auto state = inst.getState();
  REQUIRE(state["loaded"] == true);
  REQUIRE(state["error"].get<std::string>().empty());
  REQUIRE(state["pluginId"] == kAppleDlsId);
  REQUIRE_FALSE(state["pluginName"].get<std::string>().empty());

  // 1. Raw MIDI via BinaryData: Note On C4 velocity 100
  const BinaryData noteOnBytes{0x90, 0x3C, 0x64};
  auto out1 = inst.process(Data(noteOnBytes));
  auto samples1 = drainBuffer(out1);
  REQUIRE(samples1.size() == 512);

  // Render a few more blocks with NO MIDI input (transport-only updates + empty ticks)
  // to verify both self-sustaining sound/tails and beat advancement.
  float maxPeak = peakAbs(samples1);
  auto out2 = inst.process(Data(json{
    {"transport", {{"bpm", 120.0}, {"beat", 0.0}, {"playing", true}, {"numerator", 4}, {"denominator", 4}}},
  }));
  auto samples2 = drainBuffer(out2);
  REQUIRE(samples2.size() == 512);
  maxPeak = std::max(maxPeak, peakAbs(samples2));

  // Subsequent empty tick advances transport.beat automatically.
  const double beatAfterBlock2 = inst.getState()["live"]["transport"]["beat"].get<double>();
  REQUIRE(beatAfterBlock2 > 0.0);

  for (int i = 0; i < 6; ++i)
  {
    auto tickOut = inst.process(Data(Undefined()));
    auto tickSamples = drainBuffer(tickOut);
    REQUIRE(tickSamples.size() == 512);
    maxPeak = std::max(maxPeak, peakAbs(tickSamples));
  }
  REQUIRE(maxPeak > 0.001f);

  const double beatAfterTicks = inst.getState()["live"]["transport"]["beat"].get<double>();
  REQUIRE(beatAfterTicks > beatAfterBlock2);

  // 2. Switch to stereo (2 interleaved channels) and custom blockSize
  inst.configure(Data(json{{"channels", 2}, {"blockSize", 256}}));
  auto stereoOut = inst.process(Data(json{
    {"midi", json::array({json{{"frame", 0}, {"bytes", json::array({0x90, 0x40, 0x64})}}})},
  }));
  auto stereoSamples = drainBuffer(stereoOut);
  REQUIRE(stereoSamples.size() == 256 * 2);

  // 3. Per-call frameCount larger than blockSize (tests chunking across maxFrames)
  auto bigOut = inst.process(Data(json{{"frameCount", 1024}}));
  auto bigSamples = drainBuffer(bigOut);
  REQUIRE(bigSamples.size() == 1024 * 2);

  // 4. MixedData carrying transport metadata + raw MIDI binary bytes
  MixedData mixed;
  mixed.meta = json{{"transport", {{"bpm", 140.0}, {"beat", 4.0}, {"playing", true}}}};
  mixed.binary = {0x80, 0x3C, 0x00, 0x80, 0x40, 0x00}; // Note Off both notes
  auto mixedOut = inst.process(Data(mixed));
  auto mixedSamples = drainBuffer(mixedOut);
  REQUIRE(mixedSamples.size() == 256 * 2);
  REQUIRE(inst.getState()["live"]["transport"]["bpm"] == 140.0);
  REQUIRE(inst.getState()["live"]["transport"]["beat"].get<double>() > 4.0);

  // 5. Hex string MIDI input
  auto hexOut = inst.process(Data(std::string("90 43 5A")));
  auto hexSamples = drainBuffer(hexOut);
  REQUIRE(hexSamples.size() == 256 * 2);

  // 6. Preset state capture and restore
  inst.configure(Data(json{{"capturePreset", true}}));
  const auto capturedState = inst.getState();
  REQUIRE(capturedState.contains("presetState"));
  const std::string presetB64 = capturedState["presetState"].get<std::string>();
  REQUIRE_FALSE(presetB64.empty());

  inst.configure(Data(json{{"presetState", presetB64}}));
  REQUIRE(inst.getState()["error"].get<std::string>().empty());

  // 7. Reset silences held notes
  inst.configure(Data(json{{"reset", true}}));
  auto silentOut = inst.process(Data(Undefined()));
  auto silentSamples = drainBuffer(silentOut);
  REQUIRE(silentSamples.size() == 256 * 2);
}

TEST_CASE("instrument keeps its host from being throttled only while a plugin is loaded",
          "[instrument][au]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }

  const int before = LatencyCritical::heldCount();
  {
    Instrument inst("inst");
    REQUIRE(LatencyCritical::heldCount() == before);

    inst.configure(json{{"pluginFormat", "au"}, {"pluginId", kAppleDlsId}});
    REQUIRE(inst.getState()["loaded"] == true);
    REQUIRE(LatencyCritical::heldCount() == before + 1);

    // Loading it again, at another sample rate, does not pile up.
    inst.configure(json{{"sampleRate", 48000}});
    REQUIRE(inst.getState()["loaded"] == true);
    REQUIRE(LatencyCritical::heldCount() == before + 1);

    inst.configure(json{{"pluginId", ""}});
    REQUIRE(inst.getState()["loaded"] == false);
    REQUIRE(LatencyCritical::heldCount() == before);

    // One that does not load holds nothing.
    inst.configure(json{{"pluginId", "aumu none none"}});
    REQUIRE(inst.getState()["loaded"] == false);
    REQUIRE(LatencyCritical::heldCount() == before);

    inst.configure(json{{"pluginId", kAppleDlsId}});
    REQUIRE(LatencyCritical::heldCount() == before + 1);
  }
  // Removing the service unloads its plugin.
  REQUIRE(LatencyCritical::heldCount() == before);
}

TEST_CASE("every caller of an instrument gets the block rendered for it", "[instrument][au]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }

  Instrument inst("dls");
  inst.configure(Data(json{
    {"pluginFormat", "au"},
    {"pluginId", kAppleDlsId},
    {"blockSize", 512},
    {"channels", 2},
  }));
  REQUIRE(inst.getState()["loaded"] == true);

  // Two requests rendered before either is read, as when a DAW and the board's
  // own stream play one instrument.
  auto first = inst.process(Data(json{{"frameCount", 256}}));
  auto second = inst.process(Data(json{{"frameCount", 300}}));
  REQUIRE(drainBuffer(first).size() == 256 * 2);
  REQUIRE(drainBuffer(second).size() == 300 * 2);

  // The same from two threads. Catch2 assertions stay on this one.
  std::atomic<int> wrongBlocks{0};
  const auto play = [&](int frames) {
    for (int i = 0; i < 300; ++i)
    {
      auto rb = getRingBufferFromData(inst.process(Data(json{{"frameCount", frames}})));
      std::vector<float> samples;
      if (rb)
      {
        rb->consumeAvailable(samples, true);
      }
      if (samples.size() != static_cast<std::size_t>(frames) * 2)
      {
        ++wrongBlocks;
      }
    }
  };
  std::thread other(play, 128);
  play(480);
  other.join();
  REQUIRE(wrongBlocks == 0);
}

TEST_CASE("switching a loaded plugin to offline rendering keeps it, its sound and its editor",
          "[instrument][au][offline]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }

  plugin::PluginInfo info;
  info.ref = {plugin::Format::au, kAppleDlsId};
  info.instrument = true;
  auto dls = plugin::loadPlugin(info, 44100.0, 512);
  auto editor = dls->openEditor();
  REQUIRE(editor);
  const auto parameters = dls->parameters();
  REQUIRE_FALSE(parameters.empty());
  const auto& first = parameters.front();
  REQUIRE(dls->setParameter(first.address, first.maxValue));

  const auto playsANote = [&] {
    std::vector<float> left(4096);
    std::vector<float> right(4096);
    REQUIRE(dls->reset());
    dls->process(left.data(), right.data(), 4096, {{0, {0x90, 0x3C, 0x64}}}, {});
    return peakAbs(left) > 0.001f;
  };
  for (const bool offline : {true, true, false})
  {
    REQUIRE(dls->setOffline(offline));
    REQUIRE(playsANote());
    REQUIRE(editor->isOpen());
    REQUIRE(dls->parameters().front().value == first.maxValue);
  }
}

TEST_CASE("a caller of an instrument says when it renders offline", "[instrument][au][offline]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }

  Instrument inst("dls");
  inst.configure(Data(json{{"pluginId", kAppleDlsId}, {"channels", 2}}));
  REQUIRE(inst.getState()["offline"] == false);

  const auto render = [&](json request) {
    return drainBuffer(inst.process(Data(std::move(request))));
  };
  REQUIRE(render({{"frameCount", 300}, {"offline", true}}).size() == 300 * 2);
  REQUIRE(inst.getState()["live"]["offline"] == true);
  // A reload captures the sound first, so there was none.
  REQUIRE_FALSE(inst.getState().contains("presetState"));

  // Said by nobody, it stays as it is.
  REQUIRE(render({{"frameCount", 300}}).size() == 300 * 2);
  REQUIRE(inst.getState()["live"]["offline"] == true);

  REQUIRE(render({{"frameCount", 300}, {"offline", false}}).size() == 300 * 2);
  REQUIRE(inst.getState()["live"]["offline"] == false);
  REQUIRE_FALSE(inst.getState().contains("presetState"));

  inst.configure(Data(json{{"offline", true}}));
  REQUIRE(inst.getState()["offline"] == true);
  REQUIRE(inst.getState()["loaded"] == true);
  REQUIRE_FALSE(inst.getState().contains("presetState"));

  // Together with a new sample rate, which does take a reload.
  REQUIRE(render({{"frameCount", 300}, {"offline", false}, {"sampleRate", 48000}}).size() == 300 * 2);
  REQUIRE(inst.getState()["live"]["offline"] == false);
  REQUIRE(inst.getState()["live"]["sampleRate"] == 48000.0);
  REQUIRE(inst.getState()["loaded"] == true);
}

TEST_CASE("what a caller plays an instrument with does not change its configuration", "[instrument][au]")
{
  registerClickInstrument();
  nested_fixture::NestedHost host;
  auto inst = std::make_shared<Instrument>("inst");
  host.addService(inst);
  inst->configure(Data(json{
    {"pluginId", kClickInstrumentId}, {"channels", 1}, {"transport", {{"bpm", 100.0}}},
  }));
  // Nobody has played it, so there is nothing to say about that.
  REQUIRE_FALSE(inst->getState().contains("live"));
  REQUIRE_FALSE(inst->getState().contains("__hkpLive"));

  const auto configured = [&] {
    const auto state = inst->getState();
    json values;
    for (const char* name : {"sampleRate", "channels", "offline", "transport", "blockSize", "pluginId"})
    {
      values[name] = state[name];
    }
    values["sound"] = state.contains("presetState");
    return values;
  };
  const auto before = configured();
  const auto play = [&](json request) {
    request["frameCount"] = 480;
    return drainBuffer(inst->process(Data(std::move(request)))).size();
  };

  REQUIRE(play({{"sampleRate", 96000}, {"channels", 2}, {"offline", true},
                {"transport", {{"bpm", 93.0}, {"beat", 8.0}, {"playing", true}, {"numerator", 3}}}}) == 480 * 2);
  REQUIRE(configured() == before);
  const auto state = inst->getState();
  REQUIRE(state["__hkpLive"] == json::array({"live"}));
  REQUIRE(state["live"]["sampleRate"] == 96000.0);
  REQUIRE(state["live"]["channels"] == 2);
  REQUIRE(state["live"]["offline"] == true);
  REQUIRE(state["live"]["transport"]["bpm"] == 93.0);
  REQUIRE(state["live"]["transport"]["numerator"] == 3);

  // It is told when it changes, not with every block and not for the time
  // that passes.
  const auto told = [&] {
    std::vector<json> live;
    for (const auto& notification : host.notifications)
    {
      if (notification.contains("live"))
      {
        live.push_back(notification["live"]);
      }
    }
    return live;
  };
  REQUIRE(told().size() == 1);
  REQUIRE(told()[0]["transport"]["bpm"] == 93.0);
  std::this_thread::sleep_for(std::chrono::milliseconds(300));
  play(json::object());
  REQUIRE(told().size() == 1);
  for (const double bpm : {94.0, 95.0, 96.0})
  {
    play({{"transport", {{"bpm", bpm}}}});
  }
  REQUIRE(told().size() == 2);
  std::this_thread::sleep_for(std::chrono::milliseconds(300));
  play(json::object());
  REQUIRE(told().size() == 3);
  REQUIRE(told().back()["transport"]["bpm"] == 96.0);

  // What somebody sets on the board is in effect at once.
  inst->configure(Data(json{{"channels", 1}, {"transport", {{"bpm", 80.0}}}}));
  REQUIRE(play(json::object()) == 480);
  REQUIRE(inst->getState()["live"]["transport"]["bpm"] == 80.0);
  REQUIRE(inst->getState()["transport"]["bpm"] == 80.0);
  REQUIRE(inst->getState()["sampleRate"] == 44100.0);
}

TEST_CASE("offline, an instrument renders the same after every reset", "[instrument][au][offline]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }

  Instrument inst("dls");
  inst.configure(Data(json{{"pluginId", kAppleDlsId}, {"channels", 2}}));
  const auto bounce = [&] {
    std::vector<float> all;
    for (int i = 0; i < 10; ++i)
    {
      json request{{"frameCount", 4096}, {"offline", true}, {"reset", i == 0}};
      if (i < 8)
      {
        request["midi"] = json::array({json{{"frame", 100}, {"bytes", json::array({0x90, 60 + i, 0x64})}}});
      }
      const auto part = drainBuffer(inst.process(Data(std::move(request))));
      all.insert(all.end(), part.begin(), part.end());
    }
    return all;
  };
  const auto first = bounce();
  REQUIRE(peakAbs(first) > 0.001f);
  // The notes are still held when the next one starts.
  REQUIRE(bounce() == first);
  REQUIRE(bounce() == first);

  REQUIRE(peakAbs(drainBuffer(inst.process(Data(json{{"frameCount", 4096}, {"reset", true}})))) == 0.0f);
}

TEST_CASE("the transport can change inside a block an instrument renders", "[instrument][au][offline]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }

  Instrument inst("dls");
  inst.configure(Data(json{{"pluginId", kAppleDlsId}, {"sampleRate", 48000}, {"channels", 2}}));
  const auto note = [](int frame, int key) {
    return json{{"frame", frame}, {"bytes", json::array({0x90, key, 0x64})}};
  };
  const json start{{"bpm", 120}, {"beat", 7.5}, {"playing", true}};
  const auto beat = [&] { return inst.getState()["live"]["transport"]["beat"].get<double>(); };

  // A loop back to beat 4 at another tempo, 600 frames in, with a note on
  // either side of it.
  const auto whole = drainBuffer(inst.process(Data(json{
    {"reset", true},
    {"frameCount", 1000},
    {"transport", start},
    {"transportChanges", json::array({json{{"frame", 600}, {"bpm", 90}, {"beat", 4.0}}})},
    {"midi", json::array({note(100, 60), note(700, 67)})},
  })));
  REQUIRE(whole.size() == 1000 * 2);
  REQUIRE(peakAbs(whole) > 0.001f);
  REQUIRE(std::fabs(beat() - (4.0 + 400 * 90.0 / 60.0 / 48000.0)) < 1e-9);
  REQUIRE(inst.getState()["live"]["transport"]["bpm"] == 90.0);

  // The same as asking for the two parts one after the other.
  auto parts = drainBuffer(inst.process(Data(json{
    {"reset", true}, {"frameCount", 600}, {"transport", start}, {"midi", json::array({note(100, 60)})},
  })));
  const auto second = drainBuffer(inst.process(Data(json{
    {"frameCount", 400},
    {"transport", {{"bpm", 90}, {"beat", 4.0}}},
    {"midi", json::array({note(100, 67)})},
  })));
  parts.insert(parts.end(), second.begin(), second.end());
  REQUIRE(whole == parts);

  // What cannot be read is refused rather than played at the wrong place.
  const auto refused = getJSONFromData(inst.process(Data(json{{"transportChanges", json::array({json{{"beat", 1}}})}})));
  REQUIRE(refused);
  REQUIRE(refused->contains("error"));
}

TEST_CASE("instrument output composes directly into audio-encode (WAV)", "[instrument][au]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }

  Instrument inst("dls");
  inst.configure(Data(json{
    {"pluginFormat", "au"},
    {"pluginId", kAppleDlsId},
    {"sampleRate", 44100},
    {"blockSize", 1024},
    {"channels", 2},
  }));

  AudioEncode encode("enc");
  encode.configure(Data(json{
    {"format", "wav"},
    {"sampleRate", 44100},
    {"channels", 2},
  }));

  auto audio = inst.process(Data(BinaryData{0x90, 0x3C, 0x64}));
  auto wav = encode.process(audio);
  auto bytes = getBinaryFromData(wav);
  REQUIRE(bytes);
  REQUIRE(bytes->size() == 44 + 1024 * 2 * 2);
  REQUIRE(std::memcmp(bytes->data(), "RIFF", 4) == 0);
  REQUIRE(std::memcmp(bytes->data() + 8, "WAVE", 4) == 0);
}

// ──────────────────────────────────────────────────────────────────────────────
// Step 2: Remote webservice (http-server-subservices -> instrument -> PCM back)
// ──────────────────────────────────────────────────────────────────────────────

namespace {

struct RawHttpReply
{
  int status = 0;
  std::string headers;
  std::string body;
};

RawHttpReply sendHttpRequest(unsigned short port,
                             const std::string& method,
                             const std::string& path,
                             const std::string& contentType,
                             const std::string& body)
{
  namespace net = boost::asio;
  using tcp = net::ip::tcp;

  net::io_context ioc;
  tcp::socket sock(ioc);
  sock.connect(tcp::endpoint(net::ip::make_address("127.0.0.1"), port));

  std::ostringstream req;
  req << method << " " << path << " HTTP/1.1\r\n"
      << "Host: 127.0.0.1:" << port << "\r\n"
      << "Connection: close\r\n";
  if (!contentType.empty())
  {
    req << "Content-Type: " << contentType << "\r\n";
  }
  if (!body.empty() || method == "POST")
  {
    req << "Content-Length: " << body.size() << "\r\n";
  }
  req << "\r\n" << body;

  const std::string rawReq = req.str();
  net::write(sock, net::buffer(rawReq));

  std::string rawResp;
  boost::system::error_code ec;
  char chunk[4096];
  for (;;)
  {
    const auto n = sock.read_some(net::buffer(chunk), ec);
    if (n > 0)
    {
      rawResp.append(chunk, n);
    }
    if (ec)
    {
      break;
    }
  }

  RawHttpReply reply;
  const auto sep = rawResp.find("\r\n\r\n");
  REQUIRE(sep != std::string::npos);
  reply.headers = rawResp.substr(0, sep);
  reply.body = rawResp.substr(sep + 4);

  const auto sp1 = reply.headers.find(' ');
  REQUIRE(sp1 != std::string::npos);
  reply.status = std::stoi(reply.headers.substr(sp1 + 1, 3));
  return reply;
}

std::vector<float> bytesToFloats(const std::string& body)
{
  REQUIRE(body.size() % sizeof(float) == 0);
  std::vector<float> out(body.size() / sizeof(float));
  if (!out.empty())
  {
    std::memcpy(out.data(), body.data(), body.size());
  }
  return out;
}

} // namespace

TEST_CASE("http-server-subservices serves a remote instrument over HTTP with raw MIDI and PCM audio",
          "[instrument][au][http]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }

  nested_fixture::NestedHost host;
  auto inst = std::make_shared<Instrument>("inst");
  host.instances["inst"] = inst;
  auto server = std::make_shared<HttpServerSubservices>("remote-inst-http");
  host.addService(server);
  server->configure(Data(json{
    {"port", 0},
    {"bypass", false},
    {"onRequest", json::array({
      json{
        {"instanceId", "inst"},
        {"serviceId", "instrument"},
        {"state", {
          {"pluginFormat", "au"},
          {"pluginId", kAppleDlsId},
          {"sampleRate", 44100},
          {"blockSize", 512},
          {"channels", 2},
        }},
      },
    })},
  }));

  const auto state = server->getState();
  REQUIRE(state["status"] == "online");
  const unsigned short port = state["port"].get<unsigned short>();
  REQUIRE(port > 0);

  // 1. CORS preflight succeeds without entering the instrument pipeline.
  const auto preflight = sendHttpRequest(port, "OPTIONS", "/render", "", "");
  REQUIRE(preflight.status == 204);
  REQUIRE(preflight.headers.find("Access-Control-Allow-Origin: *") != std::string::npos);

  // 2. Async MIDI enqueue via POST /midi queues events without rendering an extra block.
  const auto queued = sendHttpRequest(
    port, "POST", "/midi", "application/json",
    json{{"midi", json::array({0x90, 0x3C, 0x64})}}.dump());
  REQUIRE(queued.status == 200);
  const auto queuedJson = json::parse(queued.body);
  REQUIRE(queuedJson["queued"] == 1);
  REQUIRE(queuedJson["pending"] == 1);

  // 3. Regular transport-only render ticks drain queued MIDI and return complete
  //    stereo float32 PCM blocks (512 frames * 2 channels * 4 bytes = 4096 bytes).
  float peak = 0.0f;
  for (int block = 0; block < 8; ++block)
  {
    const auto reply = sendHttpRequest(
      port, "POST", "/render", "application/json",
      json{{"transport", {{"bpm", 120.0}, {"playing", true}}}}.dump());
    REQUIRE(reply.status == 200);
    REQUIRE(reply.headers.find("Content-Type: application/octet-stream") != std::string::npos);
    REQUIRE(reply.headers.find("Access-Control-Allow-Origin: *") != std::string::npos);
    REQUIRE(reply.body.size() == 512 * 2 * sizeof(float));
    peak = std::max(peak, peakAbs(bytesToFloats(reply.body)));
  }
  REQUIRE(peak > 0.001f);

  // 4. Raw binary MIDI body (application/octet-stream) + query transport params.
  const std::string rawBinaryMidi("\x90\x40\x64", 3);
  const auto binReply = sendHttpRequest(
    port, "POST", "/render?bpm=132&beat=4.0&playing=true",
    "application/octet-stream", rawBinaryMidi);
  REQUIRE(binReply.status == 200);
  REQUIRE(binReply.body.size() == 512 * 2 * sizeof(float));

  // 5. The caller dictates the render format (e.g. a DAW plugin running at
  //    48 kHz): sampleRate/channels in the body reconfigure the instrument and
  //    timed MIDI events keep their in-block frame offsets.
  const auto fmtReply = sendHttpRequest(
    port, "POST", "/render", "application/json",
    json{
      {"sampleRate", 48000},
      {"channels", 1},
      {"frameCount", 300},
      {"midi", json::array({json{{"frame", 128}, {"bytes", json::array({0x90, 0x3C, 0x64})}}})},
    }.dump());
  REQUIRE(fmtReply.status == 200);
  REQUIRE(fmtReply.body.size() == 300 * 1 * sizeof(float));
  REQUIRE(inst->getState()["live"]["sampleRate"] == 48000.0);
  REQUIRE(inst->getState()["live"]["channels"] == 1);
  REQUIRE(inst->getState()["loaded"] == true);

  // Same format again does not reload; switch back to stereo.
  const auto stereoReply = sendHttpRequest(
    port, "POST", "/render?sampleRate=48000&channels=2&frameCount=256",
    "application/json", "{}");
  REQUIRE(stereoReply.status == 200);
  REQUIRE(stereoReply.body.size() == 256 * 2 * sizeof(float));

  server->configure(Data(json{{"bypass", true}}));
}

TEST_CASE("an instrument tells a caller how late its plugin plays", "[instrument][au][latency]")
{
  registerClickInstrument();
  nested_fixture::NestedHost host;
  auto inst = std::make_shared<Instrument>("inst");
  host.instances["inst"] = inst;
  auto server = std::make_shared<HttpServerSubservices>("latency-http");
  host.addService(server);
  server->configure(Data(json{
    {"port", 0},
    {"bypass", false},
    {"onRequest", json::array({json{
      {"instanceId", "inst"},
      {"serviceId", "instrument"},
      {"state", {{"pluginId", kClickInstrumentId}, {"channels", 1}}},
    }})},
  }));
  const auto port = server->getState()["port"].get<unsigned short>();
  const auto post = [&](const std::string& path, const json& body) {
    return sendHttpRequest(port, "POST", path, "application/json", body.dump());
  };
  const auto clicks = [](const std::vector<float>& samples) {
    std::vector<int> at;
    for (std::size_t i = 0; i < samples.size(); ++i)
    {
      if (samples[i] != 0.0f)
      {
        at.push_back(static_cast<int>(i));
      }
    }
    return at;
  };
  const json note = json::array({json{{"frame", 100}, {"bytes", json::array({0x90, 60, 100})}}});

  for (const int rate : {48000, 96000})
  {
    const auto reply = post("/format", {{"sampleRate", rate}, {"channels", 2}, {"offline", false}});
    REQUIRE(reply.status == 200);
    const auto format = json::parse(reply.body);
    INFO(format.dump());
    const int latency = format["latency"];
    REQUIRE(latency == rate / 100);
    REQUIRE(format["pluginFormat"] == "au");
    REQUIRE(format["pluginId"] == kClickInstrumentId);
    REQUIRE(inst->getState()["live"]["sampleRate"] == static_cast<double>(rate));
    REQUIRE(inst->getState()["live"]["channels"] == 2);

    // What it says is what it does.
    const auto audio = bytesToFloats(post("/render", {{"frameCount", 2048}, {"midi", note}}).body);
    REQUIRE(audio.size() == 2048 * 2);
    REQUIRE(clicks(audio) == std::vector<int>{(100 + latency) * 2, (100 + latency) * 2 + 1});
  }

  // Asking between two blocks takes nothing away from them.
  bytesToFloats(post("/render", {{"channels", 1}, {"frameCount", 512}, {"midi", note}}).body);
  REQUIRE(json::parse(post("/format", json::object()).body)["latency"] == 960);
  const auto next = bytesToFloats(post("/render", {{"frameCount", 1024}}).body);
  REQUIRE(clicks(next) == std::vector<int>{100 + 960 - 512});

  inst->configure(Data(json{{"pluginId", ""}}));
  const auto none = json::parse(post("/format", {{"sampleRate", 48000}}).body);
  REQUIRE(none.contains("error"));
  REQUIRE_FALSE(none.contains("latency"));

  server->configure(Data(json{{"bypass", true}}));
}

// ──────────────────────────────────────────────────────────────────────────────
// The sound, for a caller that keeps it
// ──────────────────────────────────────────────────────────────────────────────

namespace {

// Calls an instrument the way its endpoint does.
struct Caller
{
  Instrument& inst;

  Data send(const std::string& method, const std::string& path, const json& body = nullptr) const
  {
    json request{{"meta", {{"method", method}, {"path", path}, {"query", json::object()}}}};
    if (!body.is_null())
    {
      request["body"] = body;
    }
    return inst.process(Data(request));
  }
  json post(const std::string& path, const json& body) const
  {
    const auto answer = getJSONFromData(send("POST", path, body));
    return answer ? *answer : json();
  }
  // What GET /ui/sound answers, without the envelope.
  json sound() const { return (*getJSONFromData(send("GET", "/ui/sound")))["body"]; }
  int64_t revision() const { return post("/format", json::object())["sound"]; }
  json parameter(std::size_t index) const { return post("/ui/parameters", json::object())["parameters"][index]; }
  void edit(const json& parameter, double value) const
  {
    REQUIRE(post("/ui/parameter", {{"address", parameter["address"]}, {"value", value}})["ok"] == true);
  }
};

// A value the parameter does not have.
double otherValue(const json& parameter)
{
  const double low = parameter["min"];
  const double high = parameter["max"];
  return parameter["value"].get<double>() == low ? high : low;
}

} // namespace

TEST_CASE("a caller of an instrument can keep its sound and bring it back", "[instrument][au][sound]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }
  const json config{{"pluginFormat", "au"}, {"pluginId", kAppleDlsId}, {"channels", 2}};
  Instrument first("first");
  first.configure(Data(config));
  const Caller caller{first};

  const auto before = caller.revision();
  const auto parameter = caller.parameter(0);
  const double value = otherValue(parameter);
  INFO(parameter.dump());
  REQUIRE(caller.sound()["sound"] == before);
  caller.edit(parameter, value);
  const auto edited = caller.revision();
  REQUIRE(edited > before);

  const auto kept = caller.sound();
  REQUIRE(kept["sound"] == edited);
  REQUIRE(kept["pluginFormat"] == "au");
  REQUIRE(kept["pluginId"] == kAppleDlsId);
  REQUIRE_FALSE(first.getState().contains("presetState"));

  // Another server, whose board starts with another sound.
  Instrument second("second");
  second.configure(Data(config));
  const Caller later{second};
  REQUIRE(later.parameter(0)["value"] != value);
  json given = kept;
  given.erase("sound");

  SECTION("as it is")
  {
    const auto answer = later.post("/sound", given);
    INFO(answer.dump());
    REQUIRE(answer["applied"] == true);
    REQUIRE(answer["sound"] == later.revision());
    REQUIRE(later.parameter(0)["value"] == value);
  }
  SECTION("with another sample rate, and it outlives the next one")
  {
    given["sampleRate"] = 48000;
    REQUIRE(later.post("/sound", given)["applied"] == true);
    REQUIRE(second.getState()["live"]["sampleRate"] == 48000.0);
    REQUIRE(later.parameter(0)["value"] == value);
    later.post("/format", {{"sampleRate", 96000}});
    REQUIRE(later.parameter(0)["value"] == value);
  }
  SECTION("not into another plugin, and not what is no sound")
  {
    const auto revision = later.revision();
    for (const json& wrong : {json{{"pluginId", "aumu else appl"}}, json{{"state", "?"}}, json{{"state", ""}},
                              json{{"state", "bm90IGEgcGxpc3Q="}}})
    {
      json body = given;
      body.update(wrong);
      const auto answer = later.post("/sound", body);
      INFO(answer.dump());
      REQUIRE(answer["applied"] == false);
      REQUIRE(answer["error"].is_string());
      REQUIRE(answer["pluginId"] == kAppleDlsId);
      REQUIRE(answer["sound"] == revision);
    }
    REQUIRE(later.parameter(0)["value"] != value);
  }
  // The board keeps the sound it starts with.
  REQUIRE_FALSE(second.getState().contains("presetState"));
}

TEST_CASE("an instrument counts up when its sound may have changed", "[instrument][au][sound]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }
  Instrument inst("inst");
  inst.configure(Data(json{{"pluginId", kAppleDlsId}}));
  const Caller caller{inst};
  // What loading it may still bring.
  std::this_thread::sleep_for(std::chrono::milliseconds(2100));
  auto revision = caller.revision();
  const auto countsUp = [&] {
    const auto last = std::exchange(revision, caller.revision());
    return revision > last;
  };

  SECTION("not for playing, a format, or the pointer moving")
  {
    inst.process(Data(json{{"midi", json::array({0x90, 60, 100})}}));
    caller.post("/format", {{"sampleRate", 48000}});
    caller.post("/ui/input", {{"type", "mouseMove"}, {"x", 10}, {"y", 10}});
    inst.configure(Data(json{{"transport", {{"bpm", 90}}}}));
    REQUIRE_FALSE(countsUp());
  }
  SECTION("for a click, and once more when the plugin had time to act on it")
  {
    caller.post("/ui/input", {{"type", "click"}, {"x", 5}, {"y", 5}});
    REQUIRE(countsUp());
    REQUIRE_FALSE(countsUp());
    std::this_thread::sleep_for(std::chrono::milliseconds(2100));
    REQUIRE(countsUp());
    REQUIRE_FALSE(countsUp());
  }
  SECTION("for a sound the board sets")
  {
    const std::string sound = caller.sound()["state"];
    inst.configure(Data(json{{"presetState", sound}}));
    REQUIRE(countsUp());
  }
}

TEST_CASE("a sample rate set on the board keeps the sound", "[instrument][au][sound]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }
  Instrument inst("inst");
  inst.configure(Data(json{{"pluginId", kAppleDlsId}}));
  const Caller caller{inst};
  const auto parameter = caller.parameter(0);
  caller.edit(parameter, otherValue(parameter));
  inst.configure(Data(json{{"sampleRate", 48000}}));
  REQUIRE(caller.parameter(0)["value"] == otherValue(parameter));

  // Not into another plugin, and not over a sound that comes with it.
  const std::string sound = caller.sound()["state"];
  caller.edit(parameter, parameter["value"]);
  inst.configure(Data(json{{"sampleRate", 44100}, {"presetState", sound}}));
  REQUIRE(caller.parameter(0)["value"] == otherValue(parameter));
}

TEST_CASE("reading the sound of an instrument does not hold up its audio", "[instrument][au][sound]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }
  DeadlockWatchdog watchdog("the sound is read on the main thread while it renders");
  Instrument inst("inst");
  inst.configure(Data(json{{"pluginId", kAppleDlsId}}));
  std::atomic<bool> audio{false};
  std::atomic<bool> rendered{false};
  std::atomic<bool> reading{true};
  std::thread player([&] {
    while (reading)
    {
      audio = getRingBufferFromData(inst.process(Data(json{{"frameCount", 256}}))) != nullptr;
      rendered = true;
    }
  });
  const Caller caller{inst};
  bool complete = true;
  for (int i = 0; i < 200 || !rendered; ++i)
  {
    complete = complete && caller.sound().contains("state");
  }

  // With the main thread busy there is no sound, and the audio goes on.
  std::atomic<bool> done{false};
  std::string error;
  std::thread reader([&] {
    const auto answer = *getJSONFromData(caller.send("GET", "/ui/sound"));
    error = answer["body"].value("error", "");
    done = true;
  });
  rendered = false;
  while (!rendered)
  {
    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  REQUIRE_FALSE(done);
  main_thread::join(reader);
  reading = false;
  player.join();
  REQUIRE(complete);
  REQUIRE(audio);
  REQUIRE_FALSE(error.empty());
}

// ──────────────────────────────────────────────────────────────────────────────
// Step 3: Remote plugin UI over HTTP (/ui, /ui/frame, /ui/input, /ui/parameters)
// ──────────────────────────────────────────────────────────────────────────────

TEST_CASE("instrument exposes remote plugin UI frames, input injection, and parameters over HTTP",
          "[instrument][au][http][ui]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }

  nested_fixture::NestedHost host;
  auto inst = std::make_shared<Instrument>("inst");
  host.instances["inst"] = inst;
  auto server = std::make_shared<HttpServerSubservices>("remote-inst-ui-http");
  host.addService(server);

  server->configure(Data(json{
    {"port", 0},
    {"bypass", false},
    {"onRequest", json::array({
      json{
        {"instanceId", "inst"},
        {"serviceId", "instrument"},
        {"state", {
          {"pluginFormat", "au"},
          {"pluginId", kAppleDlsId},
          {"sampleRate", 44100},
          {"blockSize", 512},
          {"channels", 2},
        }},
      },
    })},
  }));

  const auto state = server->getState();
  REQUIRE(state["status"] == "online");
  const unsigned short port = state["port"].get<unsigned short>();
  REQUIRE(port > 0);

  // Note: Catch2 runs on thread 0 without an active [NSApp run] loop, so we
  // exercise the editor open/capture/input directly on the main thread via
  // Instrument::process() (the exact same code path HTTP requests invoke), and
  // verify parameter + close + HTTP serialization over TCP.
  //
  // 1. Open editor & inspect info on main thread (mirrors GET /ui).
  auto infoRes = inst->process(Data(json{
    {"meta", {{"method", "GET"}, {"path", "/ui"}, {"query", json::object()}}},
  }));
  auto infoJson = getJSONFromData(infoRes);
  REQUIRE(infoJson);
  REQUIRE((*infoJson)["hasEditor"] == true);
  REQUIRE((*infoJson)["open"] == true);
  REQUIRE((*infoJson)["width"].get<int>() > 0);
  REQUIRE((*infoJson)["height"].get<int>() > 0);
  REQUIRE((*infoJson)["parameters"].is_array());

  // 2. Capture PNG frame (mirrors GET /ui/frame?format=png).
  auto pngRes = inst->process(Data(json{
    {"meta", {{"method", "GET"}, {"path", "/ui/frame"}, {"query", {{"format", "png"}}}}},
  }));
  auto pngMixed = getMixedDataFromData(pngRes);
  REQUIRE(pngMixed);
  REQUIRE(pngMixed->meta["status"] == 200);
  REQUIRE(pngMixed->meta["contentType"] == "image/png");
  REQUIRE(pngMixed->binary.size() > 8);
  REQUIRE(pngMixed->binary[0] == 0x89);
  REQUIRE(pngMixed->binary[1] == 0x50); // 'P'
  REQUIRE(pngMixed->binary[2] == 0x4E); // 'N'
  REQUIRE(pngMixed->binary[3] == 0x47); // 'G'

  // 3. Capture JPEG frame (mirrors GET /ui/frame?format=jpeg&quality=0.8).
  auto jpgRes = inst->process(Data(json{
    {"meta", {{"method", "GET"}, {"path", "/ui/frame"}, {"query", {{"format", "jpeg"}, {"quality", "0.8"}}}}},
  }));
  auto jpgMixed = getMixedDataFromData(jpgRes);
  REQUIRE(jpgMixed);
  REQUIRE(jpgMixed->meta["status"] == 200);
  REQUIRE(jpgMixed->meta["contentType"] == "image/jpeg");
  REQUIRE(jpgMixed->binary.size() > 3);
  REQUIRE(jpgMixed->binary[0] == 0xFF);
  REQUIRE(jpgMixed->binary[1] == 0xD8);
  REQUIRE(jpgMixed->binary[2] == 0xFF);

  // 4. Inject mouse click, drag, scroll, and key events (mirrors POST /ui/input).
  auto inputRes = inst->process(Data(json{
    {"meta", {{"method", "POST"}, {"path", "/ui/input"}, {"query", json::object()}}},
    {"body", json::array({
      json{{"type", "click"}, {"x", 40}, {"y", 40}},
      json{{"type", "drag"}, {"x", 40}, {"y", 40}, {"x2", 80}, {"y2", 40}},
      json{{"type", "scroll"}, {"x", 40}, {"y", 40}, {"deltaX", 0}, {"deltaY", -10}},
      json{{"type", "keyDown"}, {"key", "a"}, {"keyCode", 0}},
      json{{"type", "keyUp"}, {"key", "a"}, {"keyCode", 0}},
    })},
  }));
  auto inputJson = getJSONFromData(inputRes);
  REQUIRE(inputJson);
  REQUIRE((*inputJson)["ok"] == true);
  REQUIRE((*inputJson)["dispatched"] == 5);

  // 5. Read & update real AU parameters over live TCP HTTP (/ui/parameters, /ui/parameter).
  const auto paramsReply = sendHttpRequest(port, "GET", "/ui/parameters", "", "");
  REQUIRE(paramsReply.status == 200);
  const auto paramsJson = json::parse(paramsReply.body);
  REQUIRE(paramsJson["parameters"].is_array());
  if (!paramsJson["parameters"].empty())
  {
    const auto& first = paramsJson["parameters"][0];
    const std::string addr = first["address"].get<std::string>();
    const double minV = first["min"].get<double>();
    const double maxV = first["max"].get<double>();
    const double target = minV + 0.5 * (maxV - minV);

    const auto setReply = sendHttpRequest(
      port, "POST", "/ui/parameter", "application/json",
      json{{"address", addr}, {"value", target}}.dump());
    REQUIRE(setReply.status == 200);
    const auto setJson = json::parse(setReply.body);
    REQUIRE(setJson["ok"] == true);
  }

  // 6. Close editor cleanly.
  auto closeRes = inst->process(Data(json{
    {"meta", {{"method", "POST"}, {"path", "/ui/close"}, {"query", json::object()}}},
  }));
  auto closeJson = getJSONFromData(closeRes);
  REQUIRE(closeJson);
  REQUIRE((*closeJson)["ok"] == true);
  REQUIRE((*closeJson)["open"] == false);

  server->configure(Data(json{{"bypass", true}}));
}

TEST_CASE("a pop-up button's menu opens below it, inside the captured editor", "[instrument][au][ui][menu]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }
  DeadlockWatchdog watchdog("an open menu keeps the main thread from going on");

  plugin::PluginInfo info;
  info.ref = {plugin::Format::au, kAppleDlsId};
  info.instrument = true;
  auto dls = plugin::loadPlugin(info, 44100.0, 512);

  // "Render Quality" in Apple's editor, and "Minimum", the last item of its menu.
  constexpr double buttonX = 298;
  constexpr double buttonY = 126;
  constexpr double minimumY = 230;

  std::vector<uint8_t> closed;
  std::vector<uint8_t> open;
  std::vector<uint8_t> dismissed;
  std::vector<uint8_t> chosen;
  bool closedWithMenu = false;

  // Menus need AppKit's loop, which a test does not run by itself.
  main_thread::serve([&]() {
    auto editor = dls->openEditor();
    if (!editor)
    {
      return;
    }
    const auto click = [&](double x, double y) {
      plugin::UiInputEvent event;
      event.type = "click";
      event.x = x;
      event.y = y;
      editor->sendInput(event);
      std::this_thread::sleep_for(std::chrono::milliseconds(200));
    };
    const auto capture = [&]() {
      auto frame = editor->captureFrame("png");
      return frame ? frame->bytes : std::vector<uint8_t>();
    };

    closed = capture();
    click(buttonX, buttonY);
    open = capture();
    click(20, 60);
    dismissed = capture();
    click(buttonX, buttonY);
    click(buttonX, minimumY);
    chosen = capture();

    // Closing the editor closes the menu: the main thread is free again.
    click(buttonX, buttonY);
    dls->closeEditor();
    editor = dls->openEditor();
    closedWithMenu = editor && !capture().empty();

    // And serve() returns although a menu is open.
    if (editor)
    {
      click(buttonX, buttonY);
    }
  });

  REQUIRE_FALSE(closed.empty());
  REQUIRE(open != closed);
  REQUIRE(dismissed == closed);
  REQUIRE_FALSE(chosen.empty());
  REQUIRE(chosen != closed);
  REQUIRE(closedWithMenu);

  const auto state = dls->state();
  const std::string preset(state.begin(), state.end());
  const auto key = preset.find("<key>render-quality</key>");
  REQUIRE(key != std::string::npos);
  REQUIRE(preset.substr(key, 60).find("<integer>0</integer>") != std::string::npos);
}

// ──────────────────────────────────────────────────────────────────────────────
// The main thread and the endpoint's threads never wait on each other.
//
// An app embedding this runtime configures, reads and stops a board's services
// on its main thread, and some work can only be done there. An endpoint thread
// that waits for the main thread while the main thread waits for it leaves the
// app frozen for good (main_thread.h). The instrument stands for any
// service with such work: its editor is touched on the main thread only.
//
// Catch2 runs a test on the main thread, so a test here stands for the app:
// nothing serves the main queue unless the test does.
// ──────────────────────────────────────────────────────────────────────────────

namespace {

// Sends a request from a thread of its own and keeps the status it was answered
// with: 0 until then, and -1 when the connection ended without an answer.
class BackgroundRequest
{
public:
  BackgroundRequest(unsigned short port, const std::string& head, const std::string& body)
    : m_thread([this, port, head, body]() { m_status = send(port, head, body); })
  {
  }
  ~BackgroundRequest() { m_thread.join(); }

  int status() const { return m_status; }

private:
  // Catch2's assertions belong to the test's thread, so nothing is asserted here.
  static int send(unsigned short port, const std::string& head, const std::string& body)
  {
    namespace net = boost::asio;
    using tcp = net::ip::tcp;
    boost::system::error_code ec;
    net::io_context ioc;
    tcp::socket sock(ioc);
    sock.connect(tcp::endpoint(net::ip::make_address("127.0.0.1"), port), ec);
    const std::string request = head + " HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n"
      + "Content-Type: application/json\r\nContent-Length: " + std::to_string(body.size())
      + "\r\n\r\n" + body;
    net::write(sock, net::buffer(request), ec);
    std::string reply;
    net::read(sock, net::dynamic_buffer(reply), ec);
    const auto space = reply.find(' ');
    return space == std::string::npos ? -1 : std::atoi(reply.c_str() + space + 1);
  }

  std::atomic<int> m_status{0};
  std::thread m_thread;
};

// An online endpoint whose instrument has its editor open.
struct EndpointWithEditor
{
  nested_fixture::NestedHost host;
  std::shared_ptr<Instrument> inst = std::make_shared<Instrument>("inst");
  std::shared_ptr<HttpServerSubservices> server =
    std::make_shared<HttpServerSubservices>("remote-inst-threads");
  unsigned short port = 0;

  EndpointWithEditor()
  {
    host.instances["inst"] = inst;
    host.addService(server);
    server->configure(Data(json{
      {"port", 0},
      {"bypass", false},
      {"onRequest", json::array({
        json{
          {"instanceId", "inst"},
          {"serviceId", "instrument"},
          {"state", {
            {"pluginFormat", "au"},
            {"pluginId", kAppleDlsId},
            {"sampleRate", 44100},
            {"blockSize", 512},
            {"channels", 2},
          }},
        },
      })},
    }));
    port = server->getState()["port"].get<unsigned short>();
    REQUIRE(port > 0);

    auto opened = getJSONFromData(inst->process(Data(json{
      {"meta", {{"method", "GET"}, {"path", "/ui"}, {"query", json::object()}}},
    })));
    REQUIRE(opened);
    REQUIRE((*opened)["open"] == true);
  }
};

} // namespace

TEST_CASE("a caller changing the sample rate does not deadlock with the main thread reading state",
          "[instrument][au][http][ui][threads]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }

  EndpointWithEditor endpoint;
  DeadlockWatchdog watchdog("the plugin reload waits for the main thread, which waits for the instrument");

  // A DAW running at another rate than the board: the plugin is reloaded on an
  // endpoint thread, and its open editor with it.
  BackgroundRequest render(endpoint.port, "POST /render",
                           json{{"sampleRate", 48000}, {"frameCount", 256}}.dump());
  while (render.status() == 0)
  {
    endpoint.inst->getState();
    std::this_thread::yield();
  }

  REQUIRE(render.status() == 200);
  const auto state = endpoint.inst->getState();
  REQUIRE(state["live"]["sampleRate"] == 48000.0);
  REQUIRE(state["loaded"] == true);
  REQUIRE(state["error"] == "");
}

TEST_CASE("stopping the endpoint on the main thread does not deadlock with a UI frame being captured",
          "[instrument][au][http][ui][threads]")
{
  if (!hasAppleDls())
  {
    SKIP("Apple DLSMusicDevice is not installed on this system");
  }

  EndpointWithEditor endpoint;
  DeadlockWatchdog watchdog("the endpoint waits for its threads, one of which waits for the main thread");

  // The main queue is not served here, so the capture is still waiting for it
  // when the endpoint is stopped.
  BackgroundRequest frame(endpoint.port, "GET /ui/frame", "");
  std::this_thread::sleep_for(std::chrono::milliseconds(300));
  REQUIRE(frame.status() == 0);

  endpoint.server->configure(Data(json{{"bypass", true}}));
  REQUIRE(endpoint.server->getState()["status"] == "offline");

  // And the endpoint comes back.
  endpoint.server->configure(Data(json{{"bypass", false}}));
  REQUIRE(endpoint.server->getState()["status"] == "online");
  endpoint.server->configure(Data(json{{"bypass", true}}));
}

#endif // HKP_AU_PLUGINS_ENABLED
