#pragma once

#include <optional>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

namespace hkp
{

/**
 * One runtime of a board, taken out of the board so a standalone hkp-rt can
 * run it on its own.
 *
 * A board is not what hkp-rt consumes: a coordinator reads the board and sends
 * each runtime its part. A board whose work happens mostly on one hkp-rt runtime
 * is still worth starting without one — to try the server side on a machine
 * with no browser, or to leave an endpoint running. This takes the part a
 * coordinator would have sent, and nothing that needs a view of the whole board:
 * the other runtimes are not run, and nothing is resolved across them.
 *
 * Blocks are expanded by the board's coordinator when a board loads, so a board
 * that uses one is refused here rather than run without it (docs/content/concepts/blocks.md).
 */
struct BoardRuntime
{
  /** What App::createRuntime takes; null when `error` is set. */
  nlohmann::json config;
  /** Set when no runtime could be taken; says why. */
  std::string error;
};

/** Whether a document is a whole board rather than one runtime's configuration. */
inline bool isBoardDocument(const nlohmann::json& document)
{
  return document.is_object() &&
         document.contains("runtimes") && document["runtimes"].is_array() &&
         document.contains("services") && document["services"].is_object();
}

namespace detail
{

inline std::string runtimeIdOf(const nlohmann::json& runtime)
{
  const auto id = runtime.find("id");
  return id != runtime.end() && id->is_string() ? id->get<std::string>() : std::string();
}

inline bool isRestRuntime(const nlohmann::json& runtime)
{
  return runtime.is_object() && runtime.value("type", std::string()) == "rest";
}

/** The first block use found in a pipeline or anything nested in it. */
inline std::optional<std::string> findBlockUse(const nlohmann::json& value)
{
  if (value.is_object())
  {
    const auto block = value.find("block");
    if (block != value.end() && block->is_string() && !value.contains("serviceId"))
    {
      return block->get<std::string>();
    }
    for (const auto& [key, child] : value.items())
    {
      if (auto found = findBlockUse(child))
      {
        return found;
      }
    }
  }
  else if (value.is_array())
  {
    for (const auto& child : value)
    {
      if (auto found = findBlockUse(child))
      {
        return found;
      }
    }
  }
  return std::nullopt;
}

inline std::string listRuntimeIds(const std::vector<const nlohmann::json*>& runtimes)
{
  std::string list;
  for (const auto* runtime : runtimes)
  {
    list += (list.empty() ? "" : ", ") + runtimeIdOf(*runtime);
  }
  return list;
}

}

/**
 * The runtime `runtimeId` names, or — when it is empty — the one a board most
 * plainly means for an hkp-rt: its only runtime on `"remote": "embedded"`, else
 * its only REST runtime. Anything else is ambiguous and has to be named.
 */
inline BoardRuntime runtimeFromBoard(const nlohmann::json& board, const std::string& runtimeId = "")
{
  BoardRuntime result;
  if (!isBoardDocument(board))
  {
    result.error = "not a board: it has no runtimes and services";
    return result;
  }

  std::vector<const nlohmann::json*> rest;
  std::vector<const nlohmann::json*> embedded;
  const nlohmann::json* chosen = nullptr;
  for (const auto& runtime : board["runtimes"])
  {
    if (!runtime.is_object())
    {
      continue;
    }
    if (!runtimeId.empty() && detail::runtimeIdOf(runtime) == runtimeId)
    {
      chosen = &runtime;
    }
    if (detail::isRestRuntime(runtime))
    {
      rest.push_back(&runtime);
      if (runtime.value("remote", std::string()) == "embedded")
      {
        embedded.push_back(&runtime);
      }
    }
  }

  if (!runtimeId.empty())
  {
    if (!chosen)
    {
      result.error = "the board has no runtime \"" + runtimeId + "\"";
      return result;
    }
    if (!detail::isRestRuntime(*chosen))
    {
      result.error = "runtime \"" + runtimeId + "\" is a " +
                     chosen->value("type", std::string("?")) +
                     " runtime; hkp-rt runs only a board's REST runtimes";
      return result;
    }
  }
  else if (embedded.size() == 1)
  {
    chosen = embedded.front();
  }
  else if (embedded.empty() && rest.size() == 1)
  {
    chosen = rest.front();
  }
  else if (rest.empty())
  {
    result.error = "the board has no REST runtime for hkp-rt to run";
    return result;
  }
  else
  {
    result.error = "the board has more than one runtime hkp-rt could run (" +
                   detail::listRuntimeIds(embedded.empty() ? rest : embedded) +
                   "); name one after the board";
    return result;
  }

  const auto id = detail::runtimeIdOf(*chosen);
  const auto& allServices = board["services"];
  const auto services = allServices.contains(id) ? allServices[id] : nlohmann::json::array();
  if (!services.is_array())
  {
    result.error = "the services of runtime \"" + id + "\" are not a list";
    return result;
  }
  if (const auto block = detail::findBlockUse(services))
  {
    result.error = "runtime \"" + id + "\" uses block \"" + *block +
                   "\", which only a board's coordinator expands; open the board in the playground";
    return result;
  }

  nlohmann::json config = {
    {"id", id},
    {"name", chosen->value("name", id)},
    {"services", services},
  };
  if (board.contains("boardName") && board["boardName"].is_string())
  {
    config["boardName"] = board["boardName"];
  }
  if (chosen->contains("state") && (*chosen)["state"].is_object())
  {
    config["state"] = (*chosen)["state"];
  }
  if (board.contains("assets"))
  {
    config["assets"] = board["assets"];
  }
  result.config = std::move(config);
  return result;
}

}
