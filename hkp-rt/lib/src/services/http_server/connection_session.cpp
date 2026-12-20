#include "./connection_session.h"

#include <algorithm>
#include <cctype>
#include <string_view>
#include <utility>

#include <boost/asio/ip/tcp.hpp>
#include <boost/asio/post.hpp>

namespace net = boost::asio;
namespace beast = boost::beast;
namespace websocket = beast::websocket;
using json = nlohmann::json;
using tcp = net::ip::tcp;

namespace hkp {

namespace {

constexpr std::string_view kSignOfLife = "still there?";

// How much a client may leave unread before nothing more is done for it.
constexpr std::size_t kMaxUnsentBytes = 8 * 1024 * 1024;

// The largest message of a connected client. The sound of a sampler that keeps
// its samples in it takes some megabytes.
constexpr std::size_t kMaxMessageBytes = 64 * 1024 * 1024;

// A message's type is the path its pipeline is called with, below "/".
bool isPath(const std::string& type)
{
  return !type.empty() && std::all_of(type.begin(), type.end(), [](unsigned char c) {
    return std::isalnum(c) || c == '/' || c == '-' || c == '_';
  });
}

} // namespace

ConnectionSession::ConnectionSession(std::weak_ptr<EndpointConnection> connection,
                                     beast::tcp_stream stream, Request upgrade, json headers,
                                     EndpointConnection::Times times)
  : m_connection(std::move(connection))
  , m_ws(std::move(stream))
  , m_upgrade(std::move(upgrade))
  , m_headers(std::move(headers))
  , m_times(times)
  , m_timer(m_ws.get_executor())
{
}

void ConnectionSession::start()
{
  // The request's timeout was the HTTP session's; from here on the WebSocket
  // has its own.
  beast::get_lowest_layer(m_ws).expires_never();
  beast::error_code ignored;
  // Answers are small and due now.
  beast::get_lowest_layer(m_ws).socket().set_option(tcp::no_delay(true), ignored);
  m_ws.set_option(websocket::stream_base::timeout{std::chrono::seconds(5), m_times.idle, true});
  m_ws.control_callback([this](websocket::frame_type kind, beast::string_view payload) {
    if (kind == websocket::frame_type::pong && payload == beast::string_view(kSignOfLife.data(), kSignOfLife.size())
        && m_signOfLife)
    {
      std::exchange(m_signOfLife, nullptr)();
    }
  });
  m_ws.async_accept(m_upgrade, [self = shared_from_this()](beast::error_code ec) { self->onAccepted(ec); });
}

void ConnectionSession::onAccepted(beast::error_code ec)
{
  if (ec)
  {
    return finish();
  }
  // Whoever opened the socket has to say what for.
  m_timer.expires_after(m_times.idle);
  m_timer.async_wait([weak = weak_from_this()](const boost::system::error_code& waited) {
    auto self = weak.lock();
    if (!waited && self && !self->m_claimed)
    {
      self->close(websocket::close_code::policy_error, "no connect message");
    }
  });
  read();
}

void ConnectionSession::read()
{
  m_ws.async_read(m_received, [self = shared_from_this()](beast::error_code ec, std::size_t) { self->onRead(ec); });
}

void ConnectionSession::onRead(beast::error_code ec)
{
  if (ec)
  {
    return finish();
  }
  const bool text = m_ws.got_text();
  const std::string bytes = beast::buffers_to_string(m_received.data());
  m_received.consume(m_received.size());
  if (m_over)
  {
    return; // its close is under way, and reads the rest
  }
  const json message = text ? json::parse(bytes, nullptr, false) : json();
  if (!message.is_object() || !message.contains("type") || !message["type"].is_string())
  {
    return close(websocket::close_code::bad_payload, "a message is JSON with a type");
  }
  handle(message);
}

void ConnectionSession::handle(const json& message)
{
  auto connection = m_connection.lock();
  if (!connection)
  {
    return finish();
  }
  const auto type = message["type"].get<std::string>();
  const auto text = [&message](const char* name) {
    return message.contains(name) && message[name].is_string() ? message[name].get<std::string>() : std::string();
  };
  const auto client = [&message, &text] {
    EndpointClient said{text("label"), std::nullopt};
    if (message.contains("showsUi") && message["showsUi"].is_boolean())
    {
      said.showsUi = message["showsUi"].get<bool>();
    }
    return said;
  };

  if (!m_connected)
  {
    if (type != "connect")
    {
      return close(websocket::close_code::policy_error, "the first message has to be connect");
    }
    // Nothing more is read until it is decided; see accepted().
    m_claimed = true;
    m_timer.cancel();
    return connection->claim(shared_from_this(), client(), text("key"));
  }
  if (type == "bye")
  {
    m_over = true;
    connection->ended(*this, true);
    return close(websocket::close_code::normal, "");
  }
  if (type == "label")
  {
    connection->update(*this, client());
    return read();
  }
  if (type == "connect" || !isPath(type))
  {
    return close(websocket::close_code::policy_error, "not a message for a connected client");
  }

  json body = message;
  body.erase("type");
  bool answered = false;
  const auto answer = [this, &answered](const Data& data) {
    if (!std::exchange(answered, true))
    {
      reply(data);
    }
  };
  try
  {
    connection->m_run(type, body, m_headers, answer);
  }
  catch (const std::exception& e)
  {
    answer(Data(json{{"error", e.what()}}));
  }
  // Every message has one answer: a client tells them apart by their order.
  answer(Data(json(nullptr)));

  // A client that does not take its answers gets no more of them, and its
  // messages wait. pump() goes on reading.
  std::size_t unsent = 0;
  for (const auto& frame : m_unsent)
  {
    unsent += frame.bytes.size();
  }
  m_reading = unsent <= kMaxUnsentBytes;
  if (m_reading)
  {
    read();
  }
}

void ConnectionSession::reply(const Data& answer)
{
  if (auto rb = getRingBufferFromData(answer))
  {
    BinaryData bytes;
    rb->consumeAvailable(bytes, true);
    return send({true, std::string(bytes.begin(), bytes.end())});
  }
  if (auto binary = getBinaryFromData(answer))
  {
    return send({true, std::string(binary->begin(), binary->end())});
  }
  if (auto mixed = getMixedDataFromData(answer))
  {
    return send({true, std::string(mixed->binary.begin(), mixed->binary.end())});
  }

  json message{{"type", "answer"}, {"body", nullptr}};
  if (auto value = getJSONFromData(answer))
  {
    // The envelope a response is spelled out in, see http_session.cpp.
    const bool envelope = value->is_object() && value->contains("body") && value->contains("meta")
      && (*value)["meta"].is_object() && (*value)["meta"].contains("status");
    message["body"] = envelope ? (*value)["body"] : *value;
    if (envelope)
    {
      message["status"] = (*value)["meta"]["status"];
    }
  }
  else if (auto text = getStringFromData(answer))
  {
    message["body"] = *text;
  }
  send({false, message.dump(-1, ' ', false, json::error_handler_t::replace)});
}

void ConnectionSession::send(Frame frame)
{
  if (m_closeReason || m_closing)
  {
    return;
  }
  m_unsent.push_back(std::move(frame));
  pump();
}

void ConnectionSession::pump()
{
  if (m_writing || m_closing || m_finished)
  {
    return;
  }
  if (m_closeReason)
  {
    if (m_pinging)
    {
      return; // only one of the two at a time
    }
    m_closing = true;
    m_ws.async_close(*m_closeReason, [self = shared_from_this()](beast::error_code) { self->finish(); });
    return;
  }
  if (m_unsent.empty())
  {
    return;
  }
  m_writing = true;
  m_ws.binary(m_unsent.front().binary);
  m_ws.async_write(net::buffer(m_unsent.front().bytes),
    [self = shared_from_this()](beast::error_code ec, std::size_t) {
      self->m_writing = false;
      if (ec)
      {
        return self->finish();
      }
      self->m_unsent.pop_front();
      self->pump();
      if (!self->m_reading && self->m_unsent.empty() && !self->m_over)
      {
        self->m_reading = true;
        self->read();
      }
    });
}

void ConnectionSession::accepted(const std::string& key)
{
  net::post(m_ws.get_executor(), [self = shared_from_this(), key] {
    if (self->m_over || self->m_finished)
    {
      return;
    }
    self->m_connected = true;
    self->m_ws.read_message_max(kMaxMessageBytes);
    self->send({false, json{{"type", "connected"}, {"key", key}}.dump()});
    self->read();
  });
}

void ConnectionSession::close(unsigned short code, const std::string& reason)
{
  m_over = true;
  net::post(m_ws.get_executor(), [self = shared_from_this(), code, reason] {
    if (self->m_closeReason || self->m_finished)
    {
      return;
    }
    self->m_closeReason = websocket::close_reason(static_cast<websocket::close_code>(code), reason);
    // The one being written stays, the others are for nobody.
    while (self->m_unsent.size() > (self->m_writing ? 1u : 0u))
    {
      self->m_unsent.pop_back();
    }
    self->pump();
  });
}

void ConnectionSession::drop()
{
  m_over = true;
  net::post(m_ws.get_executor(), [self = shared_from_this()] { self->finish(); });
}

void ConnectionSession::askForSignOfLife(std::function<void()> given)
{
  net::post(m_ws.get_executor(), [self = shared_from_this(), given = std::move(given)]() mutable {
    if (self->m_over || self->m_finished || self->m_pinging)
    {
      return;
    }
    self->m_signOfLife = std::move(given);
    self->m_pinging = true;
    self->m_ws.async_ping(websocket::ping_data(kSignOfLife), [self](beast::error_code) {
      self->m_pinging = false;
      self->pump(); // a close may have waited for it
    });
  });
}

void ConnectionSession::abandon()
{
  m_over = true;
  m_finished = true;
  beast::error_code ignored;
  beast::get_lowest_layer(m_ws).socket().close(ignored);
}

void ConnectionSession::finish()
{
  if (std::exchange(m_finished, true))
  {
    return;
  }
  m_over = true;
  m_timer.cancel();
  beast::error_code ignored;
  beast::get_lowest_layer(m_ws).socket().close(ignored);
  if (auto connection = m_connection.lock())
  {
    connection->ended(*this, false);
  }
}

} // namespace hkp
