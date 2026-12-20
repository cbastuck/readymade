#pragma once

// An Audio Unit instrument with a latency, which none of Apple's has. It plays a
// single full-scale sample for every note, kClickLatency seconds late, and says so.

constexpr const char* kClickInstrumentId = "aumu clik Hkpt";
constexpr double kClickLatency = 0.01;

// Makes it available in this process only. Nothing is installed.
void registerClickInstrument();
