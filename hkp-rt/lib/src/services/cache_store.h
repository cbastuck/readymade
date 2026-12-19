#pragma once

#include <iostream>
#include <map>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>

#include <files.h>
#include <types/types.h>
#include <types/data.h>

#include "./cache_settings.h"

namespace hkp {

// What a cache holds, in memory and in its folder, shared by the runs that are
// in the cache at once. Two that miss the same key both fetch it, and the later
// one's answer stays: neither waits for the other.
class CacheStore
{
public:
  std::optional<Data> find(const std::string& key) const
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    const auto it = m_values.find(key);
    return it == m_values.end() ? std::nullopt : std::optional<Data>(it->second);
  }

  void keep(const std::string& key, Data value)
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_values.insert_or_assign(key, std::move(value));
  }

  // persistRoot, inside a folder this server gives boards; nothing when it is
  // unset or outside them, and the cache then keeps to memory. Resolved on
  // every input, since the folders may change while it runs; a refusal is
  // logged once, not once per input.
  std::optional<files::Path> folder(const CacheSettings& settings)
  {
    if (settings.persistRoot.empty())
    {
      return std::nullopt;
    }
    std::string problem;
    auto folder = files::resolve(settings.persistRoot, problem);
    std::lock_guard<std::mutex> lock(m_mutex);
    if (!folder && problem != m_problem)
    {
      std::cerr << "Cache service: " << problem << std::endl;
    }
    m_problem = problem;
    return folder;
  }

  // Writes a value as the file it is, rather than as something to read back:
  // what `persistMode` "filename" keeps.
  static void writeContent(const files::Path& path, const Data& value)
  {
    if (const auto mixed = getMixedDataFromData(value))
    {
      if (!mixed->binary.empty())
      {
        files::replace(path, asText(mixed->binary));
      }
    }
    else if (const auto binary = getBinaryFromData(value))
    {
      files::replace(path, asText(*binary));
    }
    else if (const auto text = getStringFromData(value))
    {
      files::replace(path, *text);
    }
    else if (const auto object = getJSONFromData(value))
    {
      files::replace(path, object->dump());
    }
  }

private:
  static std::string_view asText(const BinaryData& bytes)
  {
    return {reinterpret_cast<const char*>(bytes.data()), bytes.size()};
  }

  mutable std::mutex m_mutex;
  std::map<std::string, Data> m_values;
  std::string m_problem; // the refusal last logged
};

}
