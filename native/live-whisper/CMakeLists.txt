cmake_minimum_required(VERSION 3.20)
project(flowmeet_live_whisper LANGUAGES CXX)

include(FetchContent)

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

add_executable(flowmeet-whisper-live main.cpp)
target_compile_features(flowmeet-whisper-live PRIVATE cxx_std_17)
target_link_libraries(flowmeet-whisper-live PRIVATE whisper)
