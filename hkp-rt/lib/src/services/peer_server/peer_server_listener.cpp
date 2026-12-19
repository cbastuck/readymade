#include "peer_server_listener.h"

#include "main_thread.h"
#include "peer_server_session.h"

#include <iostream>

namespace beast = boost::beast;
namespace net   = boost::asio;
using tcp       = net::ip::tcp;

namespace hkp {

PeerServerListener::PeerServerListener(std::shared_ptr<PeerRegistry> registry,
                                       unsigned short port,
                                       std::string basePath)
  : m_acceptor(m_ioc)
  , m_registry(std::move(registry))
  , m_basePath(std::move(basePath))
{
  beast::error_code ec;

  auto const address = net::ip::make_address("0.0.0.0");
  tcp::endpoint endpoint{address, port};

  m_acceptor.open(endpoint.protocol(), ec);
  if (ec) { std::cerr << "PeerServerListener open: " << ec.message() << "\n"; return; }

  m_acceptor.set_option(net::socket_base::reuse_address(true), ec);
  if (ec) { std::cerr << "PeerServerListener set_option: " << ec.message() << "\n"; return; }

  m_acceptor.bind(endpoint, ec);
  if (ec) { std::cerr << "PeerServerListener bind: " << ec.message() << "\n"; return; }

  m_acceptor.listen(net::socket_base::max_listen_connections, ec);
  if (ec) { std::cerr << "PeerServerListener listen: " << ec.message() << "\n"; return; }

  m_thread = std::thread([this] { run(); });
}

PeerServerListener::PeerServerListener(std::shared_ptr<PeerRegistry> registry)
  : m_acceptor(m_ioc)
  , m_registry(std::move(registry))
{
  // Nothing accepts, so nothing else keeps the context running.
  m_work = std::make_unique<net::executor_work_guard<net::io_context::executor_type>>(
    net::make_work_guard(m_ioc));
  m_thread = std::thread([this] { m_ioc.run(); });
}

void PeerServerListener::adopt(MountedConnection connection)
{
  // The socket came from the runtime server's io context; sessions here run on
  // this one, so the connection is moved across.
  beast::error_code ec;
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
  // The mount's prefix is already off the request, so the paths a session
  // answers are the mount's own: `<mount>/id`, `<mount>/peers`.
  auto session = std::make_shared<PeerServerSession>(std::move(socket), m_registry, "");
  session->prefill(connection.prefetched);
  net::post(m_ioc, [session]() { session->run(); });
}

PeerServerListener::~PeerServerListener()
{
  stop();
}

void PeerServerListener::stop()
{
  m_work.reset();
  beast::error_code ignored;
  m_acceptor.close(ignored);
  m_ioc.stop();
  main_thread::join(m_thread);
}

unsigned short PeerServerListener::getBoundPort() const
{
  beast::error_code ec;
  const auto endpoint = m_acceptor.local_endpoint(ec);
  return ec ? 0 : endpoint.port();
}

void PeerServerListener::run()
{
  std::cout << "PeerServerListener::run() port=" << getBoundPort() << "\n";
  do_accept();
  m_ioc.run();
  std::cout << "PeerServerListener::run() stopped\n";
}

void PeerServerListener::do_accept()
{
  m_acceptor.async_accept(
    net::make_strand(m_ioc),
    beast::bind_front_handler(&PeerServerListener::on_accept, this));
}

void PeerServerListener::on_accept(beast::error_code ec, tcp::socket socket)
{
  if (ec == net::error::operation_aborted)
  {
    return;
  }

  if (!ec)
  {
    auto session = std::make_shared<PeerServerSession>(
      std::move(socket), m_registry, m_basePath);
    session->run();
  }
  else
  {
    std::cerr << "PeerServerListener::on_accept: " << ec.message() << "\n";
  }

  do_accept();
}

} // namespace hkp
