#pragma once

#include <functional>

namespace hkp::plugin {

// Runs the platform UI event loop (AppKit on macOS) on the calling main thread
// while executing `serverBody` on a worker thread, so native audio plugin
// editors can render offscreen and receive events in standalone `hkp-rt`.
// On platforms without a UI loop requirement, invokes `serverBody` directly.
void runMainUiLoop(std::function<void()> serverBody);
void stopMainUiLoop();

} // namespace hkp::plugin
