#pragma once

#include <memory>
#include <stdexcept>

#include <types/types.h>
#include <service.h>
#include <common/websocket_config.h>
#include <common/websocket_client_session.h>

#include "../published.h"

/**
 * Service Documentation
 * Service ID: websocket-client
 * Service Name: WebsocketClientService
 * Runtime: hkp-rt
 * Modes: unspecified
 * Key Config: runtime-specific state/config
 * IO: in=runtime-dependent -> out=runtime-dependent
 * Arrays: service-dependent
 * Binary: supported (service-dependent)
 * MixedData: native in runtime (service-dependent usage)
 */
namespace hkp {

class WebsocketClientService : public Service
{
public:
  static std::string serviceId() { return "websocket-client"; } 
  
  WebsocketClientService(const std::string& instanceId)
      : Service(instanceId, serviceId())
      , m_state{{ "mode", "writeOnly" }}
  {
  }

  ~WebsocketClientService()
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
      throw std::runtime_error("WebsocketClient: not configured correctly");
    }
    m_session.publish(std::make_shared<WebsocketClientSession>(
      m_config,
      json{{"id", "client-" + m_instanceName + "-" + m_instanceId}, {"type", "readWrite"}},
      [this](boost::beast::flat_buffer& message, bool isBinary) { onMessage(message, isBinary); }));
  }

  void stop()
  {
    if (const auto& session = m_session.current())
    {
      session->stop();
    }
  }

  json configure(Data data) override
  {
    auto buf = getJSONFromData(data);
    if (buf)
    { 
      m_config.update(*buf);
    }

    auto mode = (*buf)["mode"];
    if (!mode.is_null() && 
         mode == "writeOnly" || 
         mode == "readOnly" || 
         mode == "writeProcessAcc") {
      m_state["mode"] = mode;
    }

     if (mode == "writeProcessAcc")
    {
      m_accumulated = std::make_shared<FloatRingBuffer>(m_instanceId);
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
    std::string mode = m_state["mode"];
    if (mode == "writeOnly" || mode == "writeProcessAcc")
    {
      if (const auto session = m_session.view(); session && session->isConnected())
      {
        session->send(data);
      }
    }
    
    return mode == "writeProcessAcc" ? m_accumulated : data;
  }

  std::string getServiceId() const override
  {
    return serviceId();
  }

  json getState() const override
  {
    auto state = m_config.serialise();
    state.update(m_state);
    return Service::mergeBypassState(state);
  }

private:
  void onMessage(boost::beast::flat_buffer& buffer, bool isBinary)
  {
    std::string mode = m_state["mode"];
    if (mode == "readOnly")
    {
      auto data = flatBufferToData(buffer, isBinary);
      next(data);
      return;
    }
    else if (mode == "writeProcessAcc")
    {
      FloatRingBuffer::createFromSerialised(buffer, buffer.size(), *m_accumulated);
      return;
    }
    else
    {
      std::cout << "WebsocketClientService::onMessage() received: " << buffer.size() << std::endl;
    }
  }

  json m_state;
  WebsocketConfig m_config;

  std::shared_ptr<FloatRingBuffer> m_accumulated; // only available when accumulating data mode

  // Last, so that its thread is gone before anything it uses.
  Published<WebsocketClientSession> m_session{*this};
};

}
