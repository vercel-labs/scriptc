cmake_minimum_required(VERSION 3.24)

set(SCRIPTC_PACKAGE_VERSION "0.0.0-dev" CACHE STRING
    "scriptc npm package version reported by the helper protocol")
set(SCRIPTC_DEFAULT_TARGET "arm64-apple-macosx14.0.0" CACHE STRING
    "Default target reported by the helper protocol")
set(SCRIPTC_DEFAULT_DATA_LAYOUT
    "e-m:o-p270:32:32-p271:32:32-p272:64:64-i64:64-i128:128-n32:64-S128-Fn32"
    CACHE STRING "Data layout for SCRIPTC_DEFAULT_TARGET")
set(SCRIPTC_TARGET_BACKENDS "AArch64;X86;WebAssembly" CACHE STRING
    "Semicolon-separated LLVM target backends compiled into the helper")
set(SCRIPTC_ALLOWED_TARGETS "arm64-apple-macosx14.0.0,x86_64-apple-macosx14.0.0,x86_64-unknown-linux-gnu,aarch64-unknown-linux-gnu,x86_64-unknown-linux-musl,aarch64-unknown-linux-musl,x86_64-pc-windows-msvc,aarch64-pc-windows-msvc,wasm32-unknown-wasi,arm64-apple-ios15.0.0,arm64-apple-ios15.0.0-simulator,aarch64-unknown-linux-android26" CACHE STRING
    "Comma-separated target triples accepted by this helper")
set(SCRIPTC_HELPER_ARCH "arm64" CACHE STRING
    "macOS architecture of the helper executable")
# LLVM's official Linux archives use the host libstdc++ and glibc ABIs. The
# Linux packages ship this process-isolated helper as a fully static host
# executable so it runs independently of the destination libc and libstdc++.
option(SCRIPTC_STATIC_LINUX_BUILD "Build a static Linux helper executable" OFF)
# The release Linux helpers link an LLVM built with ThinLTO and a profile of
# the helper's code generation (llvm-dist.mjs). Its archives hold bitcode, so
# the helper compiles and links with ThinLTO too, which needs clang and lld.
option(SCRIPTC_LLVM_THINLTO "Compile and link the helper with ThinLTO" OFF)
set(SCRIPTC_LLVM_PROFILE_USE "" CACHE FILEPATH
    "Indexed profile the helper's own sources are optimized with")
option(SCRIPTC_LLVM_PROFILE_GENERATE
       "Instrument the helper's sources to collect that profile" OFF)

# These must be cache variables before project() enables the Apple toolchain.
# A target property named OSX_DEPLOYMENT_TARGET is not recognized by CMake and
# silently leaves the executable at the build host/SDK's deployment version.
if(APPLE)
  set(CMAKE_OSX_ARCHITECTURES "${SCRIPTC_HELPER_ARCH}" CACHE STRING
      "Architectures for the macOS helper" FORCE)
  # Homebrew's pinned LLVM 22 bottle is built for macOS 15. The helper must
  # tell the truth about that host requirement; the objects it emits retain
  # their separate arm64-apple-macosx14.0.0 deployment target.
  set(CMAKE_OSX_DEPLOYMENT_TARGET "15.0" CACHE STRING
      "Minimum macOS version for the packaged helper" FORCE)
endif()

project(scriptc_llvm_codegen LANGUAGES C CXX)

if(CMAKE_C_COMPILER_TARGET MATCHES "linux-musl")
  set(SCRIPTC_STATIC_LINUX_BUILD ON)
endif()

# Official LLVM binary distributions retain zstd as an imported dependency in
# LLVMSupport. Resolve it before loading LLVM's exported targets so CMake never
# leaves an unresolved `zstd::libzstd_static` edge on Linux or Windows.
find_package(zstd CONFIG QUIET)

# LLVM's Linux archives retain ZLIB and zstd target edges in LLVMSupport. The
# static Linux helper flattens that imported graph below and appends portable library
# names explicitly, so use interface placeholders instead of embedding host
# library paths in the flattened graph.
if(SCRIPTC_STATIC_LINUX_BUILD AND NOT TARGET ZLIB::ZLIB)
  add_library(ZLIB::ZLIB INTERFACE IMPORTED)
