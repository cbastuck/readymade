#include "./endpoint_connection.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <utility>

#include <openssl/crypto.h>
#include <openssl/rand.h>

#include "./connection_session.h"
#include "./http_session.h"

namespace hkp {

namespace {

// A label ends up in the reason of a WebSocket close, which holds 123 bytes.
constexpr std::size_t kMaxLabelBytes = 64;

// 128 random bits, or nothing where the system has none.
std::string drawKey()
{
  std::array<unsigned char, 16> random{};
  if (RAND_bytes(random.data(), static_cast<int>(random.size())) != 1)
  {
    return {};
  }
  static const char* hex = "0123456789abcdef";
  std::string key;
  for (const unsigned char byte : random)
  {
    key.push_back(hex[byte >> 4]);
    key.push_back(hex[byte & 0x0f]);
  }
  return key;
}

bool sameKey(const std::string& a, const std::string& b)
{
  return !a.empty() && a.size() == b.size() && CRYPTO_memcmp(a.data(), b.data(), a.size()) == 0;
}

// One line of a length that fits, cut between two characters.
std::string tidyLabel(const std::string& given)
{
  std::string label;
  for (const char c : given)
  {
    label.push_back(static_cast<unsigned char>(c) < 0x20 || c == 0x7f ? ' ' : c);
  }
  if (label.size() > kMaxLabelBytes)
  {
    std::size_t end = kMaxLabelBytes;
    while (end > 0 && (static_cast<unsigned char>(label[end]) & 0xc0) == 0x80)
    {
      --end;
    }
    label.resize(end);
  }
  return label.empty() ? "another client" : label;
}

// `known` with what the client says now. What it does not mention stays.
EndpointClient tidyClient(const EndpointClient& given, const EndpointClient& known = {})
{
  return {tidyLabel(given.label), given.showsUi ? given.showsUi : known.showsUi};
}

double secondsSince(std::chrono::steady_clock::time_point then)
{
  return std::chrono::duration<double>(std::chrono::steady_clock::now() - then).count();
}

std::string withSlash(std::string path)
{
  if (path.empty() || path.front() != '/')
  {
    path.insert(path.begin(), '/');
  }
  return path;
}

} // namespace

std::optional<EndpointConnectionConfig> parseEndpointConnectionConfig(const nlohmann::json& value,
                                                                      std::string& problem)
{
  if (!value.is_object() || !value.contains("path") || !value["path"].is_string()
      || value["path"].get<std::string>().empty())
  {
    return std::nullopt;
  }
  EndpointConnectionConfig config;
  config.path = withSlash(value["path"].get<std::string>());
  if (value.contains("exclusive") && value["exclusive"] != true)
  {
    problem = "a connection that is not exclusive is not supported, so this one is";
  }
  if (value.contains("open") && value["open"].is_array())
  {
    config.open.clear();
    for (const auto& path : value["open"])
    {
      if (path.is_string() && !path.get<std::string>().empty())
      {
        config.open.push_back(withSlash(path.get<std::string>()));
      }
    }
  }
  return config;
}

EndpointConnection::EndpointConnection(boost::asio::io_context& ioc, Run run,
                                       std::function<void()> onChanged, Times times)
  : m_run(std::move(run))
  , m_onChanged(std::move(onChanged))
  , m_times(times)
  , m_reservation(ioc)
  , m_signOfLife(ioc)
{
}

void EndpointConnection::adopt(const std::shared_ptr<Session>& caller, nlohmann::json headers)
{
  auto upgrade = caller->takeRequest();
  std::make_shared<ConnectionSession>(weak_from_this(), caller->takeStream(), std::move(upgrade),
                                      std::move(headers), m_times)
    ->start();
}

// Call with the lock held, and only while somebody has the endpoint.
std::string EndpointConnection::reason() const
{
  if (m_holder->session)
  {
    return "in use by \"" + m_holder->client.label + "\"";
  }
  const double left = std::chrono::duration<double>(m_times.reservation).count() - secondsSince(m_holder->since);
  return "reserved for \"" + m_holder->client.label + "\" for another "
    + std::to_string(std::max(1, static_cast<int>(std::ceil(left)))) + " s";
}

std::optional<std::string> EndpointConnection::occupiedBy() const
{
  std::lock_guard<std::mutex> lock(m_mutex);
  return m_holder ? std::optional<std::string>(reason()) : std::nullopt;
}

nlohmann::json EndpointConnection::describe() const
{
  std::lock_guard<std::mutex> lock(m_mutex);
  if (!m_holder)
  {
    // With a label, so that whoever shows it stops showing the last one.
    return {{"state", "free"}, {"label", ""}};
  }
  nlohmann::json status{
    {"state", m_holder->session ? "connected" : "reserved"},
    {"label", m_holder->client.label},
    {"seconds", std::round(secondsSince(m_holder->since) * 10.0) / 10.0},
  };
  if (m_holder->client.showsUi)
  {
    status["showsUi"] = *m_holder->client.showsUi;
  }
  return status;
}

void EndpointConnection::claim(const std::shared_ptr<ConnectionSession>& session,
                               const EndpointClient& client, const std::string& key)
{
  Then then;
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    if (!m_holder)
    {
      Holder holder{drawKey(), tidyClient(client), nullptr, Clock::now()};
      if (holder.key.empty())
      {
        then.push_back([session] { session->close(1011, "no key could be drawn"); });
      }
      else
      {
        m_holder = std::move(holder);
        take(session, then);
      }
    }
    else if (!sameKey(key, m_holder->key))
    {
      refuse(session, m_holder->session ? kInUse : kReserved, then);
    }
    else
    {
      m_holder->client = tidyClient(client, m_holder->client);
      if (!m_holder->session)
      {
        take(session, then);
      }
      else
      {
        if (m_contender)
        {
          refuse(m_contender, kInUse, then);
        }
        m_contender = session;
        const auto decide = [weak = weak_from_this(), session](bool given) {
          if (auto self = weak.lock())
          {
            self->signOfLife(session, given);
          }
        };
        // Timed here, since a long render may be holding up the other's strand.
        m_signOfLife.expires_after(m_times.signOfLife);
        m_signOfLife.async_wait([decide](const boost::system::error_code& ec) {
          if (!ec)
          {
            decide(false);
          }
        });
        then.push_back([decide, current = m_holder->session] {
          current->askForSignOfLife([decide] { decide(true); });
        });
      }
    }
  }
  for (const auto& step : then)
  {
    step();
  }
}

