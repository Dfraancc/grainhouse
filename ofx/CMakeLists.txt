# Windows build of the Grainhouse OFX node and its test (macOS uses ../build.sh).
#   cmake -S ofx -B build-ofx -A x64 && cmake --build build-ofx --config Release
# Output: build-ofx/Grainhouse.ofx.bundle/Contents/Win64/Grainhouse.ofx
cmake_minimum_required(VERSION 3.20)
cmake_policy(SET CMP0091 NEW)
project(grainhouse_ofx CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded") # static CRT: no Visual C++ redistributable needed on the user's machine

include(FetchContent)
set(ZLIB_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(ZLIB_BUILD_TESTING OFF CACHE BOOL "" FORCE)
FetchContent_Declare(zlib URL https://github.com/madler/zlib/releases/download/v1.3.1/zlib-1.3.1.tar.gz)
FetchContent_GetProperties(zlib)
if(NOT zlib_POPULATED)
  FetchContent_Populate(zlib)
  add_subdirectory(${zlib_SOURCE_DIR} ${zlib_BINARY_DIR} EXCLUDE_FROM_ALL)
endif()

set(OFX_SUPPORT openfx/Support/Library/ofxsCore.cpp openfx/Support/Library/ofxsImageEffect.cpp openfx/Support/Library/ofxsInteract.cpp
    openfx/Support/Library/ofxsLog.cpp openfx/Support/Library/ofxsMultiThread.cpp openfx/Support/Library/ofxsParams.cpp
    openfx/Support/Library/ofxsProperty.cpp openfx/Support/Library/ofxsPropertyValidation.cpp)

add_library(grainhouse_ofx SHARED grainhouse_ofx.cpp ${OFX_SUPPORT})
target_include_directories(grainhouse_ofx PRIVATE . openfx/include openfx/Support/include ${zlib_SOURCE_DIR} ${zlib_BINARY_DIR})
target_link_libraries(grainhouse_ofx PRIVATE zlibstatic)
target_compile_definitions(grainhouse_ofx PRIVATE NOMINMAX _USE_MATH_DEFINES _CRT_SECURE_NO_WARNINGS)
set_target_properties(grainhouse_ofx PROPERTIES OUTPUT_NAME Grainhouse SUFFIX ".ofx" PREFIX ""
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/Grainhouse.ofx.bundle/Contents/Win64"
  RUNTIME_OUTPUT_DIRECTORY_RELEASE "${CMAKE_BINARY_DIR}/Grainhouse.ofx.bundle/Contents/Win64"
  RUNTIME_OUTPUT_DIRECTORY_DEBUG "${CMAKE_BINARY_DIR}/Grainhouse.ofx.bundle/Contents/Win64")

add_executable(test_core test_core.cpp)
target_include_directories(test_core PRIVATE . ${zlib_SOURCE_DIR} ${zlib_BINARY_DIR})
target_link_libraries(test_core PRIVATE zlibstatic)
target_compile_definitions(test_core PRIVATE NOMINMAX _USE_MATH_DEFINES _CRT_SECURE_NO_WARNINGS)
