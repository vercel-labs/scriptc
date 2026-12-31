import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { installBytes } from "../library/cache-primitives.js";
import { emitNativeArtifact, nativeProgramOptimizationLevel } from "./native-codegen.js";
import { linkNativeExecutable } from "./linker.js";
import type { NativeLinkFeatures } from "./native-link-info.js";
import { isZigDriver, type CcDriver } from "./native/driver.js";
import { localizeLibraryObjects } from "./native/object-merge.js";
import { type LibArchiveOptions } from "./native/contracts.js";
import { loadRuntimePack, RuntimePackError, stageRuntimePackArtifacts } from "./runtime-pack.js";
import { executableOptimizationLinkerArgs, type NativeTargetSpec } from "./targets.js";

const run = promisify(execFile);

/** The runtime gates a library archive selects its pack objects with. The
 * program's IR decides them: a unit the program names but this table leaves
 * off is missing from the archive, and the embedder's link fails on the
 * entry point the program calls. */
export function libraryArchiveFeatures(options: LibArchiveOptions): NativeLinkFeatures {
  return {
    regex: options.regex ?? false,
    copying: options.copying ?? false,
    textDecoderLegacy: options.textDecoderLegacy ?? false,
    bigintBytes: options.bigintBytes ?? false,
    fileHandle: false,
    fetch: false,
    zlib: options.zlib ?? false,
    assert: options.assert ?? false,
    inspect: options.inspect ?? false,
    // assert.ifError's inspect table: the archive must carry the
    // SCR_ASSERT_INSPECT_OPS build of scr_inspect.c, whose installer the
    // library initializer calls.
    ...(options.assertIfErrorDyn === true ? { assertIfErrorDyn: true } : {}),
    dynInvoke: options.dynInvoke ?? false,
    ...(options.dynBuffer === true ? { dynBuffer: true } : {}),
    ...(options.dynTier === true ? { dynTier: true } : {}),
    // A computed global-object read names the host-absent unit and the
    // SCR_GLOBAL_HOST_ABSENT build of the builtin lookup unit.
    ...(options.hostAbsentGlobals === true ? { hostAbsentGlobals: true } : {}),
    ...(options.ints === true ? { ints: true } : {}),
    ...(options.recordSourceGet === true ? { recordSourceGet: true } : {}),
    ...(options.tracebacks === true ? { tracebacks: true } : {}),
    ...(options.floatDigits === true ? { floatDigits: true } : {}),
    ...(options.processFeatures === true ? { processFeatures: true } : {}),
    ...(options.arrJoinStr === true ? { arrJoinStr: true } : {}),
    // A checked cast of a dynamic value adopts the object through
    // scr_decl_adopt.c, and an instanceof on one walks the prototype through
    // scr_dyn_class_test.c. Leaving either off drops the unit from the
    // archive and the embedder's link fails on the entry point the program
    // calls.
    ...(options.declAdopt === true ? { declAdopt: true } : {}),
    ...(options.classTestPrototype === true ? { classTestPrototype: true } : {}),
    // A program that resizes, grows or detaches a buffer names the views
    // registry's arming entry point, so the archive must carry the unit and
    // the JavaScript object model build it belongs to.
    ...(options.mutableBuffers === true ? { mutableBuffers: true } : {}),
    // A function's inherited member shadowed by an own data property selects
    // the SCR_FN_MEMBER_PROPS builds of scr_json.c and scr_dyn_invoke.c, the
    // same pair the executable lane links.
    ...(options.fnMemberProps === true ? { fnMemberProps: true } : {}),
    // A JavaScript source that converts a primitive with Object() builds the
    // wrapper through scr_js_wrapper_to_object; leaving the gate off drops
    // scr_js_wrapper.c from the archive and the embedder's link fails on it.
    ...(options.primitiveWrapper === true ? { primitiveWrapper: true } : {}),
    // A program that can create a proxy installs the descriptor and set table
    // from its initializer, so the archive carries scr_dyn_proxy_ops.c.
    ...(options.proxy === true ? { proxy: true } : {}),
    // An untyped array iterated by index steps through scr_dyn_array_iter.c.
    ...(options.dynArrayIter === true ? { dynArrayIter: true } : {}),
    dc: false,
    // Checked-dynamic promise work (`.then` over a dynamic value, dynamic
    // Promise.all) needs its own unit; a host-loop library admits it, but
    // only a program that actually reaches it links the unit.
    dynAsync: options.dynAsync === true,
    // A promise inspection's scr_inspect.c build reads a rejected promise's
    // reason through scr_async_dyn.c, so the archive carries the unit even
    // when the program has no other checked-dynamic promise work; leaving
    // the gate off drops it and the embedder's link fails on
    // scr_promise_reason_dyn.
    ...(options.inspPromise === true ? { inspPromise: true } : {}),
    // Off-thread fs/promises: the raw-syscall job layer and the
    // SCR_FSP_ASYNC builds of scr_async.c/scr_bytes_io.c.
    ...(options.fspAsync === true ? { fspAsync: true } : {}),
    events: false,
    emitter: options.emitter ?? false,
    symbol: options.symbol ?? false,
    bigint: options.bigint ?? false,
    searchParams: options.searchParams ?? false,
    qs: false,
    utilPromisify: false,
    dynBuiltinClass: false,
    dynBuiltinStream: false,
    // util.isDeepStrictEqual and the other util entries the program calls
    // live in scr_util.c and, with the symbol unit, scr_util_compare.c;
    // leaving the gate off drops both from the archive and the embedder's
    // link fails on scr_util_is_deep_strict_equal.
    parseArgs: options.parseArgs ?? false,
    stream: false,
    net: false,
    http: false,
    http2: false,
    dgram: false,
    dnsPromises: false,
    dnsResolve: false,
    dgramDyn: false,
    textCodecDyn: false,
    watch: false,
    watchFile: false,
    watchEvents: false,
    foreignFfi: false,
    nodeTest: false,
    tls: false,
    cipher: false,
    ecdh: false,
    dh: false,
    pki: false,
    ed25519: false,
    x509: options.x509 ?? false,
    webcrypto: false,
    argon2: false,
    mlkem: false,
    perfLoop: false,
    tlsCa: false,
  };
}

