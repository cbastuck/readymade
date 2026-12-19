#include "main_thread.h"

#import <AppKit/AppKit.h>

#include <thread>
#include <utility>

namespace hkp::main_thread {

namespace {

// Ends [NSApp run]. It returns once it has handled an event, so it is given one.
void leaveLoop()
{
  dispatch_async(dispatch_get_main_queue(), ^{
    [NSApp stop:nil];
    NSEvent* wake = [NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                       location:NSZeroPoint
                                  modifierFlags:0
                                      timestamp:0
                                   windowNumber:0
                                        context:nil
                                        subtype:0
                                          data1:0
                                          data2:0];
    [NSApp postEvent:wake atStart:YES];
  });
}

} // namespace

// AppKit's loop rather than a bare run loop: it serves the main queue as well,
// and windows and the events sent to them work only inside it.
void serve(std::function<void()> body)
{
  @autoreleasepool
  {
    [NSApplication sharedApplication];
    // No Dock icon and no menu bar: this process is not an app to look at.
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    [NSApp finishLaunching];

    std::thread thread([body = std::move(body)]() {
      body();
      leaveLoop();
    });

    [NSApp run];
    thread.join();
  }
}

} // namespace hkp::main_thread
