// Audio Units through AUAudioUnit, hosting both v3 (app extensions) and v2
// (system-bridged components), plus offscreen AppKit editor hosting, frame
// capture, input injection, and parameter tree access for remote control.

#include "./audio_plugin.h"

#include "../common/main_thread.h"

#import <AVFAudio/AVFAudio.h>
#import <AppKit/AppKit.h>
#import <AudioToolbox/AUAudioUnitImplementation.h>
#import <AudioToolbox/AUCocoaUIView.h>
#import <AudioToolbox/AudioToolbox.h>
#import <CoreAudioKit/CoreAudioKit.h>
#import <Foundation/Foundation.h>

#include <objc/runtime.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <functional>
#include <memory>
#include <stdexcept>
#include <thread>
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

// main_thread::run and main_thread::post for AppKit work, which expects an
// autorelease pool around it.
bool runOnMain(std::function<void()> work)
{
  return main_thread::run([work = std::move(work)]() {
    @autoreleasepool
    {
      work();
    }
  });
}

void postToMain(std::function<void()> work)
{
  main_thread::post([work = std::move(work)]() {
    @autoreleasepool
    {
      work();
    }
  });
}

// Ensures NSApplication is initialized so AppKit windows, views, and events
// work even inside a headless daemon or Catch2 test runner.
void ensureAppKitInitialized()
{
  if (NSApp == nil)
  {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    [NSApp finishLaunching];
  }
}

// Pumps pending AppKit events briefly when running outside an active [NSApp run]
// loop (e.g. unit tests) so posted events actually reach views/controls.
void pumpEventsIfNotRunning(double seconds = 0.01)
{
  if (![NSThread isMainThread])
  {
    return;
  }
  CFRunLoopRunInMode(kCFRunLoopDefaultMode, seconds, true);
  if (![NSApp isRunning])
  {
    NSDate* until = [NSDate dateWithTimeIntervalSinceNow:seconds];
    for (;;)
    {
      NSEvent* ev = [NSApp nextEventMatchingMask:NSEventMaskAny
                                       untilDate:until
                                          inMode:NSDefaultRunLoopMode
                                         dequeue:YES];
      if (!ev)
      {
        break;
      }
      [NSApp sendEvent:ev];
      until = [NSDate distantPast];
    }
    [NSApp updateWindows];
  }
}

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

// A version 2 AU's custom Cocoa UI view via kAudioUnitProperty_CocoaUI.
// Adapted from Beatblocs' plugin_au.mm.
NSView* cocoaView(AudioUnit unit, NSSize size)
{
  UInt32 bytes = 0;
  Boolean writable = false;
  if (AudioUnitGetPropertyInfo(unit, kAudioUnitProperty_CocoaUI, kAudioUnitScope_Global, 0, &bytes, &writable) != noErr
      || bytes < sizeof(AudioUnitCocoaViewInfo))
  {
    return nil;
  }
  std::vector<uint8_t> buffer(bytes);
  auto* info = reinterpret_cast<AudioUnitCocoaViewInfo*>(buffer.data());
  if (AudioUnitGetProperty(unit, kAudioUnitProperty_CocoaUI, kAudioUnitScope_Global, 0, info, &bytes) != noErr)
  {
    return nil;
  }
  NSURL* location = (__bridge_transfer NSURL*)info->mCocoaAUViewBundleLocation;
  const auto names = (bytes - sizeof(CFURLRef)) / sizeof(CFStringRef);
  NSString* name = names > 0 ? (__bridge_transfer NSString*)info->mCocoaAUViewClass[0] : nil;
  for (std::size_t i = 1; i < names; ++i)
  {
    CFRelease(info->mCocoaAUViewClass[i]);
  }
  Class factory = name ? [[NSBundle bundleWithURL:location] classNamed:name] : nil;
  if (!factory || ![factory conformsToProtocol:@protocol(AUCocoaUIBase)])
  {
    return nil;
  }
  id<AUCocoaUIBase> made = [[factory alloc] init];
  return [made uiViewForAudioUnit:unit withSize:size];
}

