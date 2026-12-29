import { describe, expect, test } from "vitest";
import {
  bundledLinkPlan,
  bundledLinkRefusal,
  bundledLinkerMode,
  useBundledLinker,
  type BundledLinkOptions,
  type BundledSysroot,
} from "./bundled-link.js";
import {
  executableNapiLinkerArgs,
  LINUX_ARM64_GNU_TARGET,
  LINUX_X64_GNU_TARGET,
  LINUX_X64_MUSL_TARGET,
  MACOS_ARM64_TARGET,
  WINDOWS_X64_MSVC_TARGET,
} from "./targets.js";

const GLIBC_FILES = [
  "Scrt1.o",
  "libc.so.6",
  "libm.so.6",
  "libld.so.2",
  "libresolv.so.2",
  "libc_nonshared.a",
  "libcompiler_rt.a",
  "libunwind.a",
];

const glibcSysroot: BundledSysroot = {
  libc: "glibc",
  version: "2.34",
  interpreter: "/lib64/ld-linux-x86-64.so.2",
  files: GLIBC_FILES.map((id) => ({ id, path: `/sysroot/${id}` }) as never),
};

const muslSysroot: BundledSysroot = {
  libc: "musl",
  version: "1.2",
  files: ["crt1.o", "rcrt1.o", "libc.a", "libcompiler_rt.a", "libzigc.a", "libunwind.a"].map(
    (id) => ({ id, path: `/sysroot/${id}` }) as never,
  ),
};

function options(overrides: Partial<BundledLinkOptions> = {}): BundledLinkOptions {
  return {
    target: LINUX_X64_GNU_TARGET,
    sysroot: glibcSysroot,
    inputs: ["/stage/runtime.o", "/stage/program.o"],
    output: "/stage/program",
    optimization: "release",
    systemLibraries: ["m", "gcc_eh"],
    ...overrides,
  };
}

describe("bundled ELF link plans", () => {
  test("a glibc link starts through Scrt1.o and links the dynamic loader", () => {
    const plan = bundledLinkPlan(options());
    expect(plan.flavor).toBe("elf");
    expect(plan.args).toContain("--pie");
    expect(plan.args).toContain("-dynamic-linker");
    expect(plan.args).toContain("/lib64/ld-linux-x86-64.so.2");
    expect(plan.args).not.toContain("-static");
    expect(plan.args).toContain("/sysroot/Scrt1.o");
    expect(plan.args).toContain("/sysroot/libc.so.6");
    expect(plan.args).toContain("--as-needed");
    // The startup object comes first, the C library after the program's
    // objects, and compiler-rt/unwind last.
    const at = (arg: string) => plan.args.indexOf(arg);
    expect(at("/sysroot/Scrt1.o")).toBeLessThan(at("/stage/program.o"));
    expect(at("/stage/program.o")).toBeLessThan(at("/sysroot/libc.so.6"));
    expect(at("/sysroot/libc.so.6")).toBeLessThan(at("/sysroot/libcompiler_rt.a"));
    expect(at("/sysroot/libcompiler_rt.a")).toBeLessThan(at("/sysroot/libunwind.a"));
    expect(plan.dependencies).toEqual(
      expect.arrayContaining([
        "/stage/runtime.o",
        "/stage/program.o",
        "/sysroot/libc.so.6",
        "/sysroot/libunwind.a",
      ]),
    );
  });

  test("an addon-loading link exports the Node-API ABI beside the driver flags", () => {
    const plan = bundledLinkPlan(options({ napi: true }));
    expect(plan.args).toContain("--export-dynamic-symbol=napi_*");
    expect(plan.args).toContain("--export-dynamic-symbol=node_api_*");
    // The export is the driver path's flag without the `-Wl,` prefix, so the
    // same symbols reach the executable's dynamic symbol table.
    expect(executableNapiLinkerArgs("linux", true)).toEqual(
      plan.args
        .filter((arg) => arg.startsWith("--export-dynamic-symbol="))
        .map((arg) => `-Wl,${arg}`),
    );
    // A program that loads no addon keeps its symbols private.
    expect(bundledLinkPlan(options()).args.some((arg) => arg.includes("export-dynamic"))).toBe(
      false,
    );
  });

  test("a musl link is static and starts through crt1.o", () => {
    const plan = bundledLinkPlan(
      options({ target: LINUX_X64_MUSL_TARGET, sysroot: muslSysroot, systemLibraries: ["m"] }),
    );
    expect(plan.args).toContain("-static");
    expect(plan.args).not.toContain("--pie");
    expect(plan.args).not.toContain("-dynamic-linker");
    expect(plan.args).toContain("/sysroot/crt1.o");
    expect(plan.args).toContain("/sysroot/libc.a");
    expect(plan.args).toContain("/sysroot/libzigc.a");
    // Zig's musl releases omit DWARF; dev keeps it.
    expect(plan.args).toContain("--strip-debug");
    const dev = bundledLinkPlan(
      options({
        target: LINUX_X64_MUSL_TARGET,
        sysroot: muslSysroot,
        systemLibraries: ["m"],
        optimization: "dev",
      }),
    );
    expect(dev.args).not.toContain("--strip-debug");
  });

  test("a Node-API program keeps the addon ABI in the dynamic symbol table", () => {
    const plan = bundledLinkPlan(options({ napi: true }));
    expect(plan.args).toContain("--export-dynamic-symbol=napi_*");
    expect(plan.args).toContain("--export-dynamic-symbol=node_api_*");
    // A musl link is static and refuses Node-API addons before it gets here, so it exports nothing.
    const staticPlan = bundledLinkPlan(
      options({
        target: LINUX_X64_MUSL_TARGET,
        sysroot: muslSysroot,
        systemLibraries: ["m"],
        napi: true,
      }),
    );
    expect(staticPlan.args.some((arg) => arg.startsWith("--export-dynamic-symbol="))).toBe(false);
  });

  test("huge text, strip and profile layout keep the driver's flags", () => {
    const plan = bundledLinkPlan(options({ hugeText: true, strip: true, profileLayout: true }));
    expect(plan.args).toContain("-z");
    expect(plan.args).toContain("max-page-size=0x200000");
    expect(plan.args).toContain("--strip-all");
    expect(plan.args).toContain("keep-text-section-prefix");
  });

  test("an arm64 link names the aarch64 emulation and interpreter", () => {
    const plan = bundledLinkPlan(
      options({
        target: LINUX_ARM64_GNU_TARGET,
        sysroot: { ...glibcSysroot, interpreter: "/lib/ld-linux-aarch64.so.1" },
      }),
    );
    expect(plan.args).toContain("aarch64linux");
    expect(plan.args).toContain("/lib/ld-linux-aarch64.so.1");
  });
});