/** Assemble a library from LLVM program objects and verified runtime objects.
 * The runtime's library and per-thread modes are compiled when packaging. */
export async function compilePackedLibrary(
  options: LibArchiveOptions,
  target: NativeTargetSpec,
  wasmExports?: readonly string[],
): Promise<void> {
  const optimization = options.optimization ?? "release";
  const features = libraryArchiveFeatures(options);
  // The host-loop flavors carry the scheduler units and the pump; the
  // thread-instanced variant composes them with SCR_THREAD_INSTANCES.
  const mode =
    options.hostLoop === true
      ? options.threadInstances
        ? "library-thread-host-loop"
        : "library-host-loop"
      : options.threadInstances
        ? "library-thread"
        : "library";
  const selection = await loadRuntimePack({
    target,
    features,
    optimization,
    mode,
  });
  if (target.platform === "wasi") {
    if (wasmExports === undefined)
      throw new Error("Wasm library linking requires explicit exports");
    const buildDir = await mkdtemp(join(tmpdir(), "scriptc-wasm-library-"));
    try {
      const program = join(buildDir, "program.o");
      await emitNativeArtifact({
        outputPath: program,
        llvm: await readFile(options.cPath, "utf8"),
        sourcePath: options.cPath,
        outputKind: "obj",
        optimization: nativeProgramOptimizationLevel(optimization),
        target,
      });
      await mkdir(dirname(options.outPath), { recursive: true });
      await linkNativeExecutable({
        target,
        outputPath: options.outPath,
        inputs: [program, ...selection.runtimeObjects, ...selection.archives],
        systemLibraries: selection.systemLibraries,
        driverFlags: [
          "-target",
          target.linkerTargetTriple,
          "-mexec-model=reactor",
          ...executableOptimizationLinkerArgs(target.platform, optimization),
          ...wasmExports.map((name) => `-Wl,--export=${name}`),
        ],
        dependencyPaths: selection.dependencyPaths,
        programObjectDependencies: [],
        runtimePack: selection,
        optimization,
      });
    } finally {
      await rm(buildDir, { recursive: true, force: true });
    }
    return;
  }
  const stage = await stageRuntimePackArtifacts(selection);
  try {
    const buildDir = await mkdtemp(join(tmpdir(), "scriptc-library-pack-"));
    try {
      const driver: CcDriver = {
        argv: [target.defaultLinker, ...target.defaultLinkerArgs],
        target:
          target.defaultLinker === "clang" &&
          target.platform === "linux" &&
          process.platform === "linux" &&
          target.architecture === process.arch
            ? null
            : target.llvmTriple,
        zigTarget: target.linkerTargetTriple,
        targetArgs: ["-target", target.linkerTargetTriple],
        linkArgs: [],
      };
      const archiver = isZigDriver(driver) ? [driver.argv[0]!, "ar"] : ["ar"];
      const stem = basename(options.cPath).replace(/\.ll$/, "");
      const emit = async (source: string, name: string): Promise<string> => {
        const outputPath = join(buildDir, name);
        await emitNativeArtifact({
          outputPath,
          llvm: source,
          sourcePath: options.cPath,
          outputKind: "obj",
          optimization: nativeProgramOptimizationLevel(optimization),
          target,
        });
        return outputPath;
      };
      let program: string;
      const shards = options.programShards;
      if (shards !== undefined && shards.length > 1 && options.programPublicSymbols !== undefined) {
        const objects: string[] = [];
        // Limit active helper processes: large compiler libraries otherwise
        // multiply LLVM's peak memory by the number of shards.
        for (let start = 0; start < shards.length; start += 4) {
          objects.push(
            ...(await Promise.all(
              shards
                .slice(start, start + 4)
                .map((shard, offset) => emit(shard.source(), `shard-${start + offset}.o`)),
            )),
          );
        }
        program = await localizeLibraryObjects(
          driver,
          archiver,
          buildDir,
          objects,
          [],
          options.programPublicSymbols,
          stem,
          target.platform,
          { inProcessElf: true },
        );
      } else {
        program = await emit(
          options.programSource ?? (await readFile(options.cPath, "utf8")),
          `${stem}.o`,
        );
      }
      const roots = [program];
      if (options.identityLlvmSource !== undefined)
        roots.push(await emit(options.identityLlvmSource, `${stem}.identity.o`));
      const support = selection.runtimeObjects.map((path) => stage.replacements.get(path)!);
      for (const [index, archive] of selection.archives.entries()) {
        const input = stage.replacements.get(archive)!;
        const listing = await run(archiver[0]!, [...archiver.slice(1), "t", input]);
        const names = listing.stdout
          .trim()
          .split(/\r?\n/)
          .filter((name) => name !== "" && name !== "__.SYMDEF" && name !== "__.SYMDEF SORTED");
        if (
          new Set(names).size !== names.length ||
          names.some((name) => !/^[A-Za-z0-9_.-]+\.o$/.test(name))
        ) {
          throw new RuntimePackError(
            "runtime vendor archive has invalid or duplicate object members",
            "invalid",
          );
        }
        const directory = join(buildDir, `vendor-${index}`);
        await mkdir(directory);
        await run(archiver[0]!, [...archiver.slice(1), "x", input, ...names], { cwd: directory });
        support.push(...names.map((name) => join(directory, name)));
      }
      const members =
        options.localizeSymbols === undefined
          ? [...roots, ...support]
          : [
              await localizeLibraryObjects(
                driver,
                archiver,
                buildDir,
                roots,
                support,
                options.localizeSymbols,
                `${stem}.runtime`,
                target.platform,
              ),
            ];
      const archive = join(buildDir, "library.a");
      await run(archiver[0]!, [...archiver.slice(1), "rcs", archive, ...members], {
        env: { ...process.env, ZERO_AR_DATE: "1" },
      });
      await mkdir(dirname(options.outPath), { recursive: true });
      await installBytes(await readFile(archive), options.outPath);
    } finally {
      await rm(buildDir, { recursive: true, force: true });
    }
  } finally {
    await rm(stage.root, { recursive: true, force: true });
  }
}
