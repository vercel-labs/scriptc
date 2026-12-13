import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { NativeLinkPlan } from "./link-plan.js";
import {
  driverArgsWithoutTarget,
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
    },
  };
}

/** A driver that records its link line and writes the executable `-o` names. */
const RECORDING_DRIVER = `#!/bin/sh
: > "$SCRIPTC_TEST_LINK_ARGV"
out=
previous=
for arg in "$@"; do
  printf '%s\\n' "$arg" >> "$SCRIPTC_TEST_LINK_ARGV"
  if [ "$previous" = "-o" ]; then out=$arg; fi
  previous=$arg
done
printf 'executable' > "$out"
`;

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