endif()
if(SCRIPTC_STATIC_LINUX_BUILD AND NOT TARGET zstd::libzstd_static)
  add_library(zstd::libzstd_static INTERFACE IMPORTED)
endif()
if(SCRIPTC_STATIC_LINUX_BUILD AND NOT TARGET zstd::libzstd_shared)
  add_library(zstd::libzstd_shared INTERFACE IMPORTED)
endif()

find_package(LLVM 22.1.8 EXACT REQUIRED CONFIG)

# The Windows LLVM package builds LLVMWindowsManifest against libxml2 and
# exports that dependency, but ships neither libxml2 nor its CMake target.
# lld's COFF driver links the manifest merger, so the target must exist before
# the link graph is generated.
if(WIN32 AND TARGET LLVMWindowsManifest AND NOT TARGET LibXml2::LibXml2)
  find_package(LibXml2 CONFIG QUIET)
  if(NOT TARGET LibXml2::LibXml2)
    find_package(LibXml2 QUIET)
  endif()
  if(NOT TARGET LibXml2::LibXml2)
    message(FATAL_ERROR
      "lld's COFF driver links LLVMWindowsManifest, which needs libxml2; "
      "install libxml2 or set CMAKE_PREFIX_PATH to its install prefix")
  endif()
endif()

# lld's drivers run in process, so the helper needs lld's static libraries and
# headers from the same LLVM build. The release distribution is built with
# LLVM_ENABLE_PROJECTS=lld; a Homebrew llvm@22 plus lld@22 keg exports them
# from a sibling prefix, which LLD_DIR names.
# The lld used must come from the same LLVM install as LLVM_DIR: a driver
# compiler on PATH can pull a different prefix into CMake's search path.
if(LLD_DIR)
  find_package(LLD CONFIG QUIET PATHS "${LLD_DIR}" NO_DEFAULT_PATH)
endif()
if(NOT TARGET lldCommon AND LLVM_DIR)
  get_filename_component(SCRIPTC_LLVM_PREFIX "${LLVM_DIR}/../../.." ABSOLUTE)
  find_package(LLD CONFIG QUIET PATHS "${SCRIPTC_LLVM_PREFIX}/lib/cmake/lld" NO_DEFAULT_PATH)
endif()
if(NOT TARGET lldCommon)
  find_package(LLD CONFIG QUIET)
endif()
if(APPLE AND TARGET lldCommon)
  # A Homebrew lld bottle links lld as dylibs; the packaged helper must not
  # depend on Homebrew at run time. Its static archives come from the
  # llvm-dist release (lldDistAsset).
  get_target_property(SCRIPTC_LLD_COMMON_LOCATION lldCommon IMPORTED_LOCATION_RELEASE)
  if(NOT SCRIPTC_LLD_COMMON_LOCATION)
    get_target_property(SCRIPTC_LLD_COMMON_LOCATION lldCommon IMPORTED_LOCATION)
  endif()
  if(SCRIPTC_LLD_COMMON_LOCATION MATCHES "\\.dylib$")
    message(FATAL_ERROR
      "the lld found at ${SCRIPTC_LLD_COMMON_LOCATION} is a shared library; set "
      "LLD_DIR to the static lld libraries built by the llvm-dist workflow")
  endif()
endif()

# Only the drivers this host can link for scriptc. lld's ELF driver covers
# Linux glibc and musl; Mach-O covers macOS; the COFF and MinGW drivers cover
# Windows; every host can emit WebAssembly.
if(WIN32)
  set(SCRIPTC_LLD_DRIVERS COFF MinGW Wasm)
elseif(APPLE)
  set(SCRIPTC_LLD_DRIVERS MachO Wasm)
else()
  set(SCRIPTC_LLD_DRIVERS ELF Wasm)
