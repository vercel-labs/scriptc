import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { NativeLinkPlan } from "./link-plan.js";
import { driverArgsWithoutTarget } from "./link-plan-core.js";
import {
  hostNativeLinkerTriple,
  linkNativeExecutable,
  platformLinkerCandidates,
  runtimeSymbolOrderRequired,
  selectPlatformLinker,
} from "./linker.js";
import { LINUX_ARM64_GNU_TARGET, LINUX_X64_GNU_TARGET, type NativeTargetSpec } from "./targets.js";

const directories: string[] = [];
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

/** A directory whose tools are the test's own files, so a driver is present
 * or absent exactly as the test says. */
function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "scriptc-linker-fallback-"));
  directories.push(root);
  return root;
}

function tool(path: string, body = "#!/bin/sh\nexit 0\n"): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  chmodSync(path, 0o755);
  return path;
}

/** Runs `run` with exactly these environment values, then restores the
 * process environment. A link resolves its driver from process.env. */
async function withEnv<T>(
  values: Record<string, string | undefined>,
  run: () => Promise<T>,
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(values)) {
    saved.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await run();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

const LINUX_HOST_TARGET: NativeTargetSpec | null =
  process.arch === "x64"
    ? LINUX_X64_GNU_TARGET
    : process.arch === "arm64"
      ? LINUX_ARM64_GNU_TARGET
      : null;

/** The triple an x86_64 Linux host links, the target the resolution check uses. */
const HOST_X86_64_TRIPLE = "x86_64-unknown-linux-gnu";

const LINUX_HOST = {
  platform: "linux",
  defaultLinker: "clang",
  linkerTargetTriple: "x86_64-unknown-linux-gnu",
};

test("a link tries the target's driver, then CC, cc, and gcc", () => {
  expect(platformLinkerCandidates({}, "clang")).toEqual(["clang", "cc", "gcc"]);
  expect(platformLinkerCandidates({ CC: "/opt/gcc" }, "clang")).toEqual([
    "clang",
    "/opt/gcc",
    "cc",
    "gcc",
  ]);
  // A CC value that names its own driver twice is one candidate.
  expect(platformLinkerCandidates({ CC: "cc" }, "clang")).toEqual(["clang", "cc", "gcc"]);
  // CC with arguments is not one driver spelling, so it is not a candidate.
  expect(platformLinkerCandidates({ CC: "ccache gcc" }, "clang")).toEqual(["clang", "cc", "gcc"]);
  // Only a clang-first target has a host C compiler to fall back to.
  expect(platformLinkerCandidates({}, "zig")).toEqual(["zig"]);
});

test.skipIf(process.platform === "win32")("a resolved driver wins in that order", () => {
  const root = fixture();
  const empty = join(root, "empty");
  const host = join(root, "host");
  const withClang = join(root, "with-clang");
  const custom = join(root, "custom", "gcc");
  const gccOnly = join(root, "gcc-only");
  mkdirSync(empty);
  tool(custom);
  tool(join(gccOnly, "gcc"));
  for (const directory of [host, withClang]) {
    tool(join(directory, "cc"));
    tool(join(directory, "gcc"));
  }
  tool(join(withClang, "clang"));
  // Nothing resolves: the target's own driver keeps the missing-driver error.
  expect(selectPlatformLinker({ PATH: empty }, LINUX_HOST, HOST_X86_64_TRIPLE)).toEqual({
    linker: "clang",
    nativeHostDriver: false,
  });
  // cc comes before gcc.
  expect(selectPlatformLinker({ PATH: host }, LINUX_HOST, HOST_X86_64_TRIPLE)).toEqual({
    linker: "cc",
    nativeHostDriver: true,
  });
  expect(selectPlatformLinker({ PATH: gccOnly }, LINUX_HOST, HOST_X86_64_TRIPLE)).toEqual({
    linker: "gcc",
    nativeHostDriver: true,
  });
  // $CC comes before either, when it resolves.
  expect(selectPlatformLinker({ PATH: host, CC: custom }, LINUX_HOST, HOST_X86_64_TRIPLE)).toEqual({
    linker: custom,
    nativeHostDriver: true,
  });
  // An unresolvable $CC falls through to cc.
  expect(
    selectPlatformLinker(
      { PATH: host, CC: join(root, "missing", "gcc") },
      LINUX_HOST,
      HOST_X86_64_TRIPLE,
    ),
  ).toEqual({
    linker: "cc",
    nativeHostDriver: true,
  });
  // The target's own driver still comes first.
  expect(
    selectPlatformLinker({ PATH: withClang, CC: custom }, LINUX_HOST, HOST_X86_64_TRIPLE),
  ).toEqual({
    linker: "clang",
    nativeHostDriver: false,
  });
  // An explicit driver is used as chosen, resolved or not.
  expect(
    selectPlatformLinker(
      { PATH: empty, SCRIPTC_LINKER: "wrapper" },
      LINUX_HOST,
      HOST_X86_64_TRIPLE,
    ),
  ).toEqual({
    linker: "wrapper",
    nativeHostDriver: false,
  });
});

test.skipIf(process.platform === "win32")(
  "a $CC wrapper belongs to the family its own --version names",
  () => {
    const root = fixture();
    const bin = join(root, "bin");
    tool(join(bin, "cc"));
    // A wrapper around GCC under a name that says nothing about its family.
    // The probe reads GCC's banner, so the wrapper is the host C compiler
    // standing in for the target's driver.
    const gccWrapper = wrapper(root, "toolchain-cc", GCC_VERSION_BANNER);
    expect(
      selectPlatformLinker({ PATH: bin, CC: gccWrapper }, LINUX_HOST, HOST_X86_64_TRIPLE),
    ).toEqual({ linker: gccWrapper, nativeHostDriver: true });
    // The target guard covers $CC as well: a host x64 GCC wrapper does not
    // link an aarch64 target any more than a `gcc` on PATH does.
    expect(
      selectPlatformLinker(
        { PATH: bin, CC: gccWrapper },
        { ...LINUX_HOST, linkerTargetTriple: "aarch64-unknown-linux-gnu" },
        HOST_X86_64_TRIPLE,
      ),
    ).toEqual({ linker: "clang", nativeHostDriver: false });
    // A wrapper around Clang is not a host C compiler: it takes the target
    // triple, so the link keeps the target pair and may select lld.
    const clangWrapper = wrapper(root, "toolchain-clang", CLANG_VERSION_BANNER);
    expect(
      selectPlatformLinker({ PATH: bin, CC: clangWrapper }, LINUX_HOST, HOST_X86_64_TRIPLE),
    ).toEqual({ linker: clangWrapper, nativeHostDriver: false });
  },
);

test.skipIf(process.platform === "win32")(
  "a $CC wrapper whose --version banner goes only to stderr still names its family",
  () => {
    const root = fixture();
    const bin = join(root, "bin");
    tool(join(bin, "cc"));
    // Some GCC builds and wrappers print their banner to stderr. A successful
    // probe that answers on that stream still names GCC, so the wrapper is the
    // host C compiler even under a name that says nothing about its family.
    const gccWrapper = wrapper(root, "toolchain-cc", GCC_STDERR_VERSION_BANNER);
    expect(
      selectPlatformLinker({ PATH: bin, CC: gccWrapper }, LINUX_HOST, HOST_X86_64_TRIPLE),
    ).toEqual({ linker: gccWrapper, nativeHostDriver: true });
    // The same holds the other way: a wrapper a GCC spelling covers that
    // answers with Clang's banner on stderr is a Clang driver, and keeps the
    // target pair. Only the banner decides, not the spelling and not the
    // stream it answers on.
    const clangWrapper = wrapper(root, "gcc", CLANG_STDERR_VERSION_BANNER);
    expect(
      selectPlatformLinker({ PATH: bin, CC: clangWrapper }, LINUX_HOST, HOST_X86_64_TRIPLE),
    ).toEqual({ linker: clangWrapper, nativeHostDriver: false });
  },
);

test.skipIf(process.platform === "win32")(
  "a wrapper whose selected driver changes is read again for the next link",
  () => {
    const root = fixture();
    const bin = join(root, "bin");
    tool(join(bin, "cc"));
    // A toolchain wrapper runs the driver it selects at run time, the way a
    // switch between installed compilers moves the compiler behind it. The
    // wrapper file itself is the same for both links.
    const selected = join(root, "toolchains", "selected-cc");
    const toolchain = tool(
      join(root, "toolchains", "toolchain-cc"),
      `#!/bin/sh\nexec "${selected}" "$@"\n`,
    );
    tool(selected, `#!/bin/sh\n${GCC_VERSION_BANNER}`);
    expect(
      selectPlatformLinker({ PATH: bin, CC: toolchain }, LINUX_HOST, HOST_X86_64_TRIPLE),
    ).toEqual({ linker: toolchain, nativeHostDriver: true });
    // The same wrapper now runs Clang, and its answer is the only one this
    // link may use. A classification kept from the wrapper's own file would
    // still call it the host C compiler and drop the target pair from a Clang
    // link line.
    tool(selected, `#!/bin/sh\n${CLANG_VERSION_BANNER}`);
    expect(
      selectPlatformLinker({ PATH: bin, CC: toolchain }, LINUX_HOST, HOST_X86_64_TRIPLE),
    ).toEqual({ linker: toolchain, nativeHostDriver: false });
  },
);

test.skipIf(process.platform === "win32")(
  "a driver file that cannot be started does not mask one that can",
  () => {
    const root = fixture();
    const bin = join(root, "bin");
    // A `clang` left behind without its execute bit is present on PATH, but a
    // spawn cannot start it, so `cc` behind it is the driver.
    unrunnable(join(bin, "clang"));
    tool(join(bin, "cc"));
    expect(selectPlatformLinker({ PATH: bin }, LINUX_HOST, HOST_X86_64_TRIPLE)).toEqual({
      linker: "cc",
      nativeHostDriver: true,
    });
    // A $CC naming an unrunnable file falls through the same way.
    const unrunnableWrapper = unrunnable(join(root, "toolchains", "cc-wrapper"));
    expect(
      selectPlatformLinker({ PATH: bin, CC: unrunnableWrapper }, LINUX_HOST, HOST_X86_64_TRIPLE),
    ).toEqual({ linker: "cc", nativeHostDriver: true });
  },
);

test.skipIf(process.platform === "win32")(
  "a cross target without clang keeps the missing-clang error",
  () => {
    const root = fixture();
    const bin = join(root, "bin");
    tool(join(bin, "gcc"));
    // The host x86_64 gcc links x86_64 objects, not aarch64 ones.
    expect(
      selectPlatformLinker(
        { PATH: bin },
        { ...LINUX_HOST, linkerTargetTriple: "aarch64-unknown-linux-gnu" },
        "x86_64-unknown-linux-gnu",
      ),
    ).toEqual({ linker: "clang", nativeHostDriver: false });
    // macOS needs the SDK-driven clang even when a C compiler is on PATH.
    expect(
      selectPlatformLinker(
        { PATH: bin },
        {
          platform: "darwin",
          defaultLinker: "clang",
          linkerTargetTriple: "arm64-apple-macosx14.0.0",
        },
      ),
    ).toEqual({ linker: "clang", nativeHostDriver: false });
  },
);

test("the host triple is the ABI a host C compiler links", () => {
  expect(hostNativeLinkerTriple("linux", "x64")).toBe("x86_64-unknown-linux-gnu");
  expect(hostNativeLinkerTriple("linux", "arm64")).toBe("aarch64-unknown-linux-gnu");
  expect(hostNativeLinkerTriple("darwin", "arm64")).toBeNull();
  expect(hostNativeLinkerTriple("win32", "x64")).toBeNull();
  expect(hostNativeLinkerTriple("linux", "ia32")).toBeNull();
});

test("a host C compiler's link line drops the target pairs", () => {
  expect(
    driverArgsWithoutTarget([
      "-target",
      "x86_64-unknown-linux-gnu",
      "-pthread",
      "-Wl,--gc-sections",
      "-Wl,-z,relro,-z,now",
    ]),
  ).toEqual(["-pthread", "-Wl,--gc-sections", "-Wl,-z,relro,-z,now"]);
  expect(driverArgsWithoutTarget(["-target=wasm32-wasi", "-mexec-model=reactor"])).toEqual([
    "-mexec-model=reactor",
  ]);
  expect(driverArgsWithoutTarget(["--target", "aarch64-linux-gnu", "-lm"])).toEqual(["-lm"]);
  expect(driverArgsWithoutTarget(["-Wl,-s"])).toEqual(["-Wl,-s"]);
  // A trailing pair names no triple, and the rest of the line survives.
  expect(driverArgsWithoutTarget(["-Wl,-s", "-target"])).toEqual(["-Wl,-s"]);
});

/** A link plan over an empty runtime pack: the link under test is the driver
 * invocation, and nothing here needs a real pack. */
function fakePlan(root: string, target: NativeTargetSpec): NativeLinkPlan {
  const pack = join(root, "pack");
  mkdirSync(pack, { recursive: true });
  const programObject = join(root, "program.o");
  writeFileSync(programObject, "");
  mkdirSync(join(root, "out"), { recursive: true });
  return {
    target,
    outputPath: join(root, "out", "program"),
    inputs: [programObject],
    optimization: "release",
    systemLibraries: ["m"],
    driverFlags: [
      "-target",
      target.linkerTargetTriple,
      "-pthread",
      "-Wl,--gc-sections",
      "-Wl,-z,relro,-z,now",
    ],
    dependencyPaths: [],
    programObjectDependencies: [],
    runtimePack: {
      root: pack,
      manifestPath: join(pack, "runtime-pack.json"),
      manifest: {} as NativeLinkPlan["runtimePack"]["manifest"],
      flavor: "release",
      features: {} as NativeLinkPlan["runtimePack"]["features"],
      runtimeObjects: [],
      archives: [],
      dataFiles: [],
      headerFiles: [],
      systemLibraries: [],
      dependencyPaths: [],
      sourceDependencies: [],
      selectedRuntimeArtifacts: [],
      selectedArchiveArtifacts: [],
      selectedDataArtifacts: [],
      selectedHeaderArtifacts: [],
      selectedSysrootArtifacts: [],
    },
  };
}

/** A driver that records its link line and writes the executable `-o` names. */
const RECORDING_DRIVER_BODY = `: > "$SCRIPTC_TEST_LINK_ARGV"
out=
previous=
for arg in "$@"; do
  printf '%s\\n' "$arg" >> "$SCRIPTC_TEST_LINK_ARGV"
  if [ "$previous" = "-o" ]; then out=$arg; fi
  previous=$arg
done
printf 'executable' > "$out"
`;

const RECORDING_DRIVER = `#!/bin/sh
${RECORDING_DRIVER_BODY}`;

/** A GCC banner, as a wrapper around GCC prints it for `--version`. */
const GCC_VERSION_BANNER = `if [ "$1" = "--version" ]; then
  printf 'gcc (Ubuntu 13.2.0-23ubuntu4) 13.2.0\\n'
  printf 'Copyright (C) 2023 Free Software Foundation, Inc.\\n'
  exit 0
fi
`;

/** A Clang banner, as a wrapper around Clang prints it for `--version`. */
const CLANG_VERSION_BANNER = `if [ "$1" = "--version" ]; then
  printf 'Ubuntu clang version 18.1.3 (1ubuntu1)\\n'
  exit 0
fi
`;

/** A GCC banner printed only to stderr, as some GCC builds and wrappers do. */
const GCC_STDERR_VERSION_BANNER = `if [ "$1" = "--version" ]; then
  printf 'gcc (Ubuntu 13.2.0-23ubuntu4) 13.2.0\\n' >&2
  printf 'Copyright (C) 2023 Free Software Foundation, Inc.\\n' >&2
  exit 0
fi
`;

/** A Clang banner printed only to stderr, as some wrappers do. */
const CLANG_STDERR_VERSION_BANNER = `if [ "$1" = "--version" ]; then
  printf 'Ubuntu clang version 18.1.3 (1ubuntu1)\\n' >&2
  exit 0
fi
`;

/** A driver under a name that names no compiler family, as `$CC` may be. */
function wrapper(root: string, name: string, banner: string, body = "exit 0\n"): string {
  return tool(join(root, "toolchains", name), `#!/bin/sh\n${banner}${body}`);
}

/** A file present in a directory but not runnable, as a `clang` left behind by
 * an incomplete install is. */
function unrunnable(path: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "#!/bin/sh\nexit 0\n");
  chmodSync(path, 0o644);
  return path;
}

