#pragma once

#include <algorithm>
#include <map>

#include <optional>

#include <boost/beast.hpp>
#include <boost/asio/strand.hpp>
#include <boost/json.hpp>

#include <types/types.h>

namespace hkp {

class HttpServerImpl;

class Session : public std::enable_shared_from_this<Session>
{ 
  using tcp = boost::asio::ip::tcp;

  // This is the C++11 equivalent of a generic lambda.
  // The function object is used to send an HTTP message.
  struct send_lambda
  {
      explicit send_lambda(Session& self)
          : self_(self)
      {
      }

      template<bool isRequest, class Body, class Fields>
      void operator()(boost::beast::http::message<isRequest, Body, Fields>&& msg) const
      {
          // The lifetime of the message has to extend
          // for the duration of the async operation so
          // we use a shared_ptr to manage it.
          auto sp = std::make_shared<
              boost::beast::http::message<isRequest, Body, Fields>>(std::move(msg));

          // Store a type-erased version of the shared
          // pointer in the class to keep it alive.
          self_.res_ = sp;

          // Write the response
          boost::beast::http::async_write(
              self_.stream_,
              *sp,
              boost::beast::bind_front_handler(
                  &Session::on_write,
                  self_.shared_from_this(),
                  sp->need_eof()));
      }
    private:
      Session& self_;
  };

public:
  // Take ownership of the stream
  Session(HttpServerImpl& server, tcp::socket&& socket);

  // For a connection that arrived at a mount: what was already read from it,
  // and the prefix the mount owns. The first request is in `prefetched` with
  // the prefix already taken off; a later one on the same connection arrives
  // with it, and has it taken off when its path is read.
  void adoptMounted(const std::string& prefetched, const std::string& mountPath);
  ~Session();
  
  // Start the asynchronous operation
  void run();
  void do_read();
  void on_read(boost::beast::error_code ec, std::size_t bytes_transferred);

  void on_write(bool close, boost::beast::error_code ec, std::size_t bytes_transferred);
  void do_close(bool notify = true);

  void sendDataSync(Data& data, bool useEventStream = false, bool streamBinary = false);

  // Answers with the response envelope `data` holds and answers true, or
  // answers false and sends nothing when `data` is not one. See
  // answerEnvelope() in the .cpp for what makes a value an envelope.
  bool sendAnswerEnvelope(const Data& data);
  void sendDataAsync(json data);

  std::string getRequestPath() const
  {
    std::string target(parser_->get().target());
    if (!m_mountPath.empty() && target.compare(0, m_mountPath.size(), m_mountPath) == 0)
    {
      target = target.substr(m_mountPath.size());
      if (target.empty() || target[0] != '/')
      {
        target = "/" + target;
      }
    }
    return target;
  }

  std::string getRequestMethod() const
  {
    return std::string(parser_->get().method_string());
  }

  // Returns the raw request body as a string (works for binary payloads too).
  const std::string& getRequestBody() const
  {
    return parser_->get().body();
  }

  // Returns the value of a header by name, or empty string if absent.
  std::string getRequestHeader(const std::string& name) const
  {
    auto it = parser_->get().find(name);
    return (it != parser_->get().end()) ? std::string(it->value()) : "";
  }

  // Every request header, by lower-cased name — HTTP header names compare that
  // way, and a pipeline matching on one should not have to know how the caller
  // capitalised it. A header sent more than once is joined the way a single
  // header carrying a list would have been.
  std::map<std::string, std::string> getRequestHeaders() const
  {
    std::map<std::string, std::string> headers;
    for (const auto& field : parser_->get())
    {
      auto name = std::string(field.name_string());
      std::transform(name.begin(), name.end(), name.begin(),
                     [](unsigned char c) { return std::tolower(c); });
      const auto value = std::string(field.value());
      auto existing = headers.find(name);
      if (existing == headers.end())
      {
        headers.emplace(name, value);
      }
      else
      {
        existing->second += ", " + value;
      }
    }
    return headers;
  }

  // The connection itself, for a response that outlives this request/response
  // exchange — a stream (see HttpStreamListener). Use only on its strand.
  boost::beast::tcp_stream& tcpStream() { return stream_; }

  // Hands over the connection and the request it was opened with, to answer it
  // as something other than HTTP — a WebSocket. Nothing else works after this.
  boost::beast::http::request<boost::beast::http::string_body> takeRequest() { return parser_->release(); }
  boost::beast::tcp_stream takeStream() { return std::move(stream_); }
  bool asksForWebSocket() const { return boost::beast::websocket::is_upgrade(parser_->get()); }

  void sendHtmlResponse(const std::string& html);
  void sendJsonResponseWithCors(const json& data);
  void sendCorsPreflightResponse();
  // Dispatch to the right send method based on the Data variant type.
  void sendResult(Data& data);

private:
  void sendJsonData(const json& j, bool useEventStream = false);
  void sendBinaryResponse(const BinaryData& binary);
  void sendBinaryData(const BinaryData& binary);

private:
  boost::beast::tcp_stream stream_;
  boost::beast::flat_buffer buffer_;
  std::optional<boost::beast::http::request_parser<boost::beast::http::string_body>> parser_;
  std::shared_ptr<void> res_;
  // Whether the caller may send another request on this connection. On a mount it
  // may not: who a connection belongs to was decided from its first request
  // (front_door.h), and the next one may be for another mount or for the api.
  bool keepsConnection() const
  {
    return m_mountPath.empty() && parser_.has_value() && parser_->get().keep_alive();
  }

  send_lambda lambda_;
  HttpServerImpl& server_;
  unsigned int m_sessionId;
  std::string m_mountPath;

  bool m_eventSourceHeadersSent = false;
};

} // namespace hkp
