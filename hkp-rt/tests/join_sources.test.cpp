#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <fstream>
#include <map>
#include <regex>
#include <sstream>
#include <string>
#include <vector>

// ──────────────────────────────────────────────────────────────────────────────
// Every thread is joined through main_thread::join (main_thread.h).
//
// What a thread runs may need the main thread, and a main thread that joins it
// meanwhile never gives it a turn. This reads the sources for a thread joined
// any other way and fails on one it was not told about. It reads the code
// rather than running it, so it is a tripwire, not a proof.
// ──────────────────────────────────────────────────────────────────────────────

namespace fs = std::filesystem;

namespace
{
const fs::path LIB = HKP_RT_LIB_DIR;

// Where a thread is joined directly, and why. Each entry is a decision; add one
// only with its reason.
const std::map<std::string, std::string> EXEMPT = {
  {"src/common/main_thread.cpp", "main_thread::join itself"},
  {"src/common/main_thread_mac.mm", "serve: the loop ends only when the thread's work has"},
};

const std::regex RAW(R"((\.|->)\s*join\s*\(\s*\))");

std::string code(const fs::path& file)
{
  std::ifstream in(file);
  std::stringstream buffer;
  buffer << in.rdbuf();
  // Comments out, so that describing is not joining.
  const auto text = std::regex_replace(buffer.str(), std::regex(R"(/\*[\s\S]*?\*/)"), "");
  return std::regex_replace(text, std::regex(R"(//[^\n]*)"), "");
}

std::vector<fs::path> sources()
{
  std::vector<fs::path> files;
  for (const auto* dir : {"src", "include"})
  {
    for (const auto& entry : fs::recursive_directory_iterator(LIB / dir))
    {
      const auto extension = entry.path().extension();
      if (entry.is_regular_file()
          && (extension == ".cpp" || extension == ".h" || extension == ".hpp" || extension == ".mm"))
      {
        files.push_back(entry.path());
      }
    }
  }
  return files;
}
} // namespace

TEST_CASE("every thread is joined through main_thread::join", "[main-thread]")
{
  std::string found;
  for (const auto& file : sources())
  {
    const auto name = fs::relative(file, LIB).generic_string();
    if (EXEMPT.count(name) == 0 && std::regex_search(code(file), RAW))
    {
      found += name + " joins a thread itself. Use hkp::main_thread::join from main_thread.h\n";
    }
  }
  INFO(found);
  REQUIRE(found.empty());
}

TEST_CASE("no join exemption outlives its reason", "[main-thread]")
{
  for (const auto& [name, why] : EXEMPT)
  {
    INFO(name << ": " << why);
    REQUIRE(fs::exists(LIB / name));
    REQUIRE(std::regex_search(code(LIB / name), RAW));
  }
}