test.skipIf(process.platform !== "linux" || LINUX_HOST_TARGET === null)(
  "a Linux link without clang links with the host C compiler",
  async () => {
    const target = LINUX_HOST_TARGET;
    if (target === null) return;
    const root = fixture();
    const bin = join(root, "bin");
    const argvFile = join(root, "link-argv");
    tool(join(bin, "gcc"), RECORDING_DRIVER);
    const plan = fakePlan(root, target);
    await withEnv(
      { PATH: bin, CC: undefined, SCRIPTC_LINKER: undefined, SCRIPTC_TEST_LINK_ARGV: argvFile },
      () => linkNativeExecutable(plan),
    );
    // The link ran, and the driver produced the executable it named.
    expect(readFileSync(plan.outputPath, "utf8")).toBe("executable");
    const argv = readFileSync(argvFile, "utf8").trim().split("\n");
    // GCC has no `-target`, and the rest of the target's link line survives.
    expect(argv).not.toContain("-target");
    expect(argv).not.toContain(target.linkerTargetTriple);
    expect(argv).not.toContain("-fuse-ld=lld");
    expect(argv).toEqual(
      expect.arrayContaining(["-pthread", "-Wl,--gc-sections", "-Wl,-z,relro,-z,now", "-lm"]),
    );
  },
);

