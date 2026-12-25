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
  set(VERITRIE_GIT_TAG "4b21eaf05e34715bfbe59f852c1971f7cc9da2335aa59b3cdb5f6bb435fd314b" CACHE STRING "Pinned VeriTrie 40-char commit SHA")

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
