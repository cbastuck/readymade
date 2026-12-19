#include "./websocket_client_session.h"

#include <atomic>
#include <chrono>
#include <deque>
#include <iostream>
#include <optional>
#include <string>

#include <boost/asio/connect.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <boost/asio/post.hpp>
#include <boost/asio/steady_timer.hpp>
#include <boost/asio/strand.hpp>
#include <boost/beast/core.hpp>
#include <boost/beast/websocket.hpp>

#include <yas/buffers.hpp>

#include <main_thread.h>

#include "egress.h"

namespace beast = boost::beast;
namespace http = beast::http;
namespace websocket = beast::websocket;
namespace net = boost::asio;
using tcp = net::ip::tcp;

namespace hkp {

namespace {

// What a server has to answer a goodbye. Whoever stops a connection waits this
// long at most, and it may be the thread the app is drawn on.
constexpr auto kGoodbye = std::chrono::milliseconds(500);

// Messages that may wait for a server that does not keep up.
constexpr std::size_t kMaxWaiting = 64;

struct Message
{
  std::string bytes;
  bool binary = false;
};

// What goes over the wire for a value, or nothing for one that has nothing to
// send. A ring buffer is read here, when its turn comes, rather than when it
// was handed over: that may have been on a realtime thread.
std::optional<Message> toMessage(const Data& data)
{
  if (auto ring = getRingBufferFromData(data))
  {
    if (ring->availableCount() == 0)
    {
      return std::nullopt;
    }
    ring->resyncIfNeeded();
    const auto serialised = ring->serialise();
    return Message{std::string(serialised.data.get(), serialised.size), true};
  }
  if (auto binary = getBinaryFromData(data))
  {
    return Message{std::string(binary->begin(), binary->end()), true};
  }
  if (isUndefined(data) || isNull(data))
  {
    return std::nullopt;
  }
  if (auto text = getStringFromData(data))
  {
    return Message{*text, false};
  }
  if (auto value = getJSONFromData(data))
  {
    return Message{value->dump(), false};
  }
  std::cout << "WebsocketClientSession: data type not supported: " << data.which() << std::endl;
  return std::nullopt;
}

} // namespace

// Everything below but `connected`, start(), send() and stop() happens on the
// strand.
class WebsocketClientSession::Link : public std::enable_shared_from_this<Link>
{
public:
  Link(net::io_context& ioc, const WebsocketConfig& config, const json& hello, Callback onMessage)
    : m_ioc(ioc)
    , m_strand(net::make_strand(ioc))
    , m_resolver(m_strand)
    , m_ws(m_strand)
    , m_timer(m_strand)
    , m_config(config)
    , m_onMessage(std::move(onMessage))
    , m_waiting{Data(hello.dump())}
  {
  }

  std::atomic<bool> connected{false};

  void start()
  {
    net::post(m_strand, [self = shared_from_this()]() { self->connect(); });
  }

  void send(const Data& data)
  {
    net::post(m_strand, [self = shared_from_this(), data]() {
      if (self->m_waiting.size() >= kMaxWaiting)
      {
        self->m_waiting.pop_front();
      }
      self->m_waiting.push_back(data);
      self->pump();
    });
  }

  void stop()
  {
    net::post(m_strand, [self = shared_from_this()]() { self->sayGoodbye(); });
  }

private:
  void connect()
  {
    if (m_stopping)
    {
      return;
    }
    ::hkp::egress::asyncResolve(m_resolver, m_config.host, m_config.port,
      [self = shared_from_this()](const boost::system::error_code& ec, tcp::resolver::results_type results) {
        if (self->m_stopping) return;
        if (ec) return self->fail("resolve", ec);
        net::async_connect(self->m_ws.next_layer(), results,
          [self](const boost::system::error_code& ec, const tcp::endpoint& endpoint) {
            if (self->m_stopping) return;
            if (ec) return self->fail("connect", ec);
            self->handshake(endpoint);
          });
      });
  }

