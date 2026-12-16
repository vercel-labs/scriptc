#!/usr/bin/env node
// Fast pre-merge check for the relocated runtime sources.
//
// The native CLI ships packages/runtime as `lib/runtime-sources/{src,vendor}`
// (scripts/native-cli-assets.mts), and the sanitizer, executable and
// runtime-pack builds each compile those sources with their own include list.
// A source that includes a header one of those lists does not carry compiles
// nowhere: a missing `ssl_misc.h` failed the merge queue only 80 minutes into
// a relocated rebuild-emit run, while the same mistake is a syntax-only parse
// away in seconds.
//
// This script rebuilds the relocated layout in a temporary directory and runs
// `clang -fsyntax-only` over the runtime sources with every include list the
// three builds use:
//
//   runtime-pack  per-source vendor include (build.mjs's includeFlags)
//   executable    the union of the executable lane's unit includes
//   sanitizer     the executable union plus ASan / RC-audit defines
//
// It needs a C compiler and nothing else: no build, no artifacts, no network.
// The preflight and the code_quality job run it right after lint.
//
// usage: node scripts/check-relocated-runtime-headers.mjs [--require-compiler]
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  globSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { unitVendorIncludes } from "../packages/runtime-pack-common/scripts/unit-includes.mjs";
import { checkedRuntimeSources } from "./runtime-header-check-core.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const runtimeRoot = join(repoRoot, "packages/runtime");
const runtimeSrc = join(runtimeRoot, "src");
const vendorRoot = join(runtimeRoot, "vendor");

/** The C compiler. The native builds use `CC` (often `zig cc`); any driver
 * that speaks clang's flags works here. */
function compilerCommand() {
  const configured = process.env["CC"] ?? process.env["SCRIPTC_CC"];
  const words = configured === undefined ? ["clang"] : configured.split(/\s+/).filter(Boolean);
  return { command: words[0], prefix: words.slice(1) };
}

const vendor = {
  quickjs: join(vendorRoot, "quickjs-ng"),
  mbedtls: join(vendorRoot, "mbedtls"),
  zlib: join(vendorRoot, "zlib"),
  brotli: join(vendorRoot, "brotli", "c"),
  zstd: join(vendorRoot, "zstd"),
  sqlite: join(vendorRoot, "sqlite"),
  mlkem: join(vendorRoot, "mlkem-native"),
};

/** ICU is not vendored. The caches hold a fetched release as
 * `<cache>/icu4c-<version>-source/source/{common,i18n}` (the runtime-pack
 * build's node_modules cache and the compiler's vendor cache); an installed
 * pack holds the headers scr_intl.c includes under
 * `artifacts/vendor/icu/include/unicode`. Returns { dirs, where } or null. */
function icuIncludeDirs() {
  const vendorCache = process.env["SCRIPTC_TEST_VENDOR_CACHE_DIR"];
  const sourceTrees = [
    ...globSync(join(repoRoot, "node_modules/.cache/scriptc-icu-sources/icu4c-*-source/source")),
    ...globSync(join(repoRoot, "packages/runtime/vendor/.cache/icu4c-*-source/source")),
    ...(vendorCache === undefined ? [] : globSync(join(vendorCache, "icu4c-*-source/source"))),
  ];
  for (const source of sourceTrees.sort()) {
    if (existsSync(join(source, "common/unicode/utypes.h")))
      return { dirs: [join(source, "common"), join(source, "i18n")], where: source };
  }
  const includeRoots = globSync(join(repoRoot, "packages/runtime-*/artifacts/vendor/icu/include"));
  for (const include of includeRoots.sort()) {
    if (existsSync(join(include, "unicode/ubrk.h"))) return { dirs: [include], where: include };
  }
  return null;
}

/** The directories each vendor include key names, as the pack build
 * resolves them. */
function vendorIncludeDirs(key, icu) {
  switch (key) {
    case "quickjs":
      return [vendor.quickjs];
    case "mbedtls":
      return [join(vendor.mbedtls, "include")];
    case "zlib":
      return [vendor.zlib];
    case "brotli":
      return [join(vendor.brotli, "include")];
    case "zstd":
      return [join(vendor.zstd, "lib")];
    case "sqlite":
      return [vendor.sqlite];
    case "icu":
      return icu?.dirs ?? [];
    default:
      throw new Error(`unknown vendor include root ${key}`);
  }
}

/** Every header, relative to its vendor include root. A header resolved
 * outside the vendor tree with one of these suffixes is the host's copy,
 * not the build's: the check fails closed instead of passing on a machine
 * that happens to have zlib or mbedtls installed. */