const macSysroot: BundledSysroot = {
  libc: "darwin",
  version: "14.0",
  files: ["libSystem.tbd", "libcompiler_rt.a"].map(
    (id) => ({ id, path: `/sysroot/${id}` }) as never,
  ),
};

const windowsSysroot: BundledSysroot = {
  libc: "ucrt",
  version: "10.0",
  files: [
    "crt2.obj",
    "libmingw32.lib",
    "zigc.lib",
    "compiler_rt.lib",
    "kernel32.lib",
    "api-ms-win-crt-runtime-l1-1-0.lib",
  ].map((id) => ({ id, path: `/sysroot/${id}` }) as never),
};

describe("bundled Mach-O and COFF link plans", () => {
  test("a macOS link names libSystem.tbd, compiler-rt and an ad-hoc signature", () => {
    const plan = bundledLinkPlan(
      options({
        target: MACOS_ARM64_TARGET,
        sysroot: macSysroot,
        systemLibraries: ["System"],
      }),
    );
    expect(plan.flavor).toBe("macho");
    expect(plan.args).toContain("-arch");
    expect(plan.args).toContain("arm64");
    expect(plan.args).toContain("-platform_version");
    expect(plan.args).toContain("_main");
    expect(plan.args).toContain("/sysroot/libSystem.tbd");
    expect(plan.args).toContain("/sysroot/libcompiler_rt.a");
    expect(plan.args).toContain("-adhoc_codesign");
    expect(plan.args).toContain("-dead_strip");
    const x64 = bundledLinkPlan(
      options({
        target: { ...MACOS_ARM64_TARGET, architecture: "x64", name: "macos-x64" },
        sysroot: macSysroot,
        systemLibraries: ["System"],
      }),
    );
    expect(x64.args).toContain("x86_64");
    expect(x64.args).not.toContain("-adhoc_codesign");
  });

  test("a macOS addon-loading link exports the underscored Node-API symbols", () => {
    const plan = bundledLinkPlan(
      options({
        target: MACOS_ARM64_TARGET,
        sysroot: macSysroot,
        systemLibraries: ["System"],
        napi: true,
      }),
    );
    expect(plan.args).toContain("-exported_symbol");
    expect(plan.args).toContain("_napi_*");
    expect(plan.args).toContain("_node_api_*");
    const ordinary = bundledLinkPlan(
      options({ target: MACOS_ARM64_TARGET, sysroot: macSysroot, systemLibraries: ["System"] }),
    );
    expect(ordinary.args).not.toContain("_napi_*");
  });

  test("a Windows link uses the MinGW driver with the UCRT imports", () => {
    const plan = bundledLinkPlan(
      options({
        target: WINDOWS_X64_MSVC_TARGET,
        sysroot: windowsSysroot,
        systemLibraries: ["kernel32"],
      }),
    );
    expect(plan.flavor).toBe("coff");
    expect(plan.args).toContain("-lldmingw");
    expect(plan.args).toContain("-MACHINE:X64");
    expect(plan.args).toContain("-SUBSYSTEM:CONSOLE");
    expect(plan.args).toContain("/sysroot/crt2.obj");
    expect(plan.args).toContain("/sysroot/libmingw32.lib");
    expect(plan.args).toContain("/sysroot/compiler_rt.lib");
    expect(plan.args).toContain("/sysroot/api-ms-win-crt-runtime-l1-1-0.lib");
    const gui = bundledLinkPlan(
      options({
        target: WINDOWS_X64_MSVC_TARGET,
        sysroot: windowsSysroot,
        systemLibraries: ["kernel32"],
        windowsSubsystem: "gui",
      }),
    );
    expect(gui.args).toContain("-SUBSYSTEM:WINDOWS");
  });

  test("platform toolkits the pack lacks need a system driver", () => {
    expect(
      bundledLinkRefusal(
        options({
          target: MACOS_ARM64_TARGET,
          sysroot: macSysroot,
          systemLibraries: ["System"],
          frameworks: ["Cocoa"],
        }),
      ),
    ).toMatch(/-framework Cocoa/);
    expect(
      bundledLinkRefusal(
        options({
          target: WINDOWS_X64_MSVC_TARGET,
          sysroot: windowsSysroot,
          systemLibraries: ["ssl"],
        }),
      ),
    ).toMatch(/-lssl/);
  });
});

