enable_testing()

if(DEFINED IS_NATIVE)
  include(FetchContent)
  set(_nfoldx_local_veritrie "${CMAKE_SOURCE_DIR}/../veritrie")
  set(_default_local_veritrie OFF)
  if(EXISTS "${_nfoldx_local_veritrie}/CMakeLists.txt")
    set(_default_local_veritrie ON)
  endif()
  option(MUABASE_USE_LOCAL_VERITRIE "Use sibling ../veritrie checkout from nfoldx workspace" ${_default_local_veritrie})
  set(VERITRIE_GIT_REPOSITORY "https://github.com/nfoldx/veritrie.git" CACHE STRING "VeriTrie repository URL")
  set(VERITRIE_GIT_TAG "f4a90284fb1828a73c1ea3f233ea974b770f2efbde3665fb8b1f7f2dc8f133a6" CACHE STRING "Pinned VeriTrie 40-char commit SHA")

  if(MUABASE_USE_LOCAL_VERITRIE)
    add_subdirectory("${_nfoldx_local_veritrie}" "${CMAKE_BINARY_DIR}/veritrie")
  else()
    FetchContent_Declare(
      veritrie
      GIT_REPOSITORY ${VERITRIE_GIT_REPOSITORY}
      GIT_TAG        ${VERITRIE_GIT_TAG}
      GIT_SHALLOW    FALSE
    )
    FetchContent_MakeAvailable(veritrie)
  endif()
endif()

add_subdirectory(psio)
add_subdirectory(psibase)

if(DEFINED IS_NATIVE)
  add_subdirectory(debug_eos_vm)
  add_subdirectory(psibase_http)
  add_subdirectory(net)
endif()