function vendoredHeaderPaths(dirs) {
  const paths = new Set();
  const walk = (root, current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(root, path);
      else if (/\.(h|hh|hpp|inc)$/i.test(entry.name)) paths.add(relative(root, path));
    }
  };
  for (const dir of dirs) if (existsSync(dir)) walk(dir, dir);
  return paths;
}

/** The runtime sources the runtime-pack build compiles, grouped by the
 * per-source vendor include its includeFlags give them. Files without a
 * vendor include share the default group. */
function packGroups(sources, icu) {
  const groups = new Map([["default", { includes: [], sources: [] }]]);
  for (const source of sources) {
    const keys = unitVendorIncludes(source);
    if (keys.includes("icu") && icu === null) continue;
    const includes = keys.flatMap((key) => vendorIncludeDirs(key, icu));
    const name = keys.length === 0 ? "default" : keys.join("+");
    if (!groups.has(name)) groups.set(name, { includes, sources: [] });
    groups.get(name).sources.push(source);
  }
  return [...groups].map(([name, group]) => ({ name, ...group }));
}

/** The executable lane passes every selected unit's include flags to one
 * clang command, so its include list is the union of all of them; the
 * sanitizer lane compiles the same units with the same includes. */
function unionIncludes(icu) {
  return [
    vendor.quickjs,
    join(vendor.mbedtls, "include"),
    vendor.zlib,
    join(vendor.brotli, "include"),
    join(vendor.zstd, "lib"),
    vendor.sqlite,
    vendor.mlkem,
    join(vendor.mlkem, "src"),
    ...(icu?.dirs ?? []),
  ];
}

/** The executable lane's optional compile-time definitions (RUNTIME_DEFINES
 * in native/executable.ts) plus SCR_WORKERS: each one switches on code that
 * may name another header, so the check compiles the union. */
const RUNTIME_DEFINES = [
  "SCR_TEXT_DECODER_LEGACY",
  "SCR_WARNING_REPLACE",
  "SCR_PROMISE_REJECT_DYN",
  "SCR_GLOBAL_HOST_ABSENT",
  "SCR_JS_OBJECT_MODEL",
  "SCR_PROCESS_EXTRAS",
  "SCR_NET_SERVER_OFF",
  "SCR_HTTP_SERVER_META",
  "SCR_FS_FLAGS",
  "SCR_DYN_PROMISE_KEYS",
  "SCR_FN_MEMBER_PROPS",
  "SCR_CHILD_CP_OPTIONS",
  "SCR_STREAM_WRITE_ERRORS",
  "SCR_FS_STREAM_SIGNAL",
  "SCR_HANDLE_CLASSES",
  "SCR_WEB_BODIES",
  "SCR_YIN",
  "SCR_CHILD_ERR_FIELDS",
  "SCR_CHILD_STREAM_FLOW",
  "SCR_NODE_ISLANDS",
  "SCR_NODE_ISLAND_STDIO",
  "SCR_TTY_COLORS",
  "SCR_WORKERS",
];

// -H prints every header the parse opened, so the run can check that a
// vendored header came from the vendor tree and not from the host.
const commonFlags = ["-fsyntax-only", "-std=c11", "-D_GNU_SOURCE", "-pthread", "-H"];

function run(compiler, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(compiler.command, [...compiler.prefix, ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => resolve({ status: 127, stdout: "", stderr: String(error) }));
    child.on("close", (status) => resolve({ status: status ?? 1, stdout, stderr }));
  });
}

/** The compiler's own system include roots, from `-E -v` (the search list
 * between its two markers). Used to compare a host header's path relative to
 * a system root with the vendored header's path, instead of suffix matching
 * generic names like ryu's common.h. */
async function systemIncludeDirs(compiler) {
  const result = await run(compiler, ["-E", "-x", "c", "-v", "/dev/null"], repoRoot);
  const dirs = [];
  let inside = false;
  for (const line of result.stderr.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.endsWith("#include <...> search starts here:")) {
      inside = true;
      continue;
    }
    if (trimmed.startsWith("End of search list.")) break;
    if (!inside || trimmed === "") continue;
    dirs.push(trimmed.replace(/ \(framework directory\)$/, ""));
  }
  return dirs;
}

/** Header paths clang -H printed (".... /path/to/header"). */
function includedHeaders(stderr) {
  const headers = [];
  for (const line of stderr.split("\n")) {
    const match = /^\.+ (.+)$/.exec(line);
    if (match) headers.push(match[1]);
  }
  return headers;
}

function isInside(path, root) {
  return path === root || path.startsWith(root + "/");
}

