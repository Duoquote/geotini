# The C tests, in plain C99. Each one is built twice, against the shared
# library and against the static one.
#
# vendor/cjson is cJSON 1.7.19 (https://github.com/DaveGamble/cJSON, MIT,
# license in vendor/cjson/LICENSE), unchanged. Only the tests use it, to
# read the conformance vectors and the library's GeoJSON output.

set(GEOTINI_VECTORS "${CMAKE_CURRENT_SOURCE_DIR}/../../../vectors")

add_library(geotini_test_cjson STATIC vendor/cjson/cJSON.c)
target_include_directories(geotini_test_cjson PUBLIC vendor/cjson)
set_target_properties(geotini_test_cjson PROPERTIES C_STANDARD 99 C_STANDARD_REQUIRED ON)
if(MSVC)
  target_compile_definitions(geotini_test_cjson PRIVATE _CRT_SECURE_NO_WARNINGS)
endif()

add_library(geotini_test_util STATIC util.c)
target_link_libraries(geotini_test_util PUBLIC geotini_test_cjson)
target_include_directories(geotini_test_util PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}" "${GEOTINI_INCLUDE_DIR}")

find_package(Threads REQUIRED)

set(_tests vectors bytes api fuzz threads)
foreach(_t IN LISTS _tests)
  foreach(_kind shared static)
    set(_exe "test_${_t}_${_kind}")
    add_executable(${_exe} "test_${_t}.c")
    target_link_libraries(${_exe} PRIVATE geotini_test_util geotini_${_kind})
    if(_t STREQUAL "threads")
      target_link_libraries(${_exe} PRIVATE Threads::Threads)
    endif()
    add_test(NAME "${_t}_${_kind}" COMMAND ${_exe} "${GEOTINI_VECTORS}")
    if(WIN32 AND _kind STREQUAL "shared")
      # Windows finds a DLL next to the program.
      add_custom_command(TARGET ${_exe} POST_BUILD
        COMMAND "${CMAKE_COMMAND}" -E copy_if_different "$<TARGET_FILE:geotini_shared>" "$<TARGET_FILE_DIR:${_exe}>"
        VERBATIM)
    endif()
    list(APPEND _targets ${_exe})
  endforeach()
endforeach()
list(APPEND _targets geotini_test_util)

foreach(_tgt IN LISTS _targets)
  set_target_properties(${_tgt} PROPERTIES C_STANDARD 99 C_STANDARD_REQUIRED ON C_EXTENSIONS OFF)
  if(MSVC)
    # /fp:precise never contracts a * b + c into a fused multiply-add
    # (SPEC.md section 17). The static library is built against the DLL
    # runtime, so the tests use it too.
    target_compile_options(${_tgt} PRIVATE /W4 /WX /fp:precise /wd4996)
    set_target_properties(${_tgt} PROPERTIES MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")
    target_compile_definitions(${_tgt} PRIVATE _CRT_SECURE_NO_WARNINGS)
  else()
    target_compile_options(${_tgt} PRIVATE -Wall -Wextra -Wpedantic -Werror -ffp-contract=off)
  endif()
endforeach()
set_target_properties(geotini_test_cjson PROPERTIES MSVC_RUNTIME_LIBRARY "MultiThreadedDLL")
