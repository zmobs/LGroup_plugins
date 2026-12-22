cmake_minimum_required(VERSION 3.16)
project(keyboard_music_sidecar LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_executable(keyboard-music-host
  main.cpp
  keyboard_music_audio.cpp
  keyboard_music_audio.h
)

target_compile_definitions(keyboard-music-host PRIVATE UNICODE _UNICODE NOMINMAX)
target_compile_options(keyboard-music-host PRIVATE /W4 /utf-8 /Brepro)
# 静态 CRT：用户机器不装 VC Runtime 也能启动。
set_property(TARGET keyboard-music-host PROPERTY
  MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
target_link_libraries(keyboard-music-host PRIVATE winmm)

install(TARGETS keyboard-music-host RUNTIME DESTINATION .)