  void handshake(const tcp::endpoint& endpoint)
  {
    m_ws.set_option(websocket::stream_base::timeout::suggested(beast::role_type::client));
    m_ws.set_option(websocket::stream_base::decorator([](websocket::request_type& req) {
      req.set(http::field::user_agent,
              std::string(BOOST_BEAST_VERSION_STRING) + " websocket-client-coro");
    }));
    m_ws.async_handshake(m_config.host + ':' + std::to_string(endpoint.port()), m_config.path,
      [self = shared_from_this()](const boost::system::error_code& ec) {
        if (self->m_stopping) return;
        if (ec) return self->fail("handshake", ec);
        self->connected = true;
        self->read();
        self->pump();
      });
  }

  void read()
  {
    m_ws.async_read(m_incoming, [self = shared_from_this()](const boost::system::error_code& ec, std::size_t) {
      if (self->m_stopping) return;
      if (ec) return self->fail("read", ec);
      if (self->m_onMessage)
      {
        self->m_onMessage(self->m_incoming, self->m_ws.got_binary());
      }
      self->m_incoming.consume(self->m_incoming.size());
      self->read();
    });
  }

  void pump()
  {
    if (!connected || m_stopping || m_writing)
    {
      return;
    }
    while (!m_waiting.empty())
    {
      auto message = toMessage(m_waiting.front());
      m_waiting.pop_front();
      if (!message)
      {
        continue;
      }
      m_writing = true;
      m_outgoing = std::move(message->bytes);
      m_ws.binary(message->binary);
      m_ws.async_write(net::buffer(m_outgoing),
        [self = shared_from_this()](const boost::system::error_code& ec, std::size_t) {
          self->m_writing = false;
          if (self->m_stopping) return;
          if (ec) return self->fail("write", ec);
          self->pump();
        });
      return;
    }
  }

  void sayGoodbye()
  {
    m_stopping = true;
    if (!connected.exchange(false))
    {
      return end();
    }
    m_timer.expires_after(kGoodbye);
    m_timer.async_wait([self = shared_from_this()](const boost::system::error_code&) { self->end(); });
    m_ws.async_close(websocket::close_code::normal,
                     [self = shared_from_this()](const boost::system::error_code&) { self->end(); });
  }

  void fail(const char* where, const boost::system::error_code& ec)
  {
    std::cerr << "WebsocketClientSession (" << m_config.toString() << ") " << where << ": "
              << ec.message() << std::endl;
    connected = false;
    end();
  }

  // Ends the thread as well, whatever is still under way: a name being looked
  // up cannot be called off.
  void end()
  {
    m_stopping = true;
    boost::system::error_code ignored;
    m_ws.next_layer().close(ignored);
    m_ioc.stop();
  }

  net::io_context& m_ioc;
  net::strand<net::io_context::executor_type> m_strand;
  tcp::resolver m_resolver;
  websocket::stream<tcp::socket> m_ws;
  net::steady_timer m_timer;
  const WebsocketConfig m_config;
  const Callback m_onMessage;

  beast::flat_buffer m_incoming;
  std::deque<Data> m_waiting;
  std::string m_outgoing;
  bool m_writing = false;
  bool m_stopping = false;
};

WebsocketClientSession::WebsocketClientSession(const WebsocketConfig& config, const json& hello,
                                               Callback onMessage)
  : m_link(std::make_shared<Link>(m_ioc, config, hello, std::move(onMessage)))
{
  m_link->start();
  m_thread = std::thread([this]() { run(); });
}

WebsocketClientSession::~WebsocketClientSession()
{
  stop();
}

bool WebsocketClientSession::isConnected() const
{
  return m_link->connected;
}

void WebsocketClientSession::send(const Data& data)
{
  m_link->send(data);
}

void WebsocketClientSession::stop()
{
  if (m_thread.joinable())
  {
    m_link->stop();
    main_thread::join(m_thread);
  }
}

void WebsocketClientSession::run()
{
  try
  {
    m_ioc.run();
  }
  catch (const std::exception& e)
  {
    // From a service after the one that owns this connection.
    std::cerr << "WebsocketClientSession: " << e.what() << std::endl;
    // Nothing is under way any more, which has stopped the loop.
    m_link->stop();
    m_ioc.restart();
    m_ioc.run();
  }
  m_link->connected = false;
}

}