async function main() {
  const requireCompiler = process.argv.includes("--require-compiler");
  const compiler = compilerCommand();
  const probe = await run(compiler, ["--version"], repoRoot);
  if (probe.status !== 0) {
    const message = `relocated runtime headers: no usable C compiler (${compiler.command}):\n${probe.stderr.trim()}`;
    if (requireCompiler) {
      console.error(message);
      process.exit(1);
    }
    console.log(`${message}\ninstall clang to run this check; skipped`);
    return;
  }

  const icu = icuIncludeDirs();
  const includeRoots = [
    vendor.quickjs,
    join(vendor.mbedtls, "include"),
    vendor.zlib,
    join(vendor.brotli, "include"),
    join(vendor.zstd, "lib"),
    vendor.sqlite,
    vendor.mlkem,
    join(vendor.mlkem, "src"),
    ...(icu?.dirs ?? []),
  ];
  const vendoredHeaders = vendoredHeaderPaths(includeRoots);
  const systemRoots = await systemIncludeDirs(compiler);
  // Say so when the ICU units are skipped: a cache path that stops matching
  // the fetcher's layout must not silently reduce the check to the others.
  if (icu === null)
    console.log(
      "relocated runtime headers: no ICU source cache or installed pack headers found; the ICU units are not checked",
    );
  const scratch = mkdtempSync(join(tmpdir(), "scriptc-relocated-headers-"));
  try {
    // The relocation itself: the shipped layout is lib/runtime-sources/
    // {src,vendor} beside the binary. Symlinks keep the check fast; include
    // resolution (quote includes first search the source's directory, then
    // -I) is the same as with a copy.
    const relocated = join(scratch, "lib/runtime-sources");
    cpSync(runtimeSrc, join(relocated, "src"), { recursive: true });
    symlinkSync(vendorRoot, join(relocated, "vendor"), "dir");
    const relocatedSrc = join(relocated, "src");

    // The unit tests (*.test.c) are not part of any build's source list.
    const sources = readdirSync(relocatedSrc)
      .filter((name) => name.endsWith(".c") && !name.endsWith(".test.c"))
      .sort();
    // The ICU units are compiled only by builds that ship ICU (the
    // linux-x64-gnu pack and an executable built with the Intl option).
    // Without ICU headers there is no include list to check them against.
    const checked = checkedRuntimeSources(sources, icu);
    const allSources = checked.map((name) => join(relocatedSrc, name));
    const union = unionIncludes(icu);
    const groups = [
      ...packGroups(checked, icu).map((group) => ({
        label: `runtime-pack ${group.name}`,
        flags: ["-I", relocatedSrc, ...group.includes.flatMap((dir) => ["-I", dir])],
        sources: group.sources.map((name) => join(relocatedSrc, name)),
      })),
      {
        label: "executable",
        flags: [
          "-I",
          relocatedSrc,
          ...union.flatMap((dir) => ["-I", dir]),
          ...RUNTIME_DEFINES.map((define) => `-D${define}`),
        ],
        sources: allSources,
      },
      {
        label: "sanitizer",
        flags: [
          "-I",
          relocatedSrc,
          ...union.flatMap((dir) => ["-I", dir]),
          ...RUNTIME_DEFINES.map((define) => `-D${define}`),
          "-DSCR_RC_AUDIT",
          "-O1",
          "-fsanitize=address",
        ],
        sources: allSources,
      },
    ];

    const started = Date.now();
    const failures = [];
    await Promise.all(
      groups.map(async (group) => {
        const result = await run(
          compiler,
          [...commonFlags, ...group.flags, ...group.sources],
          scratch,
        );
        if (result.status !== 0) {
          failures.push({
            label: group.label,
            output: result.stderr.trim() || result.stdout.trim(),
          });
          return;
        }
        // Fail closed on host headers: a vendored header resolved outside
        // the vendor tree means this host's /usr/include satisfied an include
        // the build's list should have carried (the false green the check
        // exists to prevent). A header absent everywhere already failed the
        // parse above.
        const violations = [];
        for (const header of includedHeaders(result.stderr)) {
          if (includeRoots.some((root) => isInside(header, root))) continue;
          const hostRel = systemRoots
            .filter((root) => isInside(header, root))
            .map((root) => relative(root, header));
          if (hostRel.some((rel) => vendoredHeaders.has(rel))) violations.push(header);
        }
        if (violations.length > 0) {
          failures.push({
            label: group.label,
            output:
              "vendored headers resolved outside the vendor tree (host copies):\n  " +
              [...new Set(violations)].join("\n  "),
          });
        }
      }),
    );
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (failures.length > 0) {
      console.error(
        "relocated runtime headers: the runtime does not parse with a build's include list",
      );
      for (const failure of failures) console.error(`\n[${failure.label}]\n${failure.output}`);
      process.exit(1);
    }
    console.log(
      `relocated runtime headers: ${checked.length} sources parsed by ${groups.length} build include lists in ${seconds}s`,
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

await main();