test.skipIf(process.platform !== "linux" || LINUX_HOST_TARGET === null)(
  "a Linux link with the target's own driver keeps the target pairs",
  async () => {
    const target = LINUX_HOST_TARGET;
    if (target === null) return;
    const root = fixture();
    const bin = join(root, "bin");
    const argvFile = join(root, "link-argv");
    tool(join(bin, "clang"), RECORDING_DRIVER);
    const plan = fakePlan(root, target);
    await withEnv(
      { PATH: bin, CC: undefined, SCRIPTC_LINKER: undefined, SCRIPTC_TEST_LINK_ARGV: argvFile },
      () => linkNativeExecutable(plan),
    );
    // clang states the target itself, so the link line keeps the pair.
    const argv = readFileSync(argvFile, "utf8").trim().split("\n");
    expect(argv[argv.indexOf("-target") + 1]).toBe(target.linkerTargetTriple);
  },
);

test.skipIf(process.platform !== "linux" || LINUX_HOST_TARGET === null)(
  "a Linux link with no driver at all keeps the missing-clang error",
  async () => {
    const target = LINUX_HOST_TARGET;
    if (target === null) return;
    const root = fixture();
    const empty = join(root, "empty");
    mkdirSync(empty);
    const plan = fakePlan(root, target);
    await expect(
      withEnv({ PATH: empty, CC: undefined, SCRIPTC_LINKER: undefined }, () =>
        linkNativeExecutable(plan),
      ),
    ).rejects.toThrow('cannot run the link driver "clang"');
  },
);

