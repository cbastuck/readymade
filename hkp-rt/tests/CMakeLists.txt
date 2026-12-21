cmake_minimum_required(VERSION 3.15...3.31)

if(NOT HKP_RT_BUILD_TESTS)
  return()
endif()

find_package(Catch2 3 CONFIG QUIET)

if(NOT Catch2_FOUND)
  include(${CMAKE_CURRENT_LIST_DIR}/../../3rdparty/cmake/CPM.cmake)
  CPMAddPackage(
    NAME Catch2
    VERSION 3.6.0
    GIT_REPOSITORY https://github.com/catchorg/Catch2.git
    GIT_TAG v3.6.0
  )

  list(APPEND CMAKE_MODULE_PATH ${Catch2_SOURCE_DIR}/extras)
endif()

include(Catch)

function(hkp_ad_hoc_sign_target target)
  if(APPLE)
    find_program(CODESIGN_EXECUTABLE codesign)
    if(CODESIGN_EXECUTABLE)
      add_custom_command(TARGET ${target} POST_BUILD
        COMMAND ${CODESIGN_EXECUTABLE} --force --sign - $<TARGET_FILE:${target}>
        VERBATIM)
    endif()
  endif()
endfunction()

add_executable(hkp-rt-runtime-tests
  runtime_validation.test.cpp
  secrets.test.cpp
)
target_link_libraries(hkp-rt-runtime-tests PRIVATE hkp-rt-lib Catch2::Catch2WithMain)
target_compile_features(hkp-rt-runtime-tests PRIVATE cxx_std_20)
hkp_ad_hoc_sign_target(hkp-rt-runtime-tests)
catch_discover_tests(hkp-rt-runtime-tests)

add_executable(hkp-rt-service-tests
  service_base.test.cpp
  service_filter.test.cpp
  service_injector.test.cpp
  service_map.test.cpp
  expression.test.cpp
  service_static.test.cpp
  service_cache.test.cpp
  runtime_lifecycle.test.cpp
  runtime_edit.test.cpp
  runtime_concurrent_runs.test.cpp
  runtime_log.test.cpp
  service_stopper.test.cpp
  service_timer.test.cpp
  service_hold.test.cpp
  service_http_client_mount.test.cpp
  service_sub_service.test.cpp
  service_scopes.test.cpp
  service_shutdown.test.cpp
  service_tracks.test.cpp
  service_iterator.test.cpp
  service_gather.test.cpp
  call_report.test.cpp
  http_response_origin.test.cpp
  http_server_lifecycle.test.cpp
  http_stream.test.cpp
  http_connection.test.cpp
  stream_broadcast.test.cpp
  message.test.cpp
  service_audio_encode.test.cpp
  service_instrument.test.cpp
  service_peer_server.test.cpp
  service_websocket_writer.test.cpp
  service_websocket_client.test.cpp
  runtime_no_input.test.cpp
  service_asset.test.cpp
  runtime_output_sink.test.cpp
  runtime_context.test.cpp
  link_socket.test.cpp
  main_thread.test.cpp
  coordinator_links.test.cpp
  mounts.test.cpp
  secret_canary.test.cpp
  service_files.test.cpp
)
target_include_directories(hkp-rt-service-tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../lib/src)
target_link_libraries(hkp-rt-service-tests PRIVATE hkp-rt-lib hkp-rt-deps Catch2::Catch2WithMain)
target_compile_features(hkp-rt-service-tests PRIVATE cxx_std_20)
if(CMAKE_SYSTEM_NAME STREQUAL "Darwin")
  target_sources(hkp-rt-service-tests PRIVATE click_instrument.mm)
  set_source_files_properties(click_instrument.mm PROPERTIES COMPILE_FLAGS "-fobjc-arc")
endif()
hkp_ad_hoc_sign_target(hkp-rt-service-tests)
catch_discover_tests(hkp-rt-service-tests)

add_executable(hkp-rt-auth-tests
  auth.test.cpp
  standalone_config.test.cpp
  standalone_board.test.cpp
  origins.test.cpp
  server_origins.test.cpp
  egress.test.cpp
  egress_sources.test.cpp
  files.test.cpp
  files_sources.test.cpp
  join_sources.test.cpp
)
target_link_libraries(hkp-rt-auth-tests PRIVATE hkp-rt-lib hkp-rt-deps Catch2::Catch2WithMain)
# The source scans in egress_sources.test.cpp, files_sources.test.cpp and join_sources.test.cpp read the library's own files.
target_compile_definitions(hkp-rt-auth-tests PRIVATE HKP_RT_LIB_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../lib")
target_compile_features(hkp-rt-auth-tests PRIVATE cxx_std_20)
hkp_ad_hoc_sign_target(hkp-rt-auth-tests)
catch_discover_tests(hkp-rt-auth-tests)