endif()
set(SCRIPTC_LLD_LIBS)
# Archives found by path rather than an imported target. A static build passes
# these on their own, since there is no interface graph to flatten for them.
set(SCRIPTC_LLD_ARCHIVES)
set(SCRIPTC_LLD_DEFINES)
foreach(SCRIPTC_LLD_DRIVER IN LISTS SCRIPTC_LLD_DRIVERS)
  string(TOUPPER "${SCRIPTC_LLD_DRIVER}" SCRIPTC_LLD_DRIVER_UPPER)
  set(SCRIPTC_LLD_TARGET "lld${SCRIPTC_LLD_DRIVER}")
  if(TARGET "${SCRIPTC_LLD_TARGET}")
    list(APPEND SCRIPTC_LLD_LIBS "${SCRIPTC_LLD_TARGET}")
  else()
    find_library(SCRIPTC_LLD_${SCRIPTC_LLD_DRIVER_UPPER}_LIB
      NAMES "${SCRIPTC_LLD_TARGET}"
      HINTS ${LLVM_LIBRARY_DIRS})
    if(NOT SCRIPTC_LLD_${SCRIPTC_LLD_DRIVER_UPPER}_LIB)
      message(FATAL_ERROR
        "the helper needs lld's ${SCRIPTC_LLD_TARGET} static library from the same "
        "LLVM ${LLVM_VERSION} build; install lld's development files or set LLD_DIR")
    endif()
    list(APPEND SCRIPTC_LLD_LIBS "${SCRIPTC_LLD_${SCRIPTC_LLD_DRIVER_UPPER}_LIB}")
    list(APPEND SCRIPTC_LLD_ARCHIVES "${SCRIPTC_LLD_${SCRIPTC_LLD_DRIVER_UPPER}_LIB}")
  endif()
  list(APPEND SCRIPTC_LLD_DEFINES "SCRIPTC_LLD_${SCRIPTC_LLD_DRIVER_UPPER}=1")
endforeach()
if(TARGET lldCommon)
  list(APPEND SCRIPTC_LLD_LIBS lldCommon)
else()
  find_library(SCRIPTC_LLD_COMMON_LIB NAMES lldCommon HINTS ${LLVM_LIBRARY_DIRS})
  if(NOT SCRIPTC_LLD_COMMON_LIB)
    message(FATAL_ERROR
      "the helper needs lld's lldCommon static library from the same LLVM "
      "${LLVM_VERSION} build; install lld's development files or set LLD_DIR")
  endif()
  list(APPEND SCRIPTC_LLD_LIBS "${SCRIPTC_LLD_COMMON_LIB}")
  list(APPEND SCRIPTC_LLD_ARCHIVES "${SCRIPTC_LLD_COMMON_LIB}")
endif()

# LLVM's exported Support target names zstd's shared target even when the
# selected LLVM components are static. The npm sidecar must not retain a
# Homebrew zstd dylib dependency.
if(TARGET zstd::libzstd_shared AND TARGET zstd::libzstd_static)
  get_target_property(SCRIPTC_ZSTD_STATIC zstd::libzstd_static IMPORTED_LOCATION_RELEASE)
  if(NOT SCRIPTC_ZSTD_STATIC)
    get_target_property(SCRIPTC_ZSTD_STATIC zstd::libzstd_static IMPORTED_LOCATION)
  endif()
  if(SCRIPTC_ZSTD_STATIC)
    set_target_properties(zstd::libzstd_shared PROPERTIES
      IMPORTED_LOCATION "${SCRIPTC_ZSTD_STATIC}"
      IMPORTED_LOCATION_RELEASE "${SCRIPTC_ZSTD_STATIC}"
    )
  endif()
endif()

add_executable(scriptc-llvm-codegen
  src/cache.cpp
  src/cpu-copies.cpp
  src/diagnostics.cpp
  src/emit.cpp
  src/link.cpp
  # LLVM 22.1.8's MemoryDependenceAnalysis with llvm/llvm-project#223456,
  # linked in place of LLVMAnalysis's copy (see the file's header).
  src/llvm/MemoryDependenceAnalysis.cpp
  src/main.cpp
  src/partition.cpp
  src/profile-blocks.cpp
  src/profile.cpp
  src/runtime-import.cpp
  src/runtime-unit.cpp
  src/server.cpp
  src/target.cpp
)

