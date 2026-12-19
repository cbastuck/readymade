#pragma once

#include <functional>
#include <thread>

// Work that only the process's main thread may do, asked for from another one.
//
// Some of what a platform offers may be used on the main thread only. An app
// embedding this runtime also configures and stops services there, and stopping
// one waits for the threads it runs. A thread that waits for the main thread
// while the main thread waits for it never gets its turn, and the app is frozen
// — so such a wait has to be able to end without the work having been done:
//
//   if (!main_thread::run([shared]() { … })) { /* not done; say so */ }
//
//   main_thread::join(thread);      // whoever waits is let go
//
// All of this needs a main thread that takes such work, which an app's event
// loop does. A process without one of its own gets it from serve().
//
// On a platform without a main queue there is nothing to hop to, and work runs
// where it is asked for.
namespace hkp::main_thread {

bool isCurrent();

// Runs `work` on the main thread and waits for it. Answers false when the main
// thread became blocked on other threads first: `work` was then skipped, or is
// still to finish without anyone waiting. It must therefore own what it uses —
// nothing captured by reference, and no `this` that may be gone.
bool run(std::function<void()> work);

// Runs `work` on the main thread without waiting: at once when called there,
// and otherwise in its turn. The same rule holds for what it uses.
void post(std::function<void()> work);

// Runs `body` on a thread of its own while the calling thread, which has to be
// the main one, takes the work asked of it. Returns when `body` has. For a
// process that has no event loop: an app has its own and never calls this.
// Where there is no main queue, and on iOS, `body` runs where it is called.
void serve(std::function<void()> body);

// Waits for `thread` to end, if it was ever started, and lets go of whoever
// waits for the main thread meanwhile. How every thread of this runtime is
// joined: what a thread runs may need the main thread, whoever owns it.
void join(std::thread& thread);

// What join() holds, for a wait of another kind.
//
// Held by the main thread for as long as it waits for other threads. Everyone
// waiting in run() is let go, and later callers are turned away at once. Held
// on any other thread it does nothing: the main thread is free to serve them.
class Blocked
{
public:
  Blocked();
  ~Blocked();
  Blocked(const Blocked&) = delete;
  Blocked& operator=(const Blocked&) = delete;

private:
  bool m_active;
};

} // namespace hkp::main_thread
