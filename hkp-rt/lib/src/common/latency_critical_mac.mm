#import <Foundation/Foundation.h>

namespace hkp {

void* beginLatencyCriticalActivity(const char* reason)
{
  @autoreleasepool
  {
    // The variant that lets an unattended machine go to sleep: the plain one
    // would keep it awake for as long as a board is open.
    const NSActivityOptions options =
      NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical;
    id<NSObject> activity = [[NSProcessInfo processInfo] beginActivityWithOptions:options
                                                                          reason:@(reason)];
    return const_cast<void*>(CFBridgingRetain(activity));
  }
}

void endLatencyCriticalActivity(void* activity)
{
  if (!activity)
  {
    return;
  }
  @autoreleasepool
  {
    [[NSProcessInfo processInfo] endActivity:CFBridgingRelease(activity)];
  }
}

} // namespace hkp