target_compile_features(scriptc-llvm-codegen PRIVATE cxx_std_17)
target_include_directories(scriptc-llvm-codegen PRIVATE ${LLVM_INCLUDE_DIRS} ${LLD_INCLUDE_DIRS})
target_compile_definitions(scriptc-llvm-codegen PRIVATE
  ${LLVM_DEFINITIONS}
  ${SCRIPTC_LLD_DEFINES}
  SCRIPTC_PACKAGE_VERSION="${SCRIPTC_PACKAGE_VERSION}"
)
# The official Linux and Windows LLVM archives are commonly built with RTTI
# disabled. Mixing RTTI modes turns otherwise ordinary virtual typeinfo into
# an unresolved link symbol when the helper links those static components.
if(NOT LLVM_ENABLE_RTTI)
  if(MSVC)
    target_compile_options(scriptc-llvm-codegen PRIVATE /GR-)
  else()
    target_compile_options(scriptc-llvm-codegen PRIVATE -fno-rtti)
  endif()
endif()

foreach(SCRIPTC_TARGET_BACKEND IN LISTS SCRIPTC_TARGET_BACKENDS)
  if(SCRIPTC_TARGET_BACKEND STREQUAL "AArch64")
    list(APPEND SCRIPTC_LLVM_TARGET_LIBS AArch64CodeGen AArch64AsmParser)
    target_compile_definitions(scriptc-llvm-codegen PRIVATE SCRIPTC_ENABLE_AARCH64=1)
  elseif(SCRIPTC_TARGET_BACKEND STREQUAL "X86")
    list(APPEND SCRIPTC_LLVM_TARGET_LIBS X86CodeGen X86AsmParser)
    target_compile_definitions(scriptc-llvm-codegen PRIVATE SCRIPTC_ENABLE_X86=1)
  elseif(SCRIPTC_TARGET_BACKEND STREQUAL "WebAssembly")
    list(APPEND SCRIPTC_LLVM_TARGET_LIBS WebAssemblyCodeGen WebAssemblyAsmParser)
    target_compile_definitions(scriptc-llvm-codegen PRIVATE SCRIPTC_ENABLE_WEBASSEMBLY=1)
  else()
    message(FATAL_ERROR "unsupported SCRIPTC_TARGET_BACKENDS entry: ${SCRIPTC_TARGET_BACKEND}")
  endif()
endforeach()

# The WebAssembly target machine emits either an object or final wasm module,
# but LLVM's normal `CodeGen` component remains the shared driver interface.
# Keep the backend list canonical in the protocol rather than relying on the
# host's installed LLVM target registry.

string(REPLACE ";" "," SCRIPTC_TARGET_BACKENDS_JSON "${SCRIPTC_TARGET_BACKENDS}")
target_compile_definitions(scriptc-llvm-codegen PRIVATE
  SCRIPTC_DEFAULT_TARGET="${SCRIPTC_DEFAULT_TARGET}"
  SCRIPTC_DEFAULT_DATA_LAYOUT="${SCRIPTC_DEFAULT_DATA_LAYOUT}"
  SCRIPTC_TARGET_BACKENDS="${SCRIPTC_TARGET_BACKENDS_JSON}"
  SCRIPTC_ALLOWED_TARGETS="${SCRIPTC_ALLOWED_TARGETS}"
)

