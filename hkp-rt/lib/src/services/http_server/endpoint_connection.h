#pragma once

#include <chrono>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include <boost/asio/io_context.hpp>
#include <boost/asio/steady_timer.hpp>
#include <nlohmann/json.hpp>

#include <types/data.h>

namespace hkp {

class ConnectionSession;
class Session;

// What an endpoint declares about its connection (see HttpServerSubservices).
struct EndpointConnectionConfig
{
  std::string path;
  // Paths that go on answering other callers while the endpoint is connected,
  // each with everything below it.
  std::vector<std::string> open{"/ui"};

  bool operator==(const EndpointConnectionConfig&) const = default;
};

// The connection a `connection` value declares, or nothing where it declares
// none. `problem` says what of it cannot be done.
std::optional<EndpointConnectionConfig> parseEndpointConnectionConfig(const nlohmann::json& value,
                                                                      std::string& problem);

// What a client says about itself.
struct EndpointClient
{
  std::string label;
  // Whether it shows the window of what it is connected to, for a board that
  // shows the same one. Nothing from a client that does not say.
  std::optional<bool> showsUi;

  bool operator==(const EndpointClient&) const = default;
};

// The one client an endpoint belongs to while it is connected.
//
// A client opens a WebSocket on the connection's path and says who it is:
//
//     { "type": "connect", "label": "Logic Pro – Track 3", "key"?: "…", "showsUi"?: false }
//
// and is answered `{ "type": "connected", "key": "…" }`, or the socket is closed
// with a code saying why. From then on each message `{ "type": "render", … }`
// is answered in order, without waiting for the answer to the one before: what
// is bytes in a binary frame, everything else as
// `{ "type": "answer", "body": … }`. `{ "type": "label", "label", "showsUi"? }` says
// anew who the client is and `{ "type": "bye" }` frees the endpoint, neither with an answer.
//
// The key is for getting back in after the network dropped. Without a `bye` the
// endpoint stays reserved for it for a while. Where the old socket still looks
// open, as it does after a change of network, the old client is asked for a sign
// of life, and gives way to the new one if there is none.
//
// Thread-safe. The callbacks are called without a lock held.
class EndpointConnection : public std::enable_shared_from_this<EndpointConnection>
{
public:
  // Why a socket was closed. A client gives up on the first two and may try
  // again on the third.
  static constexpr unsigned short kInUse = 4409;
  static constexpr unsigned short kClosedByBoard = 4410;
  static constexpr unsigned short kReserved = 4423;

  struct Times
  {
    std::chrono::milliseconds reservation{30000};
    std::chrono::milliseconds signOfLife{2000};
    // How long a client may stay silent before the socket counts as dropped. It
    // is pinged halfway, so one with nothing to say stays connected.
    std::chrono::milliseconds idle{10000};
  };

  // Runs a message and hands its answer to `reply` once. What is left to do
  // after that has been answered for already.
  using Run = std::function<void(const std::string& type, const nlohmann::json& body,
                                 const nlohmann::json& headers,
                                 const std::function<void(const Data&)>& reply)>;

  EndpointConnection(boost::asio::io_context& ioc, Run run, std::function<void()> onChanged,
                     Times times);
  EndpointConnection(boost::asio::io_context& ioc, Run run, std::function<void()> onChanged)
    : EndpointConnection(ioc, std::move(run), std::move(onChanged), Times{})
  {
  }

  // Takes over a caller that asked for a WebSocket. Call on its strand.
  void adopt(const std::shared_ptr<Session>& caller, nlohmann::json headers);

  // Who has the endpoint, as a reason to turn somebody else away.
  std::optional<std::string> occupiedBy() const;
  // `{ state: "free" | "connected" | "reserved", label, seconds?, showsUi? }`
  nlohmann::json describe() const;

  // Ends the connection or the reservation; its key is void.
  void close();
  // The same once nothing runs on the io context any more, and without a word to
  // the client: it tries again, and finds the endpoint if it is back by then.
  void abandon();

private:
  friend class ConnectionSession;
  using Clock = std::chrono::steady_clock;

  struct Holder
  {
    std::string key;
    EndpointClient client;
    std::shared_ptr<ConnectionSession> session; // none while it is reserved
    Clock::time_point since;                    // connected, or dropped
  };

  // ── Called by a session, on its strand ──────────────────────────────────
  void claim(const std::shared_ptr<ConnectionSession>& session, const EndpointClient& client,
             const std::string& key);
  void signOfLife(const std::shared_ptr<ConnectionSession>& contender, bool given);
  void update(const ConnectionSession& session, const EndpointClient& client);
  // The session has ended, with a `bye` or without.
  void ended(const ConnectionSession& session, bool freed);

  // What to do once the lock is released.
  using Then = std::vector<std::function<void()>>;
  void take(const std::shared_ptr<ConnectionSession>& session, Then& then);
  void refuse(const std::shared_ptr<ConnectionSession>& session, unsigned short code, Then& then);
  std::string reason() const;
  void reserve();

  const Run m_run;
  const std::function<void()> m_onChanged;
  const Times m_times;

  mutable std::mutex m_mutex;
  std::optional<Holder> m_holder;
  // Has the holder's key while the holder's socket still looks open.
  std::shared_ptr<ConnectionSession> m_contender;
  boost::asio::steady_timer m_reservation;
  boost::asio::steady_timer m_signOfLife;
};

} // namespace hkp
