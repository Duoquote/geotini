# Builds libgeotini with cargo and wraps it in CMake targets:
#
#   geotini::geotini   the shared library (geotini.dll, libgeotini.so, .dylib)
#   geotini::static    the static library, with the system libraries it needs
#
# Standalone, it also builds the C tests (ctest) and installs the libraries,
# include/geotini.h, geotini.pc and a geotiniConfig.cmake for find_package.
#
#   cmake -S src/c -B build -DCMAKE_BUILD_TYPE=Release
#   cmake --build build --config Release
#   ctest --test-dir build -C Release
#   cmake --install build --prefix /usr/local
#
# Or from another CMake project: add_subdirectory(path/to/geotini/src/c).
cmake_minimum_required(VERSION 3.16)
project(geotini VERSION 0.1.0 LANGUAGES C)

include(GNUInstallDirs)

if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
  set(_geotini_top ON)
else()
  set(_geotini_top OFF)
endif()
option(GEOTINI_BUILD_TESTS "Build the C tests" ${_geotini_top})
option(GEOTINI_INSTALL "Install the libraries, header, pkg-config and CMake files" ${_geotini_top})
set(GEOTINI_RUST_TARGET "" CACHE STRING "Rust target triple to build for, such as aarch64-pc-windows-msvc (empty: the host)")

find_program(CARGO cargo HINTS "$ENV{CARGO_HOME}/bin" "$ENV{HOME}/.cargo/bin" "$ENV{USERPROFILE}/.cargo/bin")
if(NOT CARGO)
  message(FATAL_ERROR "cargo not found: install Rust 1.81 or newer from https://rustup.rs")
endif()

# cargo always builds the release profile: the library is the same whatever
# CMAKE_BUILD_TYPE the C side uses.
set(_cargo_dir "${CMAKE_CURRENT_BINARY_DIR}/cargo")
set(_cargo_args build --release --locked --manifest-path "${CMAKE_CURRENT_SOURCE_DIR}/Cargo.toml" --target-dir "${_cargo_dir}")
if(GEOTINI_RUST_TARGET)
  list(APPEND _cargo_args --target "${GEOTINI_RUST_TARGET}")
  set(_out "${_cargo_dir}/${GEOTINI_RUST_TARGET}/release")
else()
  set(_out "${_cargo_dir}/release")
endif()

# File names, and the system libraries the static library needs. The lists
# are what `cargo rustc -- --print native-static-libs` prints for each
# platform; CI links the static tests with them on every runner. Newer Rust
# standard libraries on Windows also need synchronization.lib (WaitOnAddress).
if(WIN32 AND MSVC)
  set(GEOTINI_SHARED_FILE "geotini.dll")
  set(GEOTINI_IMPLIB_FILE "geotini.dll.lib")
  set(GEOTINI_STATIC_FILE "geotini.lib")
  set(GEOTINI_SYSTEM_LIBS kernel32 ntdll userenv ws2_32 dbghelp synchronization)
elseif(WIN32)
  # MinGW, with a *-pc-windows-gnu Rust target.
  set(GEOTINI_SHARED_FILE "geotini.dll")
  set(GEOTINI_IMPLIB_FILE "libgeotini.dll.a")
  set(GEOTINI_STATIC_FILE "libgeotini.a")
  set(GEOTINI_SYSTEM_LIBS kernel32 ntdll userenv ws2_32 dbghelp synchronization)
elseif(APPLE)
  set(GEOTINI_SHARED_FILE "libgeotini.dylib")
  set(GEOTINI_STATIC_FILE "libgeotini.a")
  set(GEOTINI_SONAME "@rpath/libgeotini.dylib")
  set(GEOTINI_SYSTEM_LIBS System c m)
else()
  set(GEOTINI_SHARED_FILE "libgeotini.so")
  set(GEOTINI_STATIC_FILE "libgeotini.a")
  set(GEOTINI_SONAME "libgeotini.so")
  set(GEOTINI_SYSTEM_LIBS gcc_s util rt pthread m dl c)
endif()

set(_byproducts "${_out}/${GEOTINI_SHARED_FILE}" "${_out}/${GEOTINI_STATIC_FILE}")
if(GEOTINI_IMPLIB_FILE)
  list(APPEND _byproducts "${_out}/${GEOTINI_IMPLIB_FILE}")
endif()

# cargo decides what to rebuild, so this runs on every build and costs
# little when nothing changed.
add_custom_target(geotini_cargo ALL
  COMMAND "${CARGO}" ${_cargo_args}
  BYPRODUCTS ${_byproducts}
  WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}"
  COMMENT "Building libgeotini with cargo"
  USES_TERMINAL
  VERBATIM)