if(SCRIPTC_STATIC_LINUX_BUILD)
  # CMake's imported LLVM targets carry transitive archive interfaces that
  # duplicate most of this large static graph. Flatten it to one absolute
  # archive path per target for the Linux release link.
  function(scriptc_collect_llvm_target target)
    if(target STREQUAL "ZLIB::ZLIB" OR target MATCHES "^zstd::")
      return()
    endif()
    get_property(seen GLOBAL PROPERTY SCRIPTC_LLVM_LINK_SEEN)
    if(target IN_LIST seen)
      return()
    endif()
    set_property(GLOBAL APPEND PROPERTY SCRIPTC_LLVM_LINK_SEEN "${target}")

    get_target_property(dependencies "${target}" INTERFACE_LINK_LIBRARIES)
    if(dependencies AND NOT dependencies MATCHES "-NOTFOUND$")
      foreach(dependency IN LISTS dependencies)
        if(dependency MATCHES "^\\$<")
          continue()
        elseif(TARGET "${dependency}")
          scriptc_collect_llvm_target("${dependency}")
        elseif(NOT dependency STREQUAL "optimized" AND NOT dependency STREQUAL "debug")
          set_property(GLOBAL APPEND PROPERTY SCRIPTC_LLVM_LINK_SYSTEM_LIBS "${dependency}")
        endif()
      endforeach()
    endif()

    # Static linkers need each dependent archive before the archives that
    # satisfy it. Appending after the recursive walk gives post-order; the
    # final reversal below turns the diamond graph into dependent-first order.
    get_target_property(location "${target}" IMPORTED_LOCATION_RELEASE)
    if(NOT location OR location MATCHES "-NOTFOUND$")
      get_target_property(location "${target}" IMPORTED_LOCATION)
    endif()
    if(NOT location OR location MATCHES "-NOTFOUND$")
      # Distribution packages can export RELWITHDEBINFO rather than RELEASE.
      get_target_property(configurations "${target}" IMPORTED_CONFIGURATIONS)
      foreach(configuration IN LISTS configurations)
        string(TOUPPER "${configuration}" configuration)
        get_target_property(location "${target}" "IMPORTED_LOCATION_${configuration}")
        if(location AND NOT location MATCHES "-NOTFOUND$")
          break()
        endif()
      endforeach()
    endif()
    if(location AND NOT location MATCHES "-NOTFOUND$")
      set_property(GLOBAL APPEND PROPERTY SCRIPTC_LLVM_LINK_LIBS "${location}")
    endif()
  endfunction()

  # lld's drivers use these components in addition to the helper's own; an
  # archive found by path carries no interface list to add them.
  set(SCRIPTC_LLD_LLVM_COMPONENTS
    BinaryFormat Demangle DTLTO MC Object Option TargetParser TextAPI)
  # The installed lld's drivers name every backend the archive was built for;
  # an archive found by path has no interface list that would add them.
  if(SCRIPTC_LLD_ARCHIVES)
    foreach(target IN LISTS LLVM_TARGETS_TO_BUILD)
      foreach(suffix CodeGen AsmParser Desc Disassembler Info Utils)
        if(TARGET "LLVM${target}${suffix}")
          list(APPEND SCRIPTC_LLD_LLVM_COMPONENTS "${target}${suffix}")
        endif()
      endforeach()
    endforeach()
  endif()
  if(WIN32)
    list(APPEND SCRIPTC_LLD_LLVM_COMPONENTS WindowsDriver WindowsManifest)
  endif()
  set(SCRIPTC_LLVM_LINK_ROOTS ${SCRIPTC_LLVM_TARGET_LIBS} BitReader BitWriter IRReader LTO Linker Passes ProfileData TransformUtils ${SCRIPTC_LLD_LLVM_COMPONENTS})
  # lld's archives join the same flattened graph: they are built from this
  # LLVM's sources and satisfy the helper's lldMain entry points.
  list(APPEND SCRIPTC_LLVM_LINK_ROOTS ${SCRIPTC_LLD_LIBS})
  foreach(component IN LISTS SCRIPTC_LLVM_LINK_ROOTS)
    if(TARGET "LLVM${component}")
      scriptc_collect_llvm_target("LLVM${component}")
    elseif(TARGET "${component}")
      scriptc_collect_llvm_target("${component}")
    endif()
  endforeach()
  get_property(SCRIPTC_LLVM_LIBS GLOBAL PROPERTY SCRIPTC_LLVM_LINK_LIBS)
  get_property(SCRIPTC_LLVM_SYSTEM_LIBS GLOBAL PROPERTY SCRIPTC_LLVM_LINK_SYSTEM_LIBS)
  list(REMOVE_DUPLICATES SCRIPTC_LLVM_LIBS)
  list(REVERSE SCRIPTC_LLVM_LIBS)
  list(REMOVE_DUPLICATES SCRIPTC_LLVM_SYSTEM_LIBS)
  # lld's archives are already in the flattened list. Passing its imported
  # targets to the link would re-add the whole interface graph after the
  # flatten, shared-library edges included, and a -static link cannot take
  # those. Archives found by path have no interface to flatten and stay.
  set(SCRIPTC_LLD_LIBS ${SCRIPTC_LLD_ARCHIVES})
  # Paths and shared-library names the imported graph named are host inputs a
  # static executable cannot carry; the portable names below cover the two
  # archives LLVMSupport actually reads. Z3 is attached by some distributions
  # and never used here.
  list(FILTER SCRIPTC_LLVM_SYSTEM_LIBS EXCLUDE REGEX
    "[/\\]|\\.(so(\\.[0-9.]+)?|dylib|dll)$|^(lib)?([zZ]3|z|zstd)([.].*)?$")
  list(APPEND SCRIPTC_LLVM_SYSTEM_LIBS z zstd)