test.skipIf(process.platform !== "linux" || LINUX_HOST_TARGET === null)(
  "a Linux link through a $CC wrapper drops the clang-only flags",
  async () => {
    const target = LINUX_HOST_TARGET;
    if (target === null) return;
    const root = fixture();
    const bin = join(root, "bin");
    const argvFile = join(root, "link-argv");
    // A wrapper around GCC that reports GCC's banner and records its link
    // line. Its name is not one the host C compiler spellings cover.
    const gccWrapper = wrapper(root, "toolchain-cc", GCC_VERSION_BANNER, RECORDING_DRIVER_BODY);
    const plan = fakePlan(root, target);
    await withEnv(
      { PATH: bin, CC: gccWrapper, SCRIPTC_LINKER: undefined, SCRIPTC_TEST_LINK_ARGV: argvFile },
      () => linkNativeExecutable(plan),
    );
    expect(readFileSync(plan.outputPath, "utf8")).toBe("executable");
    const argv = readFileSync(argvFile, "utf8").trim().split("\n");
    // GCC has no `-target`, and a GCC driver does not select lld.
    expect(argv).not.toContain("-target");
    expect(argv).not.toContain(target.linkerTargetTriple);
    expect(argv).not.toContain("-fuse-ld=lld");
    expect(argv).toEqual(
      expect.arrayContaining(["-pthread", "-Wl,--gc-sections", "-Wl,-z,relro,-z,now", "-lm"]),
    );
  },
);