describe("bundled link refusals", () => {
  test("sanitizer, profile generation and glibc static links need a toolchain", () => {
    expect(bundledLinkRefusal(options({ sanitize: true }))).toMatch(/--sanitize/);
    expect(bundledLinkRefusal(options({ profileGenerate: true }))).toMatch(/--profile-generate/);
    expect(bundledLinkRefusal(options({ staticLink: true }))).toMatch(/--static/);
  });

  test("a system library or framework the sysroot lacks needs a toolchain", () => {
    expect(bundledLinkRefusal(options({ systemLibraries: ["m", "sqlite3"] }))).toMatch(/-lsqlite3/);
    expect(bundledLinkRefusal(options({ frameworks: ["Cocoa"] }))).toMatch(/-framework Cocoa/);
  });

  test("a pack without the startup file cannot serve the link", () => {
    const sysroot = {
      ...glibcSysroot,
      files: glibcSysroot.files.filter((file) => file.id !== "Scrt1.o"),
    };
    expect(bundledLinkRefusal(options({ sysroot }))).toMatch(/no Scrt1\.o/);
  });

  test("a pack whose C library does not match the target is refused", () => {
    expect(bundledLinkRefusal(options({ target: LINUX_X64_MUSL_TARGET }))).toMatch(/glibc sysroot/);
  });
});

describe("choosing the bundled linker", () => {
  test("auto uses the driver when it exists and the helper when it does not", () => {
    expect(bundledLinkerMode({})).toBe("auto");
    expect(useBundledLinker({ env: {}, driverFound: true, refusal: null })).toEqual({
      bundled: false,
      error: null,
    });
    expect(useBundledLinker({ env: {}, driverFound: false, refusal: null })).toEqual({
      bundled: true,
      error: null,
    });
  });

  test("1 forces the helper and 0 turns it off", () => {
    expect(bundledLinkerMode({ SCRIPTC_BUNDLED_LINKER: "1" })).toBe("force");
    expect(bundledLinkerMode({ SCRIPTC_BUNDLED_LINKER: "0" })).toBe("off");
    expect(
      useBundledLinker({ env: { SCRIPTC_BUNDLED_LINKER: "1" }, driverFound: true, refusal: null })
        .bundled,
    ).toBe(true);
    expect(
      useBundledLinker({ env: { SCRIPTC_BUNDLED_LINKER: "0" }, driverFound: false, refusal: null })
        .bundled,
    ).toBe(false);
  });

  test("a forced link that the pack cannot serve says why", () => {
    const decision = useBundledLinker({
      env: { SCRIPTC_BUNDLED_LINKER: "1" },
      driverFound: false,
      refusal: "the pack has no sysroot",
    });
    expect(decision.bundled).toBe(false);
    expect(decision.error).toMatch(/the pack has no sysroot/);
    // An automatic link keeps the driver's own error instead.
    expect(useBundledLinker({ env: {}, driverFound: false, refusal: "no sysroot" })).toEqual({
      bundled: false,
      error: null,
    });
  });

  test("an unknown setting is refused", () => {
    expect(bundledLinkerMode({ SCRIPTC_BUNDLED_LINKER: "yes" })).toBe(null);
    expect(
      useBundledLinker({ env: { SCRIPTC_BUNDLED_LINKER: "yes" }, driverFound: true, refusal: null })
        .error,
    ).toMatch(/auto, 1 or 0/);
  });
});