set(GEOTINI_INCLUDE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/include")

add_library(geotini_shared SHARED IMPORTED GLOBAL)
set_target_properties(geotini_shared PROPERTIES
  IMPORTED_LOCATION "${_out}/${GEOTINI_SHARED_FILE}"
  INTERFACE_INCLUDE_DIRECTORIES "${GEOTINI_INCLUDE_DIR}")
if(GEOTINI_IMPLIB_FILE)
  set_target_properties(geotini_shared PROPERTIES IMPORTED_IMPLIB "${_out}/${GEOTINI_IMPLIB_FILE}")
endif()
if(GEOTINI_SONAME)
  set_target_properties(geotini_shared PROPERTIES IMPORTED_SONAME "${GEOTINI_SONAME}")
endif()
add_dependencies(geotini_shared geotini_cargo)

add_library(geotini_static STATIC IMPORTED GLOBAL)
set_target_properties(geotini_static PROPERTIES
  IMPORTED_LOCATION "${_out}/${GEOTINI_STATIC_FILE}"
  INTERFACE_INCLUDE_DIRECTORIES "${GEOTINI_INCLUDE_DIR}"
  INTERFACE_LINK_LIBRARIES "${GEOTINI_SYSTEM_LIBS}")
add_dependencies(geotini_static geotini_cargo)

add_library(geotini::geotini ALIAS geotini_shared)
add_library(geotini::static ALIAS geotini_static)

if(GEOTINI_BUILD_TESTS)
  enable_testing()
  add_subdirectory(tests)
endif()

if(GEOTINI_INSTALL)
  include(CMakePackageConfigHelpers)
  if(WIN32)
    install(FILES "${_out}/${GEOTINI_SHARED_FILE}" DESTINATION "${CMAKE_INSTALL_BINDIR}")
    install(FILES "${_out}/${GEOTINI_IMPLIB_FILE}" DESTINATION "${CMAKE_INSTALL_LIBDIR}")
    set(GEOTINI_SHARED_DIR "${CMAKE_INSTALL_BINDIR}")
  else()
    install(FILES "${_out}/${GEOTINI_SHARED_FILE}" DESTINATION "${CMAKE_INSTALL_LIBDIR}"
      PERMISSIONS OWNER_READ OWNER_WRITE OWNER_EXECUTE GROUP_READ GROUP_EXECUTE WORLD_READ WORLD_EXECUTE)
    set(GEOTINI_SHARED_DIR "${CMAKE_INSTALL_LIBDIR}")
  endif()
  install(FILES "${_out}/${GEOTINI_STATIC_FILE}" DESTINATION "${CMAKE_INSTALL_LIBDIR}")
  install(FILES include/geotini.h DESTINATION "${CMAKE_INSTALL_INCLUDEDIR}")

  # pkg-config: Libs links the shared library, Libs.private lists what the
  # static one needs (pkg-config --static).
  set(GEOTINI_PC_LIBS_PRIVATE "")
  foreach(_lib IN LISTS GEOTINI_SYSTEM_LIBS)
    string(APPEND GEOTINI_PC_LIBS_PRIVATE " -l${_lib}")
  endforeach()
  string(STRIP "${GEOTINI_PC_LIBS_PRIVATE}" GEOTINI_PC_LIBS_PRIVATE)
  # The prefix relative to the .pc file, so the install tree can move (and
  # `cmake --install --prefix` works).
  if(IS_ABSOLUTE "${CMAKE_INSTALL_LIBDIR}")
    set(GEOTINI_PC_PREFIX "${CMAKE_INSTALL_PREFIX}")
  else()
    file(RELATIVE_PATH _up "${CMAKE_CURRENT_BINARY_DIR}/p/${CMAKE_INSTALL_LIBDIR}/pkgconfig" "${CMAKE_CURRENT_BINARY_DIR}/p")
    string(REGEX REPLACE "/$" "" _up "${_up}")
    set(GEOTINI_PC_PREFIX "\${pcfiledir}/${_up}")
  endif()
  configure_file(geotini.pc.in "${CMAKE_CURRENT_BINARY_DIR}/geotini.pc" @ONLY)
  install(FILES "${CMAKE_CURRENT_BINARY_DIR}/geotini.pc" DESTINATION "${CMAKE_INSTALL_LIBDIR}/pkgconfig")

  set(GEOTINI_CMAKE_DIR "${CMAKE_INSTALL_LIBDIR}/cmake/geotini")
  set(GEOTINI_INCLUDE_INSTALL_DIR "${CMAKE_INSTALL_INCLUDEDIR}")
  set(GEOTINI_LIB_INSTALL_DIR "${CMAKE_INSTALL_LIBDIR}")
  configure_package_config_file(cmake/geotiniConfig.cmake.in
    "${CMAKE_CURRENT_BINARY_DIR}/geotiniConfig.cmake"
    INSTALL_DESTINATION "${GEOTINI_CMAKE_DIR}"
    PATH_VARS GEOTINI_INCLUDE_INSTALL_DIR GEOTINI_LIB_INSTALL_DIR GEOTINI_SHARED_DIR)
  # 0.x versions may change the ABI between minor versions.
  write_basic_package_version_file("${CMAKE_CURRENT_BINARY_DIR}/geotiniConfigVersion.cmake"
    COMPATIBILITY SameMinorVersion)
  install(FILES
    "${CMAKE_CURRENT_BINARY_DIR}/geotiniConfig.cmake"
    "${CMAKE_CURRENT_BINARY_DIR}/geotiniConfigVersion.cmake"
    DESTINATION "${GEOTINI_CMAKE_DIR}")
endif()
