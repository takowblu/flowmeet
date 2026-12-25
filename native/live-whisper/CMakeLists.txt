cmake_minimum_required(VERSION 3.20)
project(flowmeet_live_whisper LANGUAGES CXX)

include(FetchContent)

option(FLOWMEET_ENABLE_RESOURCE_METRICS
  "Instrument the pinned Metal backend for benchmark-only GPU command-buffer timing"
  OFF
)

# Pin the actual release commit so the small C API surface below is reproducible.
FetchContent_Declare(whisper_cpp
  GIT_REPOSITORY https://github.com/ggml-org/whisper.cpp.git
  GIT_TAG a8d002cfd879315632a579e73f0148d06959de36
)

set(WHISPER_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(WHISPER_CURL OFF CACHE BOOL "" FORCE)
set(WHISPER_SDL2 OFF CACHE BOOL "" FORCE)
set(WHISPER_COREML OFF CACHE BOOL "" FORCE)
# GGML's host-native arm feature probe can select incompatible intrinsics on
# some Apple Silicon runners (i8mm was detected as unavailable while its
# quantized kernel was still compiled). Keep the portable runtime dispatch
# path so the same source build works across Intel and Apple Silicon hosts.
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)

FetchContent_MakeAvailable(whisper_cpp)

if(FLOWMEET_ENABLE_RESOURCE_METRICS)
  if(NOT APPLE OR NOT TARGET ggml-metal)
    message(FATAL_ERROR "FLOWMEET_ENABLE_RESOURCE_METRICS requires the Apple Metal backend")
  endif()

  set(FLOWMEET_METAL_METRICS_SOURCE "${whisper_cpp_SOURCE_DIR}/ggml/src/ggml-metal/ggml-metal.m")
  file(READ "${FLOWMEET_METAL_METRICS_SOURCE}" FLOWMEET_METAL_SOURCE_TEXT)
  string(FIND "${FLOWMEET_METAL_SOURCE_TEXT}" "FLOWMEET_METAL_GPU_COMMAND_BUFFER_NS" FLOWMEET_METAL_PATCHED)
  if(FLOWMEET_METAL_PATCHED EQUAL -1)
    execute_process(
      COMMAND git apply "${CMAKE_CURRENT_LIST_DIR}/patches/whisper-metal-gpu-time.patch"
      WORKING_DIRECTORY "${whisper_cpp_SOURCE_DIR}"
      RESULT_VARIABLE FLOWMEET_METAL_PATCH_RESULT
      ERROR_VARIABLE FLOWMEET_METAL_PATCH_ERROR
    )
    if(NOT FLOWMEET_METAL_PATCH_RESULT EQUAL 0)
      message(FATAL_ERROR "Could not apply benchmark-only Metal timing patch: ${FLOWMEET_METAL_PATCH_ERROR}")
    endif()
  endif()
endif()

add_executable(flowmeet-whisper-live main.cpp)
target_compile_features(flowmeet-whisper-live PRIVATE cxx_std_17)
target_link_libraries(flowmeet-whisper-live PRIVATE whisper)
