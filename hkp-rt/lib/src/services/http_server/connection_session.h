#pragma once

#include <atomic>
#include <deque>
#include <functional>
#include <memory>
#include <optional>
#include <string>

#include <boost/asio/steady_timer.hpp>
#include <boost/beast/core.hpp>
#include <boost/beast/http.hpp>
#include <boost/beast/websocket.hpp>
#include <nlohmann/json.hpp>

#include "./endpoint_connection.h"

namespace hkp {

// One WebSocket of an endpoint's connection: reads a message, has it answered,
// reads the next. Whether it may is for EndpointConnection to say.
//
// Everything runs on the socket's strand. The calls marked so may be made from
// any thread.
class ConnectionSession : public std::enable_shared_from_this<ConnectionSession>
{
public:
  using Request = boost::beast::http::request<boost::beast::http::string_body>;

  ConnectionSession(std::weak_ptr<EndpointConnection> connection, boost::beast::tcp_stream stream,
                    Request upgrade, nlohmann::json headers, EndpointConnection::Times times);

  void start();

  // ── Any thread ──────────────────────────────────────────────────────────
  void accepted(const std::string& key);
  // Says why, then closes the socket. Nothing it sent is run after this.
  void close(unsigned short code, const std::string& reason);
  // Closes the socket of a client that no longer answers.
  void drop();
  // Pings the client. `given` is called when it answers, and never otherwise.
  void askForSignOfLife(std::function<void()> given);
  // For when nothing runs on the strand any more.
  void abandon();

private:
  struct Frame
  {
    bool binary = false;
    std::string bytes;
  };

  void onAccepted(boost::beast::error_code ec);
  void read();
  void onRead(boost::beast::error_code ec);
  void handle(const nlohmann::json& message);
  void reply(const Data& answer);
  void send(Frame frame);
  // Writes what is queued, then closes if that was asked for.
  void pump();
  void finish();

  const std::weak_ptr<EndpointConnection> m_connection;
  boost::beast::websocket::stream<boost::beast::tcp_stream> m_ws;
  Request m_upgrade;
  const nlohmann::json m_headers;
  const EndpointConnection::Times m_times;
  boost::beast::flat_buffer m_received;
  std::deque<Frame> m_unsent;
  boost::asio::steady_timer m_timer;

  // No message is run any more, from the moment another thread says so.
  std::atomic<bool> m_over{false};
  bool m_claimed = false;
  bool m_connected = false;
  bool m_finished = false;
  bool m_reading = true; // false while the client leaves its answers unread
  bool m_writing = false;
  bool m_pinging = false;
  bool m_closing = false;
  std::optional<boost::beast::websocket::close_reason> m_closeReason;
  std::function<void()> m_signOfLife;
};

} // namespace hkp
