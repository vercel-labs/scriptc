import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { compilePackedLibrary, libraryArchiveFeatures } from "./library-pack.js";
import { noLinkFeatures } from "./native-link-info-core.js";
import { effectiveRuntimeFeatures } from "./runtime-pack-core.js";
import { WASM32_WASI_TARGET } from "./targets.js";

const programEmissions = vi.hoisted(() => [] as { optimization?: string }[]);

vi.mock("./native-codegen.js", async (original) => ({
  ...(await original<typeof import("./native-codegen.js")>()),
  emitNativeArtifact: async (options: { optimization?: string }) => {
    programEmissions.push(options);
    return { dependencies: [], outputPaths: [] };
  },
}));

vi.mock("./runtime-pack.js", async (original) => ({
  ...(await original<typeof import("./runtime-pack.js")>()),
  loadRuntimePack: async () => ({
    runtimeObjects: [],
    archives: [],
    systemLibraries: [],
    dependencyPaths: [],
  }),
}));

vi.mock("./linker.js", async (original) => ({
  ...(await original<typeof import("./linker.js")>()),
  linkNativeExecutable: async () => undefined,
}));

const base = { cPath: "program.ll", outPath: "library.lib.a" };

describe("library archive runtime gates", () => {
  // A program that resizes, grows or detaches a buffer names the views
  // registry's arming entry point from %main. The archive selects its pack
  // objects from these gates, so leaving the fact off drops
  // scr_js_buffers.o and the embedder's link fails on the symbol.
  test("a buffer-moving program selects the views registry and its object model build", () => {
    const features = libraryArchiveFeatures({ ...base, mutableBuffers: true });
    expect(features.mutableBuffers).toBe(true);
    expect(effectiveRuntimeFeatures(features)).toMatchObject({
      mutableBuffers: true,
      jsObjectModel: true,
      dynTier: true,
    });
  });

  // The archive's gates spell every required key by hand (four open changes
  // append to that literal). These two tests hold it to the one list of the
  // keys: it is noLinkFeatures() with the options' gates turned on.
  test("an archive with no gate links no optional runtime", () => {
    expect(libraryArchiveFeatures(base)).toEqual(noLinkFeatures());
  });

  test("each gate turns on its own key and no other", () => {
    const gates = [
      "regex",
      "copying",
      "textDecoderLegacy",
      "bigintBytes",
      "zlib",
      "assert",
      "inspect",
      "dynInvoke",
      "inspPromise",
      "emitter",
      "symbol",
      "bigint",
      "searchParams",
      "x509",
      "dynBuffer",
      "dynTier",
      "mutableBuffers",
      "declAdopt",
      "classTestPrototype",
      "parseArgs",
      "primitiveWrapper",
      "proxy",
      "dynArrayIter",
    ] as const;
    for (const gate of gates) {
      expect(libraryArchiveFeatures({ ...base, [gate]: true }), gate).toEqual({
        ...noLinkFeatures(),
        [gate]: true,
      });
      // Off is false for a required key and absence for an optional one.
      expect(libraryArchiveFeatures({ ...base, [gate]: false }), gate).toEqual(noLinkFeatures());
    }
  });

  test("a program that leaves buffers alone selects neither build", () => {
    const features = libraryArchiveFeatures(base);
    expect(features.mutableBuffers).toBeUndefined();
    expect(effectiveRuntimeFeatures(features)).toMatchObject({
      jsObjectModel: false,
      dynTier: false,
    });
  });

  // An exported function that defines one of a function's own protocol
  // members runs that write inside the archive. The archive must carry the
  // SCR_FN_MEMBER_PROPS builds the executable lane links, or the write keeps
  // the default build's SC2020 refusal at run time.
  test("a program that defines a function's own member selects its builds", () => {
    const features = libraryArchiveFeatures({ ...base, fnMemberProps: true });
    expect(features.fnMemberProps).toBe(true);
    const constant = libraryArchiveFeatures(base).fnMemberProps;
    expect(constant === undefined || constant === false).toBe(true);
  });
});

test("a packed library compiles its program at the posture's level", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-library-level-"));
  try {
    const cPath = join(dir, "program.ll");
    await writeFile(cPath, "define i32 @answer() { ret i32 42 }\n");
    for (const optimization of ["release", "speed"] as const)
      await compilePackedLibrary(
        { cPath, outPath: join(dir, "library.lib.a"), optimization },
        WASM32_WASI_TARGET,
        ["answer"],
      );
    expect(programEmissions.map((options) => options.optimization)).toEqual(["2", "3"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