/** `zig cc` as a link driver: it answers `--version` as clang, records every
 * invocation, and fails on a target query with an `unknown` vendor. */
const ZIG_DRIVER = `#!/bin/sh
${CLANG_VERSION_BANNER}printf 'run\\n' >> "$SCRIPTC_TEST_LINK_RUNS"
previous=
for arg in "$@"; do
  case "$previous $arg" in
    "-target "*-unknown-*)
      printf "error: unable to parse target query '%s': UnknownOperatingSystem\\n" "$arg" >&2
      exit 1
      ;;
  esac
  previous=$arg
done
${RECORDING_DRIVER_BODY}`;

test.skipIf(process.platform !== "linux" || LINUX_HOST_TARGET === null)(
  "an explicit Zig driver that rejects the host triple links without -target for the baseline CPU",
  async () => {
    const target = LINUX_HOST_TARGET;
    if (target === null) return;
    const root = fixture();
    const argvFile = join(root, "link-argv");
    const runsFile = join(root, "link-runs");
    const zigcc = tool(join(root, "bin", "zigcc"), ZIG_DRIVER);
    const plan = fakePlan(root, target);
    await withEnv(
      {
        SCRIPTC_LINKER: zigcc,
        SCRIPTC_TEST_LINK_ARGV: argvFile,
        SCRIPTC_TEST_LINK_RUNS: runsFile,
      },
      () => linkNativeExecutable(plan),
    );
    expect(readFileSync(plan.outputPath, "utf8")).toBe("executable");
    expect(readFileSync(runsFile, "utf8")).toBe("run\nrun\n");
    const argv = readFileSync(argvFile, "utf8").trim().split("\n");
    expect(argv).not.toContain("-target");
    expect(argv).not.toContain(target.linkerTargetTriple);
    expect(argv).toContain("-mcpu=baseline");
    expect(argv).toContain("-pie");
    expect(argv).toEqual(
      expect.arrayContaining(["-pthread", "-Wl,--gc-sections", "-Wl,-z,relro,-z,now", "-lm"]),
    );
  },
);

