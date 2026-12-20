cmake_minimum_required(VERSION 3.15...3.31)
project(hkp-rt-lib VERSION 1.0 LANGUAGES CXX)

option(BUILD_MAC_INTEL "Build for intel architecture on Apple Silicon" OFF)

if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
endif()

if(CMAKE_SYSTEM_NAME STREQUAL "Darwin")
  set(PLATFORM_SRC src/services/core_audio.cpp)

  # Check if CMAKE_OSX_ARCHITECTURES is already set by parent (e.g., via arch -x86_64)
  if(CMAKE_OSX_ARCHITECTURES)
    message("Using parent-specified architecture: ${CMAKE_OSX_ARCHITECTURES}")
  elseif(BUILD_MAC_INTEL)
    message("Building for Intel architecture on Apple Silicon")
    set(CMAKE_OSX_ARCHITECTURES "x86_64")
  else()
    message("Building for Apple Silicon")
    set(CMAKE_OSX_ARCHITECTURES "arm64")
  endif()
endif()

if(IOS)
  # iOS: arm64 only; no desktop audio capture service (add mobile CoreAudio impl here if needed)
  message(STATUS "hkp-rt-lib: building for iOS (arm64)")
  set(CMAKE_OSX_ARCHITECTURES "arm64")
endif()

if(CMAKE_SYSTEM_NAME STREQUAL "Darwin" AND NOT IOS)
  set(_HKP_PLUGINS_DEFAULT ON)
else()
  set(_HKP_PLUGINS_DEFAULT OFF)
endif()
option(HKP_PLUGINS_ENABLED "Enable native audio plugin hosting (AU on macOS)" ${_HKP_PLUGINS_DEFAULT})

if(CMAKE_SYSTEM_NAME STREQUAL "Darwin" AND NOT IOS)
  list(APPEND PLATFORM_SRC src/common/main_thread_mac.mm src/common/latency_critical_mac.mm)
  set_source_files_properties(src/common/main_thread_mac.mm src/common/latency_critical_mac.mm
    PROPERTIES COMPILE_FLAGS "-fobjc-arc")
endif()

if(HKP_PLUGINS_ENABLED AND CMAKE_SYSTEM_NAME STREQUAL "Darwin" AND NOT IOS)
  message(STATUS "hkp-rt-lib: Audio Unit plugin hosting enabled")
  list(APPEND PLATFORM_SRC src/plugin/audio_plugin_au.mm src/plugin/editor_window_mac.mm)
  set_source_files_properties(src/plugin/audio_plugin_au.mm src/plugin/editor_window_mac.mm
    PROPERTIES COMPILE_FLAGS "-fobjc-arc")
  list(APPEND PLATFORM_DEFINES "HKP_AU_PLUGINS_ENABLED=1")
  set(_HKP_AU_PLUGINS ON)
endif()

option(ENABLE_FFMPEG "Enable FFMPEG support" ON)

if (AVCPP_FOUND AND ENABLE_FFMPEG)
    set (PLATFORM_SRC ${PLATFORM_SRC} 
          src/services/ffmpeg/ffmpeg.cpp 
          src/services/ffmpeg/detail.cpp 
    )
    set (PLATFORM_DEFINES ${PLATFORM_DEFINES} "AVCPP_FOUND")

    add_subdirectory(hkp-bundles) # bundles depend on ffmpeg
endif()

if(CMAKE_SYSTEM_NAME STREQUAL "Windows")
endif()