else()
  llvm_map_components_to_libnames(SCRIPTC_LLVM_LIBS
    ${SCRIPTC_LLVM_TARGET_LIBS}
    BitReader
    BitWriter
    CodeGen
    Core
    Coroutines
    IRReader
    LTO
    Linker
    Passes
    ProfileData
    Support
    Target
    TransformUtils
  )
  # lld's drivers call these components too; add the ones this LLVM has.
  set(SCRIPTC_LLD_LLVM_COMPONENTS
    BinaryFormat Demangle DTLTO MC Object Option TargetParser TextAPI)
  if(SCRIPTC_LLD_ARCHIVES)
    foreach(target IN LISTS LLVM_TARGETS_TO_BUILD)
      foreach(suffix CodeGen AsmParser Desc Disassembler Info Utils)
        if(TARGET "LLVM${target}${suffix}")
          list(APPEND SCRIPTC_LLD_LLVM_COMPONENTS "${target}${suffix}")
        endif()
      endforeach()
    endforeach()
  endif()
  foreach(component IN LISTS SCRIPTC_LLD_LLVM_COMPONENTS)
    if(TARGET "LLVM${component}")
      list(APPEND SCRIPTC_LLVM_LIBS "LLVM${component}")
    endif()
  endforeach()
  if(WIN32)
    foreach(component WindowsDriver WindowsManifest)
      if(TARGET "LLVM${component}")
        list(APPEND SCRIPTC_LLVM_LIBS "LLVM${component}")
      endif()
    endforeach()
  endif()
  list(REMOVE_DUPLICATES SCRIPTC_LLVM_LIBS)
endif()
target_link_libraries(scriptc-llvm-codegen PRIVATE
  ${SCRIPTC_LLD_LIBS} ${SCRIPTC_LLVM_LIBS} ${SCRIPTC_LLVM_SYSTEM_LIBS})

if(SCRIPTC_LLVM_THINLTO)
  target_compile_options(scriptc-llvm-codegen PRIVATE -flto=thin)
  # The thin link optimizes and compiles all of LLVM's code the helper
  # reaches; the cache makes a relink after a helper edit incremental.
  target_link_options(scriptc-llvm-codegen PRIVATE
    -flto=thin
    -fuse-ld=lld
    "LINKER:--thinlto-jobs=all"
    "LINKER:--thinlto-cache-dir=${CMAKE_BINARY_DIR}/thinlto-cache"
  )
endif()
if(SCRIPTC_LLVM_PROFILE_USE)
  # The profile covers LLVM's sources and the helper's. Functions it does
  # not cover, or whose control flow changed since, are optimized without it.
  target_compile_options(scriptc-llvm-codegen PRIVATE
    "-fprofile-use=${SCRIPTC_LLVM_PROFILE_USE}"
    -Wno-profile-instr-unprofiled
    -Wno-profile-instr-out-of-date
  )
endif()
if(SCRIPTC_LLVM_PROFILE_GENERATE)
  target_compile_options(scriptc-llvm-codegen PRIVATE -fprofile-generate)
  target_link_options(scriptc-llvm-codegen PRIVATE -fprofile-generate)
endif()

if(APPLE)
  # Homebrew's static LLVM archives contain broad component object files.
  # Export only the process entry point so archive-global LLVM symbols do not
  # become roots, then discard functions/data the small helper protocol cannot
  # reach. This also keeps the result stable across LLVM bottle layouts whose
  # static archives expose different sets of global symbols.
  target_link_options(scriptc-llvm-codegen PRIVATE
    "LINKER:-exported_symbol,_main"
    "LINKER:-dead_strip"
    # Homebrew's unversioned LLVM 22 bottle adds Z3 as an unconditional
    # transitive dylib even though this helper never reaches the solver. Drop
    # unused dylibs so the npm sidecar remains runnable without Homebrew.
    "LINKER:-dead_strip_dylibs"
  )
endif()
