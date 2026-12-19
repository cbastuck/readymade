#pragma once

#include <memory>
#include <stdexcept>

#include <types/types.h>
#include <service.h>
#include <common/websocket_client_session.h>
#include <common/websocket_config.h>

/**
 * Service Documentation
 * Service ID: websocket-reader
 * Service Name: WebsocketReader
 * Runtime: hkp-rt
 * Modes: unspecified
 * Key Config: runtime-specific state/config
 * IO: in=runtime-dependent -> out=runtime-dependent
 * Arrays: service-dependent
 * Binary: supported (service-dependent)
 * MixedData: native in runtime (service-dependent usage)
 */
namespace hkp {

class WebsocketReader : public Service
{
public:
  static std::string serviceId() { return "websocket-reader"; }

  WebsocketReader(const std::string& instanceId) 
    : Service(instanceId, serviceId())
    , m_buffer(std::make_shared<FloatRingBuffer>(instanceId))
  {
  }

  ~WebsocketReader()
  {
    stop();
  }

  // The thread of the connection runs the services after this one.
  void shutdown() override
  {
    stop();
  }

  void start()
  {
    stop();
    if (!m_config.isValid())
    {
      throw std::runtime_error("WebsocketReader: not configured correctly");
    }
    m_session = std::make_unique<WebsocketClientSession>(
      m_config, json{{"id", "reader"}, {"type", "reader"}},
      [this](boost::beast::flat_buffer& message, bool isBinary) { next(flatBufferToData(message, isBinary)); });
  }

  void stop()
  {
    if (m_session)
    {
      m_session->stop();
    }
  }

  json configure(Data data) override
  {
    auto buf = getJSONFromData(data);
    if (buf)
    {
      m_config.update(*buf);
    }
    return Service::configure(data);
  }


  bool onBypassChanged(bool bypass) override
  {
    if (bypass)
    {
      stop();
    }
    else // request to start websocket
    {
      if (!m_config.isValid())
      {
        return true; // still bypassed
      }
      start();
    }
    return bypass;
  }

  Data process(Data data) override
  {
    return m_buffer;
  }

  std::string getServiceId() const override
  {
    return serviceId();
  }

  json getState() const override
  {
    auto state = m_config.serialise();
    return Service::mergeBypassState(state);
  }

private:
  std::shared_ptr<FloatRingBuffer> m_buffer;
  WebsocketConfig m_config;
  // Last, so that its thread is gone before anything it uses.
  std::unique_ptr<WebsocketClientSession> m_session;
};

}
