#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <sstream>
#include <string>
#include <vector>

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
  const double beatAfterBlock2 = inst.getState()["transport"]["beat"].get<double>();
  REQUIRE(beatAfterBlock2 > 0.0);

  for (int i = 0; i < 6; ++i)
  {
    auto tickOut = inst.process(Data(Undefined()));
    auto tickSamples = drainBuffer(tickOut);
    REQUIRE(tickSamples.size() == 512);
    maxPeak = std::max(maxPeak, peakAbs(tickSamples));
  }
  REQUIRE(maxPeak > 0.001f);

  const double beatAfterTicks = inst.getState()["transport"]["beat"].get<double>();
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
  REQUIRE(inst.getState()["transport"]["bpm"] == 140.0);
  REQUIRE(inst.getState()["transport"]["beat"].get<double>() > 4.0);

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

  server->configure(Data(json{{"bypass", true}}));
}

#endif // HKP_AU_PLUGINS_ENABLED
