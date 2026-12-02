# Builds main.c against an installed libgeotini, twice: shared and static.
#   cmake -S tests/consumer -B build-consumer -DCMAKE_PREFIX_PATH=<install prefix>
cmake_minimum_required(VERSION 3.16)
project(geotini_consumer LANGUAGES C)

find_package(geotini 0.1 CONFIG REQUIRED)

add_executable(consumer_shared main.c)
target_link_libraries(consumer_shared PRIVATE geotini::geotini)

add_executable(consumer_static main.c)
target_link_libraries(consumer_static PRIVATE geotini::static)

if(MSVC)
  # The static library is built against the DLL C runtime.
  set_target_properties(consumer_static PROPERTIES MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")
endif()
if(WIN32)
  add_custom_command(TARGET consumer_shared POST_BUILD
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different "$<TARGET_FILE:geotini::geotini>" "$<TARGET_FILE_DIR:consumer_shared>"
    VERBATIM)
else()
  # Find the installed shared library at run time.
  get_target_property(_lib geotini::geotini IMPORTED_LOCATION)
  get_filename_component(_dir "${_lib}" DIRECTORY)
  set_target_properties(consumer_shared PROPERTIES BUILD_RPATH "${_dir}")
endif()
