#!/usr/bin/env node
/* Builds the static LLVM 22.1.8 libraries and lld the macOS helper links
 * in process. The helper must carry no Homebrew dylib at run time, so lld is
 * built against LLVM built here with no shared libraries and no LLVM dylib.
 *
 *   node scripts/build-static-lld.mjs --source <llvm-project source> --prefix <dir>
 *     [--lto] [--jobs N]
 *
 * The llvm-dist workflow uses it for the macOS lld archives; CI builds it
 * into a runner-tool cache when the release archive is unavailable.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { LLVM_VERSION } from "../native/llvm-codegen/llvm-dist.mjs";

const { values } = parseArgs({
  options: {
    source: { type: "string" },
    prefix: { type: "string" },
    work: { type: "string" },
    lto: { type: "boolean", default: false },
    jobs: { type: "string", default: String(4) },
    help: { type: "boolean", default: false },
  },
});
if (values.help || values.source === undefined || values.prefix === undefined) {
  console.log(
    `Usage: node scripts/build-static-lld.mjs --source <llvm-project source> --prefix <dir> [--lto] [--work <dir>] [--jobs N]`,
  );
  process.exit(values.help ? 0 : 2);
}
const source = resolve(values.source);
if (
  !existsSync(join(source, "llvm/CMakeLists.txt")) ||
  !existsSync(join(source, "lld/CMakeLists.txt"))
)
  throw new Error(`${source} is not an llvm-project source tree with lld`);
const prefix = resolve(values.prefix);

/* lld reserves a full 4 KiB for every second-level page of __unwind_info,
 * while Apple's ld64 packs the page header and entries without that padding.
 * On a small executable the unused 3.5 KiB pushes __TEXT past its 64 KiB
 * page, growing the file by a whole 16 KiB page (hello: 131,248 B against
 * 114,704 B from ld64). Keep the pages compact so a bundled link has the
 * driver's size. */
function patchLldCompactUnwind(root) {
  const file = join(root, "lld/MachO/UnwindInfoSection.cpp");
  let text = readFileSync(file, "utf8");
  if (text.includes("page.byteCount =")) return;
  const edits = [
    {
      what: "second-level page size",
      from: `    } else {
      page.kind = UNWIND_SECOND_LEVEL_COMPRESSED;
    }
  }`,
      to: `    } else {
      page.kind = UNWIND_SECOND_LEVEL_COMPRESSED;
    }
    page.byteCount =
        page.kind == UNWIND_SECOND_LEVEL_COMPRESSED
            ? sizeof(unwind_info_compressed_second_level_page_header) +
                  page.entryCount * sizeof(uint32_t) +
                  page.localEncodings.size() * sizeof(uint32_t)
            : sizeof(unwind_info_regular_second_level_page_header) +
                  page.entryCount * 2 * sizeof(uint32_t);
  }`,
    },
    {
      what: "section size",
      from: `  unwindInfoSize =
      level2PagesOffset + secondLevelPages.size() * SECOND_LEVEL_PAGE_BYTES;`,
      to: `  uint64_t level2PagesBytes = 0;
  for (const SecondLevelPage &page : secondLevelPages)
    level2PagesBytes += page.byteCount;
  unwindInfoSize = level2PagesOffset + level2PagesBytes;`,
    },
    {
      what: "page offset",
      from: "    l2PagesOffset += SECOND_LEVEL_PAGE_BYTES;",
      to: "    l2PagesOffset += page.byteCount;",
    },
    {
      what: "page cursor",
      from: "    pp += SECOND_LEVEL_PAGE_WORDS;",
      to: "    pp += page.byteCount / sizeof(uint32_t);",
    },
  ];
  for (const edit of edits) {
    if (text.split(edit.from).length !== 2)
      throw new Error(`could not patch ${file}: expected one ${edit.what}`);
    text = text.replace(edit.from, edit.to);
  }
  writeFileSync(file, text);
}
patchLldCompactUnwind(source);
const work = resolve(values.work ?? mkdtempSync(join(tmpdir(), "scriptc-static-lld-")));
const build = join(work, "build");
mkdirSync(build, { recursive: true });

function run(command, args) {
  console.log(`$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { encoding: "utf8", stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${command} failed with status ${result.status}`);
}

const cc = process.env["CC"] ?? "clang";
const cxx = process.env["CXX"] ?? "clang++";
run("cmake", [
  "-S",
  join(source, "llvm"),
  "-B",
  build,
  "-G",
  "Ninja",
  "-DCMAKE_BUILD_TYPE=Release",
  "-DCMAKE_INSTALL_PREFIX=" + prefix,
  `-DCMAKE_C_COMPILER=${cc}`,
  `-DCMAKE_CXX_COMPILER=${cxx}`,
  "-DLLVM_ENABLE_PROJECTS=lld",
  "-DLLVM_TARGETS_TO_BUILD=X86;AArch64;WebAssembly",
  // No shared LLVM, no LLVM dylib: every component the helper links is an
  // archive this build installs beside lld's.
  "-DBUILD_SHARED_LIBS=OFF",
  "-DLLVM_BUILD_LLVM_DYLIB=OFF",
  "-DLLVM_LINK_LLVM_DYLIB=OFF",
  "-DLLVM_ENABLE_ASSERTIONS=OFF",
  "-DLLVM_ENABLE_ZLIB=OFF",
  "-DLLVM_ENABLE_ZSTD=OFF",
  "-DLLVM_ENABLE_TERMINFO=OFF",
  "-DLLVM_ENABLE_LIBXML2=OFF",
  "-DLLVM_ENABLE_LIBEDIT=OFF",
  "-DLLVM_ENABLE_LIBPFM=OFF",
  "-DLLVM_INCLUDE_TESTS=OFF",
  "-DLLVM_INCLUDE_EXAMPLES=OFF",
  "-DLLVM_INCLUDE_BENCHMARKS=OFF",
  "-DLLVM_INCLUDE_DOCS=OFF",
  "-DLLVM_BUILD_TOOLS=OFF",
  ...(values.lto ? ["-DLLVM_ENABLE_LTO=Thin"] : ["-DLLVM_ENABLE_LTO=OFF"]),
]);
run("cmake", ["--build", build, "--target", "install", "-j", values.jobs]);
if (!existsSync(join(prefix, "lib", "cmake", "lld", "LLDConfig.cmake")))
  throw new Error(`the lld build installed no LLVM ${LLVM_VERSION} lld package at ${prefix}`);
console.log(`built static LLVM ${LLVM_VERSION} and lld in ${prefix}`);