// Cached AUv3 view controller per AUAudioUnit instance (some AUv3s only return
// a view controller once).
const char kCachedControllerKey = 0;

NSEventModifierFlags toModifierFlags(const UiInputEvent& ev)
{
  NSEventModifierFlags flags = 0;
  if (ev.shift) flags |= NSEventModifierFlagShift;
  if (ev.alt)   flags |= NSEventModifierFlagOption;
  if (ev.ctrl)  flags |= NSEventModifierFlagControl;
  if (ev.meta)  flags |= NSEventModifierFlagCommand;
  return flags;
}

// What an editor has on screen. Shared with the work sent to the main thread,
// which may outlive the editor that asked for it. The AppKit objects are
// touched on the main thread only; the atomics say the rest to other threads.
struct EditorSurface
{
  // Declared first so it goes last: a view of a version 2 AU refers to the unit
  // without keeping it.
  AUAudioUnit* unit = nil;
  NSWindow* window = nil;
  NSView* view = nil;
  NSViewController* controller = nil;
  std::atomic<bool> open{false};
  std::atomic<int> width{0};
  std::atomic<int> height{0};
  std::atomic<NSInteger> windowNumber{0};
};

// Offscreen-hosted macOS Audio Unit editor window: renders snapshots via
// cacheDisplayInRect (no Screen Recording permission required) and injects
// AppKit pointer/scroll/keyboard events via [NSApp postEvent:].
class AudioUnitRemoteEditor final : public RemotePluginEditor
{
public:
  // Made on the main thread, where its window is.
  explicit AudioUnitRemoteEditor(AUAudioUnit* unit)
    : m_surface(std::make_shared<EditorSurface>())
  {
    m_surface->unit = unit;
    open();
  }

  ~AudioUnitRemoteEditor() override
  {
    close();
  }

  bool isOpen() const override
  {
    return m_surface->open.load(std::memory_order_acquire);
  }

  std::pair<int, int> size() const override
  {
    return {
      m_surface->width.load(std::memory_order_acquire),
      m_surface->height.load(std::memory_order_acquire),
    };
  }