test.skipIf(process.platform !== "linux" || LINUX_HOST_TARGET === null)(
  "an explicit driver that fails for another reason is not run again",
  async () => {
    const target = LINUX_HOST_TARGET;
    if (target === null) return;
    const root = fixture();
    const runsFile = join(root, "link-runs");
    const linker = tool(
      join(root, "bin", "linker"),
      `#!/bin/sh\nprintf 'run\\n' >> "$SCRIPTC_TEST_LINK_RUNS"\necho 'undefined symbol' >&2\nexit 1\n`,
    );
    const plan = fakePlan(root, target);
    await expect(
      withEnv({ SCRIPTC_LINKER: linker, SCRIPTC_TEST_LINK_RUNS: runsFile }, () =>
        linkNativeExecutable(plan),
      ),
    ).rejects.toThrow("undefined symbol");
    expect(readFileSync(runsFile, "utf8")).toBe("run\n");
  },
);

test("a dropped symbol ordering file is an error in every CI spelling", () => {
  // The sandbox test lanes export CI=1, so a lane would otherwise only warn
  // about a link that dropped the ordering file.
  expect(runtimeSymbolOrderRequired({ CI: "1" })).toBe(true);
  expect(runtimeSymbolOrderRequired({ CI: "true" })).toBe(true);
  expect(runtimeSymbolOrderRequired({ SCRIPTC_CI: "1" })).toBe(true);
  // A local build links without lld and reports the drop as a warning.
  expect(runtimeSymbolOrderRequired({})).toBe(false);
  expect(runtimeSymbolOrderRequired({ CI: "0" })).toBe(false);
  expect(runtimeSymbolOrderRequired({ CI: "false" })).toBe(false);
  expect(runtimeSymbolOrderRequired({ SCRIPTC_CI: "0" })).toBe(false);
});
