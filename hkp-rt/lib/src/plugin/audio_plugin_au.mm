// Audio Units through AUAudioUnit, hosting both v3 (app extensions) and v2
// (system-bridged components). Adapted from Beatblocs' plugin_au.mm.

#include "./audio_plugin.h"

#import <AVFAudio/AVFAudio.h>
#import <AudioToolbox/AudioToolbox.h>
#import <Foundation/Foundation.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <stdexcept>
#include <vector>

namespace hkp::plugin {

namespace {

std::string fourCC(OSType v)
{
  const char c[4] = {
    static_cast<char>((v >> 24) & 0xFF),
    static_cast<char>((v >> 16) & 0xFF),
    static_cast<char>((v >> 8) & 0xFF),
    static_cast<char>(v & 0xFF),
  };
  return {c, 4};
}

std::optional<OSType> parseFourCC(std::string_view s)
{
  if (s.size() != 4)
  {
    return std::nullopt;
  }
  OSType v = 0;
  for (const char c : s)
  {
    v = (v << 8) | static_cast<uint8_t>(c);
  }
  return v;
}

// "aumu dls  appl": four characters per code; codes may hold trailing spaces
// ("dls "), so fields are parsed by fixed position.
std::optional<AudioComponentDescription> parseRef(const std::string& id)
{
  if (id.size() != 14 || id[4] != ' ' || id[9] != ' ')
  {
    return std::nullopt;
  }
  const auto type = parseFourCC(std::string_view(id).substr(0, 4));
  const auto sub  = parseFourCC(std::string_view(id).substr(5, 4));
  const auto manu = parseFourCC(std::string_view(id).substr(10, 4));
  if (!type || !sub || !manu)
  {
    return std::nullopt;
  }
  return AudioComponentDescription{*type, *sub, *manu, 0, 0};
}

std::string utf8(NSString* s)
{
  return s ? std::string(s.UTF8String ?: "") : std::string();
}

std::string describe(NSError* error)
{
  return error ? utf8(error.localizedDescription) : std::string("unknown error");
}

struct BufferList
{
  AudioBufferList list;
  AudioBuffer second;
};

class AudioUnitPlugin final : public AudioPlugin
{
public:
  AudioUnitPlugin(PluginInfo info, double sampleRate, int maxFrames, bool offline, AUAudioUnit* unit)
    : AudioPlugin(std::move(info), sampleRate, maxFrames)
    , m_unit(unit)
  {
    NSError* error = nil;
    if (@available(macOS 10.13, *))
    {
      m_unit.renderingOffline = offline;
    }
    if (m_unit.outputBusses.count == 0)
    {
      throw std::runtime_error("Audio Unit has no audio output bus");
    }

    m_outChannels = setFormat(m_unit.outputBusses[0], sampleRate);
    if (m_outChannels == 0)
    {
      throw std::runtime_error("Audio Unit supports neither stereo nor mono at this sample rate");
    }
    m_unit.outputBusses[0].enabled = YES;

    if (m_unit.inputBusses.count > 0)
    {
      m_inChannels = setFormat(m_unit.inputBusses[0], sampleRate);
      m_unit.inputBusses[0].enabled = m_inChannels > 0;
    }

    m_unit.maximumFramesToRender = static_cast<AUAudioFrameCount>(m_maxFrames);
    for (auto* buffer : {&m_inL, &m_inR, &m_outL, &m_outR})
    {
      buffer->assign(static_cast<std::size_t>(m_maxFrames), 0.0f);
    }

    AudioUnitPlugin* self = this;
    m_unit.musicalContextBlock = ^BOOL(double* tempo,
                                       double* numerator,
                                       NSInteger* denominator,
                                       double* beat,
                                       NSInteger* toNextBeat,
                                       double* downbeat) {
      const Transport& t = self->m_transport;
      if (tempo)
      {
        *tempo = t.bpm;
      }
      if (numerator)
      {
        *numerator = t.numerator;
      }
      if (denominator)
      {
        *denominator = t.denominator;
      }
      if (beat)
      {
        *beat = t.beat;
      }
      if (toNextBeat)
      {
        const double rest = std::ceil(t.beat) - t.beat;
        *toNextBeat = static_cast<NSInteger>(std::llround(rest * 60.0 / t.bpm * self->m_sampleRate));
      }
      if (downbeat)
      {
        const double bar = t.numerator * 4.0 / t.denominator;
        *downbeat = std::floor(t.beat / bar) * bar;
      }
      return YES;
    };

    m_unit.transportStateBlock = ^BOOL(AUHostTransportStateFlags* flags,
                                       double* sample,
                                       double* cycleStart,
                                       double* cycleEnd) {
      if (flags)
      {
        *flags = self->m_transport.playing ? AUHostTransportStateMoving : AUHostTransportStateFlags(0);
      }
      if (sample)
      {
        *sample = self->m_sampleTime;
      }
      if (cycleStart)
      {
        *cycleStart = 0.0;
      }
      if (cycleEnd)
      {
        *cycleEnd = 0.0;
      }
      return YES;
    };

    if (![m_unit allocateRenderResourcesAndReturnError:&error])
    {
      throw std::runtime_error("Audio Unit failed to allocate render resources: " + describe(error));
    }

    m_render = m_unit.renderBlock;
    m_midi   = m_unit.scheduleMIDIEventBlock;
    m_pull   = ^AUAudioUnitStatus(AudioUnitRenderActionFlags*,
                                  const AudioTimeStamp*,
                                  AUAudioFrameCount frames,
                                  NSInteger,
                                  AudioBufferList* input) {
      const float* from[2] = {self->m_inL.data(), self->m_inR.data()};
      for (UInt32 i = 0; i < input->mNumberBuffers && i < 2; ++i)
      {
        AudioBuffer& b = input->mBuffers[i];
        if (b.mData == nullptr)
        {
          b.mData = const_cast<float*>(from[i]);
        }
        else
        {
          std::memcpy(b.mData, from[i], frames * sizeof(float));
        }
        b.mDataByteSize = frames * sizeof(float);
      }
      return noErr;
    };
  }

