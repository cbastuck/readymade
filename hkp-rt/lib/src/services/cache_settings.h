#pragma once

#include <chrono>
#include <regex>
#include <string>
#include <vector>

#include <types/types.h>

namespace hkp {

// What a cache is configured with, with or without a pipeline of its own.
struct CacheSettings
{
  std::string key;
  std::string outputKey = "path"; // defaults to "path" for backward compatibility
  std::string persistRoot;
  std::string persistMode; // "sha" (default) | "filename"
  std::string filenameTemplate;
  std::string cacheDuration;
  std::vector<std::string> excluded;

  // Made of the two above, so that a run does not have to.
  std::chrono::hours maxAge = std::chrono::hours::zero(); // zero: no limit
  std::vector<std::regex> excludedRegex;

  void update(json& config)
  {
    updateIfNeeded(key, config["key"]);
    updateIfNeeded(outputKey, config["outputKey"]);
    updateIfNeeded(persistRoot, config["persistRoot"]);
    updateIfNeeded(persistMode, config["persistMode"]);
    updateIfNeeded(filenameTemplate, config["filenameTemplate"]);
    if (updateIfNeeded(cacheDuration, config["cacheDuration"]))
    {
      maxAge = parseDuration(cacheDuration);
    }
    if (updateIfNeeded(excluded, config["excluded"]))
    {
      excludedRegex.clear();
      for (const auto& pattern : excluded)
      {
        try
        {
          excludedRegex.emplace_back(pattern);
        }
        catch (const std::regex_error&)
        {
          // Skip invalid regex patterns
        }
      }
    }
  }

  json state() const
  {
    return json{
      {"key", key},
      {"outputKey", outputKey},
      {"persistRoot", persistRoot},
      {"persistMode", persistMode},
      {"filenameTemplate", filenameTemplate},
      {"cacheDuration", cacheDuration},
      {"excluded", excluded}
    };
  }

  static std::chrono::hours parseDuration(const std::string& duration)
  {
    if (duration.empty())
    {
      return std::chrono::hours::zero();
    }

    try
    {
      size_t idx = 0;
      const size_t value = std::stoul(duration, &idx);

      if (idx < duration.length())
      {
        const char unit = duration[idx];
        if (unit == 'd' || unit == 'D')
        {
          return std::chrono::hours(value * 24);
        }
        if (unit == 'm' || unit == 'M')
        {
          return std::chrono::hours(value / 60);
        }
      }

      // "h", or no unit specified: hours
      return std::chrono::hours(value);
    }
    catch (...)
    {
      return std::chrono::hours(48); // Fallback to default
    }
  }
};

}
