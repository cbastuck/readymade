#pragma once

namespace hkp {

// While one of these exists, the system treats this process as doing work
// somebody is waiting for in real time, whether or not its window is in front.
//
// macOS throttles an app that is in the background and looks idle (App Nap),
// and one that renders audio for another process does look idle: the sound comes
// out elsewhere. Its blocks then arrive late, and the other side hears gaps.
//
// This costs battery for as long as it is held, so hold it for the work that
// needs it and never for the life of the process: a board that does nothing of
// the kind is meant to be throttled. It does not keep the machine awake.
//
// Does nothing where the system has no such throttling. Any thread may create
// or destroy one, and several may be held at once.
class LatencyCritical
{
public:
  // `reason` is what the system's own tools show for it.
  explicit LatencyCritical(const char* reason);
  ~LatencyCritical();
  LatencyCritical(const LatencyCritical&) = delete;
  LatencyCritical& operator=(const LatencyCritical&) = delete;

  // How many are held in this process — for tests.
  static int heldCount() noexcept;

private:
  void* m_activity = nullptr;
};

} // namespace hkp