  ~AudioUnitPlugin() override
  {
    [m_unit deallocateRenderResources];
    m_unit.musicalContextBlock = nil;
    m_unit.transportStateBlock = nil;
  }

  void reset() override { [m_unit reset]; }

  std::vector<uint8_t> state() override
  {
    @autoreleasepool
    {
      NSDictionary* dict = m_unit.fullStateForDocument ?: m_unit.fullState;
      if (!dict)
      {
        return {};
      }
      NSError* error = nil;
      NSData* data = [NSPropertyListSerialization dataWithPropertyList:dict
                                                                format:NSPropertyListXMLFormat_v1_0
                                                               options:0
                                                                 error:&error];
      if (!data)
      {
        return {};
      }
      const auto* bytes = static_cast<const uint8_t*>(data.bytes);
      return {bytes, bytes + data.length};
    }
  }

  bool setState(const std::vector<uint8_t>& state) override
  {
    if (state.empty())
    {
      return false;
    }
    @autoreleasepool
    {
      NSData* data = [NSData dataWithBytes:state.data() length:state.size()];
      NSError* error = nil;
      id plist = [NSPropertyListSerialization propertyListWithData:data
                                                           options:NSPropertyListImmutable
                                                            format:nil
                                                             error:&error];
      if (![plist isKindOfClass:[NSDictionary class]])
      {
        return false;
      }
      m_unit.fullStateForDocument = plist;
      return true;
    }
  }

  int latency() override
  {
    return static_cast<int>(std::lround(m_unit.latency * m_sampleRate));
  }

protected:
  void run(float* left,
           float* right,
           int frames,
           const RawMidiEvent* events,
           std::size_t eventCount,
           int frameOffset,
           const Transport& transport) override
  {
    m_transport = transport;
    const auto n = static_cast<std::size_t>(frames);

    if (m_midi && events && eventCount > 0)
    {
      for (std::size_t i = 0; i < eventCount; ++i)
      {
        const RawMidiEvent& e = events[i];
        if (e.bytes.empty())
        {
          continue;
        }
        const int localFrame = std::clamp(e.frame - frameOffset, 0, frames - 1);
        m_midi(AUEventSampleTimeImmediate + localFrame,
               0,
               static_cast<NSInteger>(e.bytes.size()),
               e.bytes.data());
      }
    }

    if (m_inChannels == 1)
    {
      for (std::size_t i = 0; i < n; ++i)
      {
        m_inL[i] = 0.5f * (left[i] + right[i]);
      }
    }
    else if (m_inChannels >= 2)
    {
      std::copy_n(left, n, m_inL.data());
      std::copy_n(right, n, m_inR.data());
    }

    float* outs[2] = {m_outL.data(), m_outR.data()};
    BufferList buffers{};
    buffers.list.mNumberBuffers = static_cast<UInt32>(m_outChannels);
    for (int i = 0; i < m_outChannels; ++i)
    {
      AudioBuffer& b    = i == 0 ? buffers.list.mBuffers[0] : buffers.second;
      b.mNumberChannels = 1;
      b.mData           = outs[i];
      b.mDataByteSize   = static_cast<UInt32>(n * sizeof(float));
    }

    AudioUnitRenderActionFlags flags = 0;
    AudioTimeStamp stamp{};
    stamp.mSampleTime = m_sampleTime;
    stamp.mFlags      = kAudioTimeStampSampleTimeValid;
    const AUAudioUnitStatus status = m_render(&flags,
                                              &stamp,
                                              static_cast<AUAudioFrameCount>(frames),
                                              0,
                                              &buffers.list,
                                              m_pull);
    m_sampleTime += frames;

    if (status != noErr)
    {
      if (m_info.instrument)
      {
        std::fill_n(left, n, 0.0f);
        std::fill_n(right, n, 0.0f);
      }
      return;
    }

    const auto* l = static_cast<const float*>(buffers.list.mBuffers[0].mData);
    const auto* r = m_outChannels == 2 ? static_cast<const float*>(buffers.second.mData) : l;
    std::copy_n(l, n, left);
    std::copy_n(r, n, right);
  }

private:
  static int setFormat(AUAudioUnitBus* bus, double sampleRate)
  {
    for (const AVAudioChannelCount channels : {2U, 1U})
    {
      AVAudioFormat* format = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:sampleRate
                                                                             channels:channels];
      NSError* error = nil;
      if ([bus setFormat:format error:&error])
      {
        return static_cast<int>(channels);
      }
    }
    return 0;
  }