# ── mp4-to-wav service (fdk-aac + minimp4) ────────────────────────────────────
# fdk-aac is found via find_package() in 3rdparty/CMakeLists.txt, where vcpkg's
# CMAKE_PREFIX_PATH is active.  IMPORTED targets created there are globally
# visible, so we check for the target here rather than re-running find_*.
# Disabled on iOS: the iOS vcpkg manifest intentionally omits fdk-aac.
if(NOT IOS)
    if(VCPKG_INSTALLED_DIR AND VCPKG_TARGET_TRIPLET)
        find_package(fdk-aac CONFIG QUIET
            HINTS "${VCPKG_INSTALLED_DIR}/${VCPKG_TARGET_TRIPLET}"
        )
    endif()
    if(TARGET FDK-AAC::fdk-aac)
        message(STATUS "hkp-rt-lib: mp4-to-wav service enabled")
        list(APPEND PLATFORM_SRC src/services/mp4_to_wav.cpp src/services/mp4_to_wav.h)
        list(APPEND PLATFORM_DEFINES "HKP_MP4_TO_WAV_ENABLED")
        set(_HKP_MP4_TO_WAV ON)
    else()
        message(STATUS "hkp-rt-lib: mp4-to-wav service disabled (fdk-aac not found; run ./3rdparty/vcpkg/vcpkg install then rm build/CMakeCache.txt)")
    endif()
endif()

# ── mp3 encoding for audio-encode (LAME) ─────────────────────────────────────
# Found the way fdk-aac is above. Without it, audio-encode still registers and
# encodes wav; mp3 reports that it is not compiled in. macOS only for now: the
# mobile manifests do not carry mp3lame.
if(NOT IOS AND NOT ANDROID)
    if(VCPKG_INSTALLED_DIR AND VCPKG_TARGET_TRIPLET)
        find_package(mp3lame CONFIG QUIET
            HINTS "${VCPKG_INSTALLED_DIR}/${VCPKG_TARGET_TRIPLET}"
        )
    endif()
    if(TARGET mp3lame::mp3lame)
        message(STATUS "hkp-rt-lib: audio-encode mp3 enabled (LAME)")
        list(APPEND PLATFORM_DEFINES "HKP_MP3_ENABLED")
        set(_HKP_MP3 ON)
    else()
        message(STATUS "hkp-rt-lib: audio-encode mp3 disabled (mp3lame not found; add it to the vcpkg manifest and rm build/CMakeCache.txt)")
    endif()
endif()

add_library(${PROJECT_NAME} STATIC)
target_sources(${PROJECT_NAME}
    PRIVATE
      src/common/websocket_server_session.cpp
      src/runtime.cpp
      src/assets.cpp
      src/registry.cpp
      src/service.cpp
      src/sub_runtime.cpp
      src/app.cpp
      src/coordinator_links.cpp
      src/discovery/discovery.cpp
      src/http/auth.cpp
      src/http/server.cpp
      src/http/front_door.cpp
      src/types/models.cpp 
      src/types/message.cpp
      src/types/data.cpp 
      src/types/ringbuffer.cpp
      src/common/websocket_server_listener.cpp      
      src/common/websocket_client_session.cpp
      src/common/link_socket.cpp
      src/common/link_socket.h
      src/common/main_thread.cpp
      src/common/latency_critical.cpp
      #services
      src/common/inja.h
      src/common/websocket_server.cpp
      src/services/static.cpp
      src/services/http_client.cpp
      src/services/http_server/http_server.cpp
      src/services/http_server/http_server_subservices.cpp
      src/services/http_server/http_server_impl.cpp
      src/services/http_server/http_listener.cpp
      src/services/http_server/http_session.cpp
      src/services/http_server/http_stream_listener.cpp
      src/services/http_server/endpoint_connection.cpp
      src/services/http_server/connection_session.cpp
      src/services/http_client.cpp
      src/services/text_generation.cpp
      src/services/speech_to_text.cpp
      src/services/text_to_speech.cpp
      src/services/audio_encode.cpp
      src/plugin/audio_plugin.cpp
      src/services/instrument.cpp
      src/services/tts_inflect.cpp
      src/services/websocket_writer.cpp
      src/services/peer_server/peer_registry.cpp
      src/services/peer_server/peer_ws_session.cpp
      src/services/peer_server/peer_server_session.cpp
      src/services/peer_server/peer_server_listener.cpp
      src/services/websocket_server_service.h
      src/services/filesystem.h
      src/services/map.h
      src/services/filter.h
      src/services/cache.h
      ${PLATFORM_SRC}
)