void EndpointConnection::signOfLife(const std::shared_ptr<ConnectionSession>& contender, bool given)
{
  Then then;
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    // The client it was asked of may have left by itself meanwhile.
    if (m_contender != contender || !m_holder)
    {
      return;
    }
    m_contender = nullptr;
    if (given)
    {
      refuse(contender, kInUse, then);
    }
    else
    {
      if (auto previous = m_holder->session)
      {
        then.push_back([previous] { previous->drop(); });
      }
      take(contender, then);
    }
  }
  for (const auto& step : then)
  {
    step();
  }
}

// Call with the lock held and the holder set. The endpoint is this session's.
void EndpointConnection::take(const std::shared_ptr<ConnectionSession>& session, Then& then)
{
  m_reservation.cancel();
  m_holder->session = session;
  m_holder->since = Clock::now();
  then.push_back([session, key = m_holder->key] { session->accepted(key); });
  then.push_back(m_onChanged);
}

void EndpointConnection::refuse(const std::shared_ptr<ConnectionSession>& session,
                                unsigned short code, Then& then)
{
  then.push_back([session, code, reason = reason()] { session->close(code, reason); });
}

void EndpointConnection::update(const ConnectionSession& session, const EndpointClient& client)
{
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    if (!m_holder || m_holder->session.get() != &session)
    {
      return;
    }
    const auto tidy = tidyClient(client, m_holder->client);
    if (m_holder->client == tidy)
    {
      return;
    }
    m_holder->client = tidy;
  }
  m_onChanged();
}

void EndpointConnection::ended(const ConnectionSession& session, bool freed)
{
  Then then;
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    if (m_contender.get() == &session)
    {
      m_contender = nullptr;
    }
    if (!m_holder || m_holder->session.get() != &session)
    {
      return;
    }
    if (auto contender = std::exchange(m_contender, nullptr))
    {
      take(contender, then);
    }
    else if (freed)
    {
      m_holder.reset();
      then.push_back(m_onChanged);
    }
    else
    {
      reserve();
      then.push_back(m_onChanged);
    }
  }
  for (const auto& step : then)
  {
    step();
  }
}

// Call with the lock held and the holder set.
void EndpointConnection::reserve()
{
  m_holder->session = nullptr;
  m_holder->since = Clock::now();
  m_reservation.expires_after(m_times.reservation);
  m_reservation.async_wait([weak = weak_from_this(), key = m_holder->key,
                            since = m_holder->since](const boost::system::error_code& ec) {
    auto self = weak.lock();
    if (ec || !self)
    {
      return;
    }
    {
      std::lock_guard<std::mutex> lock(self->m_mutex);
      // A cancelled wait may have been on its way here already.
      if (!self->m_holder || self->m_holder->session || self->m_holder->key != key
          || self->m_holder->since != since)
      {
        return;
      }
      self->m_holder.reset();
    }
    self->m_onChanged();
  });
}

void EndpointConnection::close()
{
  std::vector<std::shared_ptr<ConnectionSession>> sessions;
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    if (!m_holder)
    {
      return;
    }
    sessions = {std::exchange(m_holder->session, nullptr), std::exchange(m_contender, nullptr)};
    m_holder.reset();
    m_reservation.cancel();
  }
  for (const auto& session : sessions)
  {
    if (session)
    {
      session->close(kClosedByBoard, "closed on the board");
    }
  }
  m_onChanged();
}

void EndpointConnection::abandon()
{
  std::vector<std::shared_ptr<ConnectionSession>> sessions;
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    if (m_holder)
    {
      sessions = {std::exchange(m_holder->session, nullptr), std::exchange(m_contender, nullptr)};
      m_holder.reset();
      m_reservation.cancel();
    }
  }
  for (const auto& session : sessions)
  {
    if (session)
    {
      session->abandon();
    }
  }
}

} // namespace hkp