  AUAudioUnit* m_unit = nil;
  AURenderBlock m_render = nil;
  AUScheduleMIDIEventBlock m_midi = nil;
  AURenderPullInputBlock m_pull = nil;
  int m_inChannels = 0;
  int m_outChannels = 2;
  std::vector<float> m_inL, m_inR, m_outL, m_outR;
  Transport m_transport;
  double m_sampleTime = 0.0;
};

// Waits for `sem`, turning the main run loop if called on the main thread
// (an AU completion handler may be dispatched there).
bool waitSemaphore(dispatch_semaphore_t sem, double seconds)
{
  if (![NSThread isMainThread])
  {
    return dispatch_semaphore_wait(
             sem,
             dispatch_time(DISPATCH_TIME_NOW, static_cast<int64_t>(seconds * NSEC_PER_SEC)))
        == 0;
  }
  NSDate* until = [NSDate dateWithTimeIntervalSinceNow:seconds];
  while (dispatch_semaphore_wait(sem, DISPATCH_TIME_NOW) != 0)
  {
    if ([until timeIntervalSinceNow] < 0)
    {
      return false;
    }
    CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.005, true);
  }
  return true;
}

} // namespace

namespace detail {

std::vector<PluginInfo> scanAudioUnits(bool instrumentsOnly)
{
  std::vector<PluginInfo> out;
  @autoreleasepool
  {
    AVAudioUnitComponentManager* manager = [AVAudioUnitComponentManager sharedAudioUnitComponentManager];
    std::vector<OSType> types = {kAudioUnitType_MusicDevice};
    if (!instrumentsOnly)
    {
      types.push_back(kAudioUnitType_Effect);
      types.push_back(kAudioUnitType_MusicEffect);
    }

    for (const OSType type : types)
    {
      AudioComponentDescription match{type, 0, 0, 0, 0};
      for (AVAudioUnitComponent* c in [manager componentsMatchingDescription:match])
      {
        const AudioComponentDescription d = c.audioComponentDescription;
        PluginInfo info;
        info.ref = {
          Format::au,
          fourCC(d.componentType) + " " + fourCC(d.componentSubType) + " " + fourCC(d.componentManufacturer),
        };
        info.name       = utf8(c.name);
        info.vendor     = utf8(c.manufacturerName);
        info.version    = utf8(c.versionString);
        info.instrument = (type == kAudioUnitType_MusicDevice);
        out.push_back(std::move(info));
      }
    }
  }
  return out;
}

AudioPluginPtr loadAudioUnit(const PluginInfo& info, double sampleRate, int maxFrames, bool offline)
{
  const auto desc = parseRef(info.ref.id);
  if (!desc)
  {
    throw std::runtime_error("Invalid Audio Unit id: " + info.ref.id);
  }
  @autoreleasepool
  {
    __block AUAudioUnit* unit = nil;
    __block NSError* failure  = nil;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    [AUAudioUnit instantiateWithComponentDescription:*desc
                                            options:0
                                  completionHandler:^(AUAudioUnit* made, NSError* error) {
                                    unit    = made;
                                    failure = error;
                                    dispatch_semaphore_signal(done);
                                  }];
    if (!waitSemaphore(done, 30.0))
    {
      throw std::runtime_error("Audio Unit timed out while loading: " + info.name);
    }
    if (!unit)
    {
      throw std::runtime_error("Audio Unit failed to load: " + describe(failure));
    }
    return std::make_shared<AudioUnitPlugin>(info, sampleRate, maxFrames, offline, unit);
  }
}

} // namespace detail

} // namespace hkp::plugin