target_link_libraries(${PROJECT_NAME} PUBLIC hkp-rt-deps)
target_compile_features(${PROJECT_NAME} PRIVATE cxx_std_20)
set_target_properties(${PROJECT_NAME} PROPERTIES CXX_STANDARD 20 CXX_EXTENSIONS OFF CXX_STANDARD_REQUIRED ON)

if(CMAKE_SYSTEM_NAME STREQUAL "Linux" AND NOT ANDROID)
  target_compile_definitions(${PROJECT_NAME} PUBLIC "IS_LINUX" ${PLATFORM_DEFINES} CROW_USE_BOOST=1)
endif()

if(ANDROID)
  # Android is POSIX/Linux-like: it reuses the getifaddrs + BSD-socket paths, so
  # define IS_LINUX alongside IS_ANDROID. discoveryPlatformName() checks
  # IS_ANDROID first and reports "android". No CoreFoundation/frameworks here;
  # liblog provides __android_log_print for native logging.
  target_compile_definitions(${PROJECT_NAME} PUBLIC "IS_ANDROID" "IS_LINUX" ${PLATFORM_DEFINES} CROW_USE_BOOST=1)
  find_library(ANDROID_LOG_LIB log)
  target_link_libraries(${PROJECT_NAME} PUBLIC ${ANDROID_LOG_LIB})
endif()
if(CMAKE_SYSTEM_NAME STREQUAL "Darwin")
  target_compile_definitions(${PROJECT_NAME} PUBLIC "IS_MACOS" ${PLATFORM_DEFINES} CROW_USE_BOOST=1)
  find_library(COREFOUNDATION_FRAMEWORK CoreFoundation REQUIRED)
  target_link_libraries(${PROJECT_NAME} PUBLIC ${COREFOUNDATION_FRAMEWORK})
endif()

if(CMAKE_SYSTEM_NAME STREQUAL "Windows")
  target_compile_definitions(${PROJECT_NAME} PUBLIC "IS_WINDOWS" ${PLATFORM_DEFINES} CROW_USE_BOOST=1)
  add_definitions(-D_WIN32_WINNT=0x0600)
  target_compile_options(${PROJECT_NAME} PRIVATE /bigobj)
  # ws2_32: Winsock; iphlpapi: GetAdaptersAddresses (LAN discovery interface enumeration).
  target_link_libraries(${PROJECT_NAME} PUBLIC ws2_32 iphlpapi)
endif()

if(IOS)
  target_compile_definitions(${PROJECT_NAME} PUBLIC "IS_IOS" "IS_APPLE" ${PLATFORM_DEFINES} CROW_USE_BOOST=1)
  find_library(COREFOUNDATION_FRAMEWORK CoreFoundation REQUIRED)
  target_link_libraries(${PROJECT_NAME} PUBLIC ${COREFOUNDATION_FRAMEWORK})
endif()

if(_HKP_MP3)
  target_link_libraries(${PROJECT_NAME} PRIVATE mp3lame::mp3lame)
endif()

if(_HKP_MP4_TO_WAV)
  # fdk-aac IMPORTED target carries its own include dirs and library path.
  target_link_libraries(${PROJECT_NAME} PRIVATE FDK-AAC::fdk-aac)
endif()

if(CMAKE_SYSTEM_NAME STREQUAL "Darwin" AND NOT IOS)
  target_link_libraries(${PROJECT_NAME} PUBLIC "-framework AppKit")
endif()

if(_HKP_AU_PLUGINS)
  target_link_libraries(${PROJECT_NAME} PUBLIC
    "-framework AVFAudio"
    "-framework CoreAudioKit"
    "-framework Foundation"
  )
endif()

target_include_directories(${PROJECT_NAME}
    PRIVATE
        # where the library itself will look for its internal headers
        ${CMAKE_CURRENT_SOURCE_DIR}/src
    PUBLIC
        # where top-level project will look for the library's public headers
        $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
        # where external projects will look for the library's public headers
        $<INSTALL_INTERFACE:${CMAKE_INSTALL_INCLUDEDIR}>
)