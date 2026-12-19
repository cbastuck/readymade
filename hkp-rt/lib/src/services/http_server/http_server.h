#pragma once

#include <iostream>
#include <mutex>
#include <map>
#include <vector>

#include <types/types.h>
#include <service.h>
#include <types/data.h>

/**
 * Service Documentation
 * Service ID: http-server
 * Service Name: HttpServer
 * Runtime: hkp-rt
 * Modes: unspecified
 * Key Config: runtime-specific state/config
 * IO: in=runtime-dependent -> out=runtime-dependent
 * Arrays: service-dependent
 * Binary: supported (service-dependent)
 * MixedData: native in runtime (service-dependent usage)
 */
namespace hkp {

class Session;
class HttpServerImpl;

class HttpServer : public Service 
{
public:
  static std::string serviceId() { return "http-server"; }

  HttpServer(const std::string& instanceId);
  ~HttpServer();

  // The threads answering requests run the services after this one.
  void shutdown() override;

  json configure(Data data) override;
  std::string getServiceId() const override;
  json getState() const override;
  Data process(Data data) override;

protected:
  bool onBypassChanged(bool bypass) override;

  void onNewSession(std::shared_ptr<Session> session, const std::string& path, const std::string& method, bool awaitResponse = true);

private:  
  bool start();
  bool stop();

private:
  // Accumulates chunks for a single in-flight chunked upload.
  struct ChunkAssembly
  {
    std::vector<std::string> chunks; // indexed by chunkIndex
    int receivedCount = 0;
    int totalChunks   = 0;
    std::string filename;
    std::string contentType;
    std::string requestPath;
    json query;
  };

private:
  std::shared_ptr<HttpServerImpl> m_impl;
  std::string m_mode;
  // Where it is served when the runtime server mounts it; see mounts.h. Holds
  // the name the mount was made under, which configuration may since have
  // changed.
  MountHandle m_mount;
  std::string m_mountName;
  std::string mountName() const { return m_mountName.empty() ? getId() : m_mountName; }
  MountHandle claimMount(const std::string& name);

  std::mutex m_assemblyMutex;
  std::map<std::string, ChunkAssembly> m_assemblies; // keyed by X-Upload-Id
};

}