  std::optional<UiFrame> captureFrame(const std::string& format, float quality) override
  {
    if (!isOpen())
    {
      return std::nullopt;
    }

    struct Capture
    {
      NSBitmapImageRep* rep = nil;
      int width = 0;
      int height = 0;
    };
    auto capture = std::make_shared<Capture>();
    const bool captured = runOnMain([surface = m_surface, capture]() {
      if (!surface->window || !surface->view)
      {
        return;
      }

      pumpEventsIfNotRunning(0.002);

      // Sync window size if an AUv2 view resized itself (e.g. plugin zoom button).
      NSSize viewSize = surface->view.frame.size;
      if (viewSize.width >= 1 && viewSize.height >= 1)
      {
        const NSSize winSize = surface->window.contentView.bounds.size;
        if (std::fabs(viewSize.width - winSize.width) >= 1.0
            || std::fabs(viewSize.height - winSize.height) >= 1.0)
        {
          [surface->window setContentSize:viewSize];
          surface->view.frame = NSMakeRect(0, 0, viewSize.width, viewSize.height);
          surface->width.store(static_cast<int>(std::lround(viewSize.width)), std::memory_order_release);
          surface->height.store(static_cast<int>(std::lround(viewSize.height)), std::memory_order_release);
        }
      }

      NSView* target = surface->window.contentView;
      [target layoutSubtreeIfNeeded];
      const NSRect bounds = target.bounds;
      if (bounds.size.width < 1 || bounds.size.height < 1)
      {
        return;
      }

      NSBitmapImageRep* rep = [target bitmapImageRepForCachingDisplayInRect:bounds];
      if (!rep)
      {
        return;
      }
      // Clear to opaque dark background so transparent regions look clean in JPEG.
      [NSGraphicsContext saveGraphicsState];
      NSGraphicsContext* ctx = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
      if (ctx)
      {
        [NSGraphicsContext setCurrentContext:ctx];
        [[NSColor windowBackgroundColor] setFill];
        NSRectFill(bounds);
      }
      [NSGraphicsContext restoreGraphicsState];

      [target cacheDisplayInRect:bounds toBitmapImageRep:rep];
      capture->rep = rep;
      capture->width = static_cast<int>(std::lround(bounds.size.width));
      capture->height = static_cast<int>(std::lround(bounds.size.height));
    });

    // Not captured when the main thread had no turn to give: it is waiting for
    // this thread, or one like it.
    if (!captured || !capture->rep)
    {
      return std::nullopt;
    }

    // Encode JPEG/PNG off the main thread so UI compression never stalls AppKit
    // or WKWebView rendering.
    @autoreleasepool
    {
      const bool wantPng = (format == "png");
      NSData* encoded = nil;
      if (wantPng)
      {
        encoded = [capture->rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
      }
      else
      {
        const float q = std::clamp(quality, 0.1f, 1.0f);
        encoded = [capture->rep representationUsingType:NSBitmapImageFileTypeJPEG
                                            properties:@{NSImageCompressionFactor: @(q)}];
      }
      if (!encoded || encoded.length == 0)
      {
        return std::nullopt;
      }

      UiFrame frame;
      frame.width = capture->width;
      frame.height = capture->height;
      frame.contentType = wantPng ? "image/png" : "image/jpeg";
      const auto* bytes = static_cast<const uint8_t*>(encoded.bytes);
      frame.bytes.assign(bytes, bytes + encoded.length);
      return frame;
    }
  }

  bool sendInput(const UiInputEvent& ev) override
  {
    if (!isOpen())
    {
      return false;
    }

    const int h = m_surface->height.load(std::memory_order_acquire);
    const NSInteger winNum = m_surface->windowNumber.load(std::memory_order_acquire);
    if (h <= 0 || winNum <= 0)
    {
      return false;
    }

    const auto toWindowPoint = [h](double x, double y) -> NSPoint {
      return NSMakePoint(x, static_cast<double>(h) - y);
    };

    const NSEventModifierFlags mods = toModifierFlags(ev);
    const NSTimeInterval ts = NSProcessInfo.processInfo.systemUptime;

    // Note: [NSApp postEvent:atStart:NO] is thread-safe in AppKit and wakes up
    // modal tracking loops (e.g. NSSlider / NSButton mouseDown tracking) without
    // holding up the HTTP thread for as long as the tracking lasts.
    auto postMouse = [&](NSEventType type, double x, double y, int clicks, float pressure) {
      const NSInteger evNum = ++m_eventNumber;
      NSEvent* e = [NSEvent mouseEventWithType:type
                                      location:toWindowPoint(x, y)
                                 modifierFlags:mods
                                     timestamp:ts
                                  windowNumber:winNum
                                       context:nil
                                   eventNumber:evNum
                                    clickCount:clicks
                                      pressure:pressure];
      if (e)
      {
        [NSApp postEvent:e atStart:NO];
      }
    };

    if (ev.type == "mouseDown")
    {
      const bool right = (ev.button == 2);
      m_buttonDown.store(right ? 2 : 1, std::memory_order_release);
      postMouse(right ? NSEventTypeRightMouseDown : NSEventTypeLeftMouseDown,
                ev.x, ev.y, std::max(1, ev.clickCount), 1.0f);
    }
    else if (ev.type == "mouseUp")
    {
      const bool right = (ev.button == 2) || (m_buttonDown.load(std::memory_order_acquire) == 2);
      m_buttonDown.store(0, std::memory_order_release);
      postMouse(right ? NSEventTypeRightMouseUp : NSEventTypeLeftMouseUp,
                ev.x, ev.y, std::max(1, ev.clickCount), 0.0f);
    }
    else if (ev.type == "mouseMove")
    {
      const int down = m_buttonDown.load(std::memory_order_acquire);
      const NSEventType type = down == 1 ? NSEventTypeLeftMouseDragged
                             : down == 2 ? NSEventTypeRightMouseDragged
                                         : NSEventTypeMouseMoved;
      postMouse(type, ev.x, ev.y, 0, down > 0 ? 1.0f : 0.0f);
    }
    else if (ev.type == "click" || ev.type == "doubleClick")
    {
      const int clicks = (ev.type == "doubleClick") ? 2 : std::max(1, ev.clickCount);
      postMouse(NSEventTypeLeftMouseDown, ev.x, ev.y, clicks, 1.0f);
      postMouse(NSEventTypeLeftMouseUp, ev.x, ev.y, clicks, 0.0f);
    }
    else if (ev.type == "rightClick")
    {
      postMouse(NSEventTypeRightMouseDown, ev.x, ev.y, 1, 1.0f);
      postMouse(NSEventTypeRightMouseUp, ev.x, ev.y, 1, 0.0f);
    }
    else if (ev.type == "drag")
    {
      postMouse(NSEventTypeLeftMouseDown, ev.x, ev.y, 1, 1.0f);
      constexpr int steps = 6;
      for (int s = 1; s <= steps; ++s)
      {
        const double t = static_cast<double>(s) / steps;
        postMouse(NSEventTypeLeftMouseDragged,
                  ev.x + (ev.x2 - ev.x) * t,
                  ev.y + (ev.y2 - ev.y) * t,
                  0, 1.0f);
      }
      postMouse(NSEventTypeLeftMouseUp, ev.x2, ev.y2, 1, 0.0f);
    }
    else if (ev.type == "scroll")
    {
      CGEventRef cg = CGEventCreateScrollWheelEvent(
        nullptr,
        kCGScrollEventUnitPixel,
        2,
        static_cast<int32_t>(std::lround(-ev.deltaY)),
        static_cast<int32_t>(std::lround(-ev.deltaX)));
      if (cg)
      {
        NSEvent* e = [NSEvent eventWithCGEvent:cg];
        CFRelease(cg);
        if (e)
        {
          // Dispatch directly to the hit-tested view on main thread.
          const NSPoint pt = toWindowPoint(ev.x, ev.y);
          postToMain([surface = m_surface, pt, e]() {
            if (surface->window && surface->window.contentView)
            {
              NSView* hit = [surface->window.contentView hitTest:pt];
              if (hit)
              {
                [hit scrollWheel:e];
              }
            }
          });
        }
      }
    }
    else if (ev.type == "keyDown" || ev.type == "keyUp")
    {
      NSString* chars = [NSString stringWithUTF8String:ev.key.c_str()] ?: @"";
      NSEvent* e = [NSEvent keyEventWithType:(ev.type == "keyDown" ? NSEventTypeKeyDown : NSEventTypeKeyUp)
                                    location:NSZeroPoint
                               modifierFlags:mods
                                   timestamp:ts
                                windowNumber:winNum
                                     context:nil
                                  characters:chars
                 charactersIgnoringModifiers:chars
                                   isARepeat:NO
                                     keyCode:ev.keyCode];
      if (e)
      {
        [NSApp postEvent:e atStart:NO];
      }
    }
    else
    {
      return false;
    }

    // In unit tests (no [NSApp run] loop on thread 0), pump posted events inline.
    if ([NSThread isMainThread])
    {
      pumpEventsIfNotRunning(0.01);
    }
    return true;
  }

  // Closed for callers at once, and taken off the screen when the main thread
  // gets to it. Nobody waits for that: whoever closes an editor may hold what
  // the main thread is waiting for.
  void close() override
  {
    if (!m_surface->open.exchange(false, std::memory_order_acq_rel))
    {
      return;
    }
    m_surface->windowNumber.store(0, std::memory_order_release);
    postToMain([surface = m_surface]() {
      if (surface->view)
      {
        [surface->view removeFromSuperview];
        surface->view = nil;
      }
      surface->controller = nil;
      if (surface->window)
      {
        [surface->window orderOut:nil];
        [surface->window close];
        surface->window = nil;
      }
    });
  }

private:
  void open()
  {
    EditorSurface& surface = *m_surface;
    ensureAppKitInitialized();

    NSView* view = nil;
    NSViewController* controller = nil;
    NSSize initialSize = NSMakeSize(480, 320);

    if ([surface.unit isKindOfClass:[AUAudioUnitV2Bridge class]])
    {
      AudioUnit au = static_cast<AUAudioUnitV2Bridge*>(surface.unit).audioUnit;
      view = cocoaView(au, initialSize);
      if (!view)
      {
        if (@available(macOS 11.0, *))
        {
          view = [[AUGenericView alloc] initWithAudioUnit:au
                                             displayFlags:AUViewTitleDisplayFlag | AUViewPropertiesDisplayFlag | AUViewParametersDisplayFlag];
        }
      }
    }
    else
    {
      __block NSViewController* fetched = nil;
      dispatch_semaphore_t done = dispatch_semaphore_create(0);
      AUAudioUnit* unit = surface.unit;
      [surface.unit requestViewControllerWithCompletionHandler:^(AUViewControllerBase* vc) {
        fetched = vc;
        dispatch_semaphore_signal(done);
      }];
      if (waitSemaphore(done, 10.0))
      {
        if (fetched)
        {
          objc_setAssociatedObject(unit, &kCachedControllerKey, fetched, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        }
        else
        {
          fetched = objc_getAssociatedObject(unit, &kCachedControllerKey);
        }
        controller = fetched;
        view = controller.view;
      }
    }

    if (!view)
    {
      NSTextField* label = [NSTextField labelWithString:@"This Audio Unit provides no custom UI."];
      label.alignment = NSTextAlignmentCenter;
      view = label;
      initialSize = NSMakeSize(360, 80);
    }

    NSSize size = controller ? controller.preferredContentSize : NSZeroSize;
    if (size.width < 1 || size.height < 1)
    {
      size = view.frame.size;
    }
    if (size.width < 1 || size.height < 1)
    {
      size = view.fittingSize;
    }
    if (size.width < 1 || size.height < 1)
    {
      size = initialSize;
    }

    // Position off-screen so the backing store & CALayer tree stay active
    // without showing a window on the host's display or stealing focus.
    const NSRect frame = NSMakeRect(-16000, -16000, size.width, size.height);
    surface.window = [[NSWindow alloc] initWithContentRect:frame
                                                 styleMask:NSWindowStyleMaskBorderless
                                                   backing:NSBackingStoreBuffered
                                                     defer:NO];
    surface.window.releasedWhenClosed = NO;
    surface.window.opaque = YES;
    surface.window.backgroundColor = [NSColor windowBackgroundColor];
    surface.window.ignoresMouseEvents = NO;
    surface.window.collectionBehavior = NSWindowCollectionBehaviorTransient | NSWindowCollectionBehaviorIgnoresCycle;

    view.frame = NSMakeRect(0, 0, size.width, size.height);
    view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [surface.window.contentView addSubview:view];
    [surface.window orderBack:nil];
    [surface.window.contentView layoutSubtreeIfNeeded];

    surface.controller = controller;
    surface.view = view;
    surface.width.store(static_cast<int>(std::lround(size.width)), std::memory_order_release);
    surface.height.store(static_cast<int>(std::lround(size.height)), std::memory_order_release);
    surface.windowNumber.store(surface.window.windowNumber, std::memory_order_release);
    surface.open.store(true, std::memory_order_release);
    pumpEventsIfNotRunning(0.01);
  }

  std::shared_ptr<EditorSurface> m_surface;
  std::atomic<int> m_buttonDown{0};
  std::atomic<NSInteger> m_eventNumber{1};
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
    closeEditor();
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

  std::vector<ParameterInfo> parameters() override
  {
    std::vector<ParameterInfo> out;
    @autoreleasepool
    {
      AUParameterTree* tree = m_unit.parameterTree;
      if (!tree)
      {
        return out;
      }
      for (AUParameter* param in tree.allParameters)
      {
        ParameterInfo info;
        info.address    = param.address;
        info.identifier = utf8(param.identifier);
        info.name       = utf8(param.displayName);
        info.value      = param.value;
        info.minValue   = param.minValue;
        info.maxValue   = param.maxValue;
        info.unit       = utf8(param.unitName);
        if (param.valueStrings)
        {
          for (NSString* s in param.valueStrings)
          {
            info.valueStrings.push_back(utf8(s));
          }
        }
        out.push_back(std::move(info));
      }
    }
    return out;
  }

  bool setParameter(uint64_t address, float value) override
  {
    @autoreleasepool
    {
      AUParameterTree* tree = m_unit.parameterTree;
      if (!tree)
      {
        return false;
      }
      AUParameter* param = [tree parameterWithAddress:static_cast<AUParameterAddress>(address)];
      if (!param)
      {
        return false;
      }
      const float clamped = std::clamp(value, param.minValue, param.maxValue);
      param.value = clamped;
      return true;
    }
  }

  bool hasEditor() override { return true; }

  // Null when the main thread had no turn to give, or is opening it already.
  std::shared_ptr<RemotePluginEditor> openEditor() override
  {
    auto opened = std::make_shared<std::shared_ptr<AudioUnitRemoteEditor>>();
    const bool ran = runOnMain([slot = m_editor, unit = m_unit, opened]() {
      if (slot->editor && slot->editor->isOpen())
      {
        *opened = slot->editor;
        return;
      }
      // Waiting for a version 3 AU's view turns the run loop, so another caller
      // can arrive here before the first is done, and so can a close.
      if (slot->opening)
      {
        return;
      }
      slot->opening = true;
      const auto closes = slot->closes;
      auto made = std::make_shared<AudioUnitRemoteEditor>(unit);
      slot->opening = false;
      if (slot->closes != closes)
      {
        made->close();
        return;
      }
      slot->editor = made;
      *opened = std::move(made);
    });
    return ran ? *opened : nullptr;
  }

  // Never waits for the main thread: a plugin is let go of by whoever replaces
  // it, under the lock that the main thread may be waiting for.
  void closeEditor() override
  {
    postToMain([slot = m_editor]() {
      ++slot->closes;
      if (auto editor = std::move(slot->editor))
      {
        editor->close();
      }
    });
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

  // The editor, if one is open. Touched on the main thread only, and shared
  // with the work sent there, which may outlive the plugin.
  struct EditorSlot
  {
    std::shared_ptr<AudioUnitRemoteEditor> editor;
    bool opening = false;
    unsigned int closes = 0;
  };
  std::shared_ptr<EditorSlot> m_editor = std::make_shared<EditorSlot>();
};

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

void runMacMainUiLoop(std::function<void()> serverBody)
{
  @autoreleasepool
  {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    [NSApp finishLaunching];

    std::thread serverThread([body = std::move(serverBody)]() {
      if (body)
      {
        body();
      }
      stopMacMainUiLoop();
    });

    [NSApp run];

    if (serverThread.joinable())
    {
      serverThread.join();
    }
  }
}

void stopMacMainUiLoop()
{
  dispatch_async(dispatch_get_main_queue(), ^{
    if (NSApp)
    {
      [NSApp stop:nil];
      // Post a no-op event so [NSApp run] wakes up immediately and returns.
      NSEvent* wake = [NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                         location:NSZeroPoint
                                    modifierFlags:0
                                        timestamp:0
                                     windowNumber:0
                                          context:nil
                                          subtype:0
                                            data1:0
                                            data2:0];
      if (wake)
      {
        [NSApp postEvent:wake atStart:YES];
      }
    }
  });
}

} // namespace detail

} // namespace hkp::plugin
