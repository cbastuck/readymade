#pragma once

#include <functional>
#include <memory>
#include <thread>

#include <boost/asio/io_context.hpp>
#include <boost/beast/core/flat_buffer.hpp>

#include <types/types.h>

#include "./websocket_config.h"

namespace hkp {

// A connection to a WebSocket server somebody else runs, on a thread of its own.
//
// Nothing on that thread waits for the server: every step is begun and answered
// later, so there is always somebody there to hear that the connection is to
// end. A server that accepts a connection and then says nothing, or stops
// reading, would otherwise hold whoever stops it for as long as it likes.
//
// It connects once. A connection that fails or ends is not made again.
class WebsocketClientSession
{
public:
  using Callback = std::function<void(boost::beast::flat_buffer& message, bool isBinary)>;

  // `hello` is the first message sent. `onMessage` is called on the thread of
  // the connection, which stop() waits for.
  WebsocketClientSession(const WebsocketConfig& config, const json& hello, Callback onMessage);
  ~WebsocketClientSession();

  bool isConnected() const;

  // From any thread. Sent in order, one at a time; while the server does not
  // keep up, the oldest waiting are dropped.
  void send(const Data& data);

  // Says goodbye to the server, and ends the connection whether or not it
  // answers in time. Does nothing the second time.
  void stop();

private:
  class Link;

  void run();

  boost::asio::io_context m_ioc;
  std::shared_ptr<Link> m_link;
  std::thread m_thread;
};

}
