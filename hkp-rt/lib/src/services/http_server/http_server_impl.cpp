#include "./http_server_impl.h"

#include "./http_listener.h"
#include "./http_session.h"

#include "../../common/main_thread.h"

namespace net = boost::asio;
namespace beast = boost::beast;
namespace http = beast::http;

namespace hkp {

 void HttpServerImpl::resetOnSessionOpenedCallback()
{
  m_onSessionOpenedCallback = nullptr;
}

void HttpServerImpl::setOnSessionOpenedCallback(std::function<void(std::shared_ptr<Session>, const std::string&, const std::string&)> callback)
{
  m_onSessionOpenedCallback = callback;
}

namespace {
constexpr std::size_t kHttpWorkerThreads = 4;
}

void HttpServerImpl::joinThreads()
{
  // A request being answered may need the main thread — a plugin's editor does
  // — which is where an app stops a service. It is let go rather than waited
  // for, since it would be waiting for this.
  main_thread::Blocked blocked;
  for (auto& t : m_threads)
  {
    if (t.joinable())
    {
      t.join();
    }
  }
  m_threads.clear();
}

unsigned short HttpServerImpl::start()
{
  // A previous run has to be fully unwound before this one is set up: the io
  // context is reused, and moving onto a thread that is still joinable
  // terminates the process.
  if (!m_threads.empty())
  {
    m_work_guard.reset();
    m_ioc.stop();
    joinThreads();
  }

  // Both of these belong to the thread that owns the context rather than to the
  // one that runs it. restart() clears the stopped flag a previous stop() set,
  // and the work guard is what keeps run() from returning before there is
  // anything to do; leaving either to the io thread races every stop() that
  // follows — one arriving before the thread was scheduled resets a guard that
  // is not there yet and stops a context the thread then restarts, and run()
  // never returns.
  m_ioc.restart();
  m_work_guard = std::make_shared<net::executor_work_guard<net::io_context::executor_type>>(net::make_work_guard(m_ioc));

  std::cout << "HttpServerImpl::start() Starting HTTP server on port: "
            << (m_port == 0 ? std::string("0 (any free port)") : std::to_string(m_port))
            << std::endl;
  auto address = net::ip::make_address("0.0.0.0");
  m_listener = std::make_shared<Listener>(*this, tcp::endpoint{address, m_port});

  // Port 0 asks the OS for any free port, so the port we are actually listening
  // on is only known once the acceptor is bound. Keep it: everything downstream
  // — the log line, getState, the published url — reads back through port(),
  // and would otherwise keep reporting the 0 that was requested rather than the
  // port a client has to connect to.
  const auto boundPort = m_listener->start();
  if (boundPort == 0)
  {
    // Nothing is listening — a requested port that is taken is the usual
    // reason. Unwind what was prepared above so a later start() is a clean
    // attempt, and leave the requested port in place: it is what was asked
    // for, and a caller reporting the failure has nothing else to name.
    std::cerr << "HttpServerImpl::start() Failed to bind port: " << m_port << std::endl;
    stop();
    return 0;
  }

  m_port = boundPort;

  // Last, so that nothing above it can fail with a thread already running: the
  // context is prepared and the acceptor is bound, and all that is left is to
  // run it. Multiple worker threads let concurrent requests (e.g. /render audio
  // blocks and /ui/frame captures) run without head-of-line blocking each other;
  // each Session owns its own strand.
  m_threads.reserve(kHttpWorkerThreads);
  for (std::size_t i = 0; i < kHttpWorkerThreads; ++i)
  {
    m_threads.emplace_back([this]() {
      try
      {
        m_ioc.run();
      }
      catch (const std::exception& e)
      {
        std::cerr << "HTTP server thread exception: " << e.what() << std::endl;
      }
    });
  }

  std::cout << "HttpServerImpl::start() Listening on port: " << m_port << std::endl;
  return m_port;
}

bool HttpServerImpl::startMounted()
{
  // The same unwinding start() does, and for the same reasons.
  if (!m_threads.empty())
  {
    m_work_guard.reset();
    m_ioc.stop();
    joinThreads();
  }
  m_ioc.restart();
  m_work_guard = std::make_shared<net::executor_work_guard<net::io_context::executor_type>>(net::make_work_guard(m_ioc));
  m_mounted = true;
  m_threads.reserve(kHttpWorkerThreads);
  for (std::size_t i = 0; i < kHttpWorkerThreads; ++i)
  {
    m_threads.emplace_back([this]() {
      try
      {
        m_ioc.run();
      }
      catch (const std::exception& e)
      {
        std::cerr << "HTTP server thread exception: " << e.what() << std::endl;
      }
    });
  }
  return true;
}

void HttpServerImpl::adopt(MountedConnection connection)
{
  if (!m_mounted)
  {
    return;
  }
  // The socket came from the runtime server's io context; this endpoint runs
  // its sessions on its own, so the connection is moved across.
  boost::system::error_code ec;
  const auto protocol = connection.socket.local_endpoint(ec).protocol();
  if (ec)
  {
    return;
  }
  const auto native = connection.socket.release(ec);
  if (ec)
  {
    return;
  }
  tcp::socket socket(net::make_strand(m_ioc));
  socket.assign(protocol, native, ec);
  if (ec)
  {
    return;
  }
  auto session = std::make_shared<Session>(*this, std::move(socket));
  session->adoptMounted(connection.prefetched, connection.mountPath);
  net::post(m_ioc, [session]() { session->run(); });
}

bool HttpServerImpl::stop()
{
  // Stopping is idempotent. The destructor calls it unconditionally, and a
  // bypass toggle may already have stopped the server — this call would then be
  // the second, dereferencing the listener the first one reset. It is also the
  // state a server that never started is in, since it starts out bypassed.
  if (!m_listener && m_threads.empty())
  {
    return false;
  }

  m_mounted = false;
  std::cout << "HttpServerImpl::stop() Stopping HTTP server on port: " << m_port << std::endl;
  {
    std::lock_guard<std::mutex> lock(m_sessionsMutex);
    for (auto & session : m_sessions)
    {
      session.reset();
    }
  }
  m_work_guard.reset();
  if (m_listener)
  {
    m_listener->stop(); // Stop accepting new connections
    m_listener.reset();
  }
  m_ioc.stop();

  if (m_threads.empty())
  {
    return false;
  }
  joinThreads();
  return true;
}

void HttpServerImpl::processData(Data& data)
{
  std::lock_guard<std::mutex> lock(m_sessionsMutex);
  for (auto& session : m_sessions)
  {
    if (session)
    {
      session->sendDataSync(data, false, true);
    }
  }
}

void HttpServerImpl::onSessionOpened(std::shared_ptr<Session> session)
{
  // If a callback is set, just notify about the new session
  if (m_onSessionOpenedCallback)
  {
    auto path = session->getRequestPath();
    auto method = session->getRequestMethod();
    try
    {
      m_onSessionOpenedCallback(session, path, method);
    }
    catch (const std::exception& e)
    {
      std::cerr << "HttpServerImpl::onSessionOpened() Exception in callback: " << e.what() << std::endl;
    }
    return; // no need to store the session here - handler will take care of it
  }
  
  std::lock_guard<std::mutex> lock(m_sessionsMutex);
  for (auto& existingSession : m_sessions)
  {
    if (!existingSession)
    {
      existingSession = session; // Reuse an empty slot
      return;
    }
  }
  std::cout << "HttpServerImpl::onSessionOpened() No available session slots in HttpServerImpl" << std::endl;
}

void HttpServerImpl::onSessionClosed(std::shared_ptr<Session> session)
{
  // Callback-managed sessions (e.g. HttpServerSubservices) are intentionally
  // not stored in m_sessions; closing one is normal.
  if (m_onSessionOpenedCallback)
  {
    return;
  }
  std::lock_guard<std::mutex> lock(m_sessionsMutex);
  auto it = std::find(m_sessions.begin(), m_sessions.end(), session);
  if (it != m_sessions.end())
  {
    *it = nullptr; // Mark the session as closed
    return;
  }
}

}
