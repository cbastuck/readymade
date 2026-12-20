#include "click_instrument.h"

#import <AVFoundation/AVFoundation.h>
#import <AudioToolbox/AudioToolbox.h>

#include <algorithm>
#include <cmath>
#include <deque>
#include <memory>

namespace {

struct ClickState
{
  std::deque<int> due; // frames from the start of the next block
  int latency = 0;
};

} // namespace

@interface HkpClickInstrument : AUAudioUnit
@end

@implementation HkpClickInstrument
{
  AUAudioUnitBusArray* _outputs;
  std::shared_ptr<ClickState> _state;
}

- (instancetype)initWithComponentDescription:(AudioComponentDescription)description
                                     options:(AudioComponentInstantiationOptions)options
                                       error:(NSError**)error
{
  self = [super initWithComponentDescription:description options:options error:error];
  if (self)
  {
    AVAudioFormat* format = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:44100 channels:2];
    AUAudioUnitBus* bus = [[AUAudioUnitBus alloc] initWithFormat:format error:error];
    _outputs = [[AUAudioUnitBusArray alloc] initWithAudioUnit:self busType:AUAudioUnitBusTypeOutput busses:@[bus]];
    _state = std::make_shared<ClickState>();
  }
  return self;
}

- (AUAudioUnitBusArray*)outputBusses
{
  return _outputs;
}

- (NSTimeInterval)latency
{
  return kClickLatency;
}

- (BOOL)allocateRenderResourcesAndReturnError:(NSError**)error
{
  if (![super allocateRenderResourcesAndReturnError:error])
  {
    return NO;
  }
  _state->due.clear();
  _state->latency = static_cast<int>(std::lround(kClickLatency * _outputs[0].format.sampleRate));
  return YES;
}

- (AUInternalRenderBlock)internalRenderBlock
{
  const auto state = _state;
  return ^AUAudioUnitStatus(AudioUnitRenderActionFlags*,
                            const AudioTimeStamp* time,
                            AUAudioFrameCount frames,
                            NSInteger,
                            AudioBufferList* output,
                            const AURenderEvent* event,
                            AURenderPullInputBlock) {
    for (; event != nullptr; event = event->head.next)
    {
      if (event->head.eventType == AURenderEventMIDI && (event->MIDI.data[0] & 0xF0) == 0x90)
      {
        const auto offset = event->head.eventSampleTime - static_cast<AUEventSampleTime>(time->mSampleTime);
        state->due.push_back(static_cast<int>(std::max<AUEventSampleTime>(0, offset)) + state->latency);
      }
    }
    for (UInt32 i = 0; i < output->mNumberBuffers; ++i)
    {
      auto* samples = static_cast<float*>(output->mBuffers[i].mData);
      std::fill_n(samples, frames, 0.0f);
      for (const int at : state->due)
      {
        if (at < static_cast<int>(frames))
        {
          samples[at] = 1.0f;
        }
      }
    }
    std::erase_if(state->due, [frames](int at) { return at < static_cast<int>(frames); });
    for (int& at : state->due)
    {
      at -= static_cast<int>(frames);
    }
    return noErr;
  };
}

@end

void registerClickInstrument()
{
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    const AudioComponentDescription description{kAudioUnitType_MusicDevice, 'clik', 'Hkpt', 0, 0};
    [AUAudioUnit registerSubclass:[HkpClickInstrument class]
           asComponentDescription:description
                             name:@"Hkpt: Click"
                          version:1];
  });
}
