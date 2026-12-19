#pragma once

#include <functional>

// Work that only the process's main thread may do, asked for from another one.
//
// A plugin's editor is AppKit, which lives on the main thread. An app embedding
// this runtime also configures and stops services there, and stopping one waits
// for the threads it runs. A thread that waits for the main thread while the
// main thread waits for it never gets its turn, and the app is frozen — so such
// a wait has to be able to end without the work having been done:
//
//   if (!main_thread::run([shared]() { … })) { /* not done; say so */ }
//
//   main_thread::Blocked blocked;   // whoever waits is let go
//   thread.join();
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
