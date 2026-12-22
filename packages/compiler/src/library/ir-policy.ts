import type { IrExpr, IrModule, IrStmt, SrcLoc } from "../ir/ir.js";
import type { IrLibFn } from "../ir/builtin-signatures.js";
import { everyExprChild, everyModuleNode, everyStmtChild } from "../ir/traverse.js";
import { moduleRuntimeFeatures } from "../ir/runtime-features.js";

/* ── library mode's async_free gate ──────────────────────────────────────
 * v1 library mode REQUIRES an async_free module graph (ratified): no async
 * functions, no generators, no timers, no event-loop or ambient-process
 * surface anywhere the entry reaches — a static fact of the graph, never a
 * runtime observation. The detector below answers "what does this graph
 * reach that a library artifact cannot link?", first offender with its source anchor;
 * the structural consequence (scr_async.c / scr_child.c and every
 * loop-hooked unit never join a library link) is safe exactly because this
 * refusal ran first. */

/** libCall families a v1 library artifact refuses, with the surface name the SC4005
 * teaching uses. Prefix match over IrLibFn spellings. */
const LIB_MODE_REFUSED_PREFIXES: readonly [string, string][] = [
  // fs.exists is the one CALLBACK-async fs op with a real implementation:
  // its fire rides the timer queue (scr_bytes_io.c), which library links
  // exclude — refuse the surface like the rest of the event-loop family.
  ["fs.existsChk", "the async fs callback surface (fs.exists)"],
  ["fs.renameCb", "the async fs callback surface (fs.rename)"],
  ["fs.callback", "the async filesystem callback surface"],
  ["zlib.deflateCb", "the async node:zlib callback surface"],
  ["zlib.inflateCb", "the async node:zlib callback surface"],
  ["zlib.deflateRawCb", "the async node:zlib callback surface"],
  ["zlib.inflateRawCb", "the async node:zlib callback surface"],
  ["zlib.gzipCb", "the async node:zlib callback surface"],
  ["zlib.gunzipCb", "the async node:zlib callback surface"],
  ["zlib.unzipCb", "the async node:zlib callback surface"],
  ["zlib.cbOpts", "the async node:zlib callback surface"],
  ["zlib.promise", "the async node:zlib callback surface (util.promisify)"],
  ["zlib.stream", "the node:zlib stream classes"],
  ["zlib.brotliInstall", "node:zlib's Brotli forms"],
  ["zlib.zstdInstall", "node:zlib's zstd forms"],
  ["process.stdoutWriteBytesCb", "process.stdout.write completion callbacks"],
  ["process.stderrWriteBytesCb", "process.stderr.write completion callbacks"],
  ["timers.", "the timers surface (setTimeout family)"],
  ["tp.", "the timers/promises surface"],
  // AbortController and AbortSignal dispatch through the event-target unit
  // and AbortSignal.timeout runs a timer; a library archive links neither, so
  // the surface refuses here instead of crashing at first use.
  [
    "abort.",
    "the AbortController/AbortSignal surface (its event-target unit and timers are not linked in a library)",
  ],
  ["cp.", "the child_process surface"],
  ["child.", "the child_process surface"],
  ["spawnRes.", "the child_process surface"],
  ["process.on", "process signal/exit listeners"],
  ["process.off", "process signal/exit listeners"],
  // process.nextTick lowers to scr_next_tick in scr_async.c, a unit library
  // links exclude. Left unrefused it passed this gate and produced an archive
  // with an undefined reference that failed only at embedder link time.
  ["process.nextTick", "the microtask surface (process.nextTick)"],
  ["stdin.", "the stdin event surface"],
  ["rl.", "the node:readline surface"],
  ["net.", "the node:net surface"],
  ["http.", "the node:http surface"],
  ["https.", "the node:https surface"],
  ["http2.", "the node:http2 surface"],
  ["dgram.", "the node:dgram surface"],
  ["dns.", "the node:dns surface"],
  ["tls.", "the node:tls surface"],
  ["crypto.cipherNew", "crypto.createCipheriv and createDecipheriv"],
  ["crypto.ecdh", "crypto.createECDH and ECDH.convertKey"],
  ["crypto.dhNew", "crypto.createDiffieHellman"],
  ["crypto.dhGroupNew", "crypto.getDiffieHellman and createDiffieHellmanGroup"],
  ["crypto.checkPrime", "crypto.checkPrime and checkPrimeSync"],
  ["crypto.generatePrime", "crypto.generatePrime and generatePrimeSync"],
  // crypto's callback forms run their callback from the crypto defer
  // queue (or the thread pool), which library links exclude: a program
  // that calls one must refuse rather than derive and discard the result.
  // The synchronous spellings (pbkdf2Any, randomBytesAny, …) stay.
  ["crypto.pbkdf2Cb", "the async crypto callback surface (pbkdf2)"],
  ["crypto.pbkdf2AnyCb", "the async crypto callback surface (pbkdf2)"],
  ["crypto.hkdfCb", "the async crypto callback surface (hkdf)"],
  ["crypto.hkdfAnyCb", "the async crypto callback surface (hkdf)"],
  ["crypto.scryptCb", "the async crypto callback surface (scrypt)"],
  ["crypto.scryptAnyCb", "the async crypto callback surface (scrypt)"],
  ["crypto.randomBytesCb", "the async crypto callback surface (randomBytes)"],
  ["crypto.randomBytesAnyCb", "the async crypto callback surface (randomBytes)"],
  ["crypto.randomIntCb", "the async crypto callback surface (randomInt)"],
  ["crypto.randomIntAnyCb", "the async crypto callback surface (randomInt)"],
  ["crypto.randomFillCb", "the async crypto callback surface (randomFill)"],
  ["crypto.generateKeyCb", "the async crypto callback surface (generateKey)"],
  ["crypto.createPrivateKey", "asymmetric KeyObjects, generateKeyPair, sign and verify"],
  ["crypto.createPublicKey", "asymmetric KeyObjects, generateKeyPair, sign and verify"],
  ["crypto.createSign", "asymmetric KeyObjects, generateKeyPair, sign and verify"],
  ["crypto.createVerify", "asymmetric KeyObjects, generateKeyPair, sign and verify"],
  ["crypto.generateKeyPair", "asymmetric KeyObjects, generateKeyPair, sign and verify"],
  ["crypto.signOneshot", "asymmetric KeyObjects, generateKeyPair, sign and verify"],
  ["crypto.signOneshotCb", "asymmetric KeyObjects, generateKeyPair, sign and verify"],
  ["crypto.verifyOneshot", "asymmetric KeyObjects, generateKeyPair, sign and verify"],
  ["crypto.verifyOneshotCb", "asymmetric KeyObjects, generateKeyPair, sign and verify"],
  ["crypto.publicEncrypt", "asymmetric KeyObjects, generateKeyPair, sign and verify"],
  ["crypto.privateDecrypt", "asymmetric KeyObjects, generateKeyPair, sign and verify"],
  ["crypto.privateEncrypt", "asymmetric KeyObjects, generateKeyPair, sign and verify"],
  ["crypto.publicDecrypt", "asymmetric KeyObjects, generateKeyPair, sign and verify"],
  ["crypto.secureHeapUsed", "the secure-heap usage record"],
  ["crypto.setEngine", "asymmetric KeyObjects, generateKeyPair, sign and verify"],
  ["crypto.fipsGet", "getFips and the deprecated crypto.fips"],
  ["crypto.x509PublicKey", "X509Certificate publicKey, verify and checkPrivateKey"],
  ["crypto.x509Verify", "X509Certificate publicKey, verify and checkPrivateKey"],
  ["crypto.x509CheckPrivateKey", "X509Certificate publicKey, verify and checkPrivateKey"],
  ["crypto.spkacVerify", "Certificate (SPKAC)"],
  ["crypto.spkacChallenge", "Certificate (SPKAC)"],
  ["crypto.spkacPublicKey", "Certificate (SPKAC)"],
  ["crypto.diffieHellman", "crypto.diffieHellman"],
  ["webcrypto.", "WebCrypto (crypto.subtle)"],
  ["fs.watch", "fs.watch"],
  ["watcher.", "fs.watch"],
  // The event-loop metrics sample the loop and its timers (scr_perf_loop.c),
  // which library links exclude.
  ["perf.loop", "performance.eventLoopUtilization"],
  ["perf.idleTime", "performance.eventLoopUtilization"],
  ["perf.eld", "perf_hooks.monitorEventLoopDelay"],
  ["test.", "the node:test surface"],
  ["readable.", "the node:stream surface"],
  ["writable.", "the node:stream surface"],
  ["duplex.", "the node:stream surface"],
  ["transform.", "the node:stream surface"],
  ["passthrough.", "the node:stream surface"],
  ["stream.", "the node:stream surface"],
  ["als.", "AsyncLocalStorage"],
  ["ar.", "AsyncResource"],
  ["dc.", "the diagnostics_channel surface"],
  ["ah.", "the node:async_hooks surface"],
  ["te.", "the node:trace_events surface"],
  ["worker.new", "native worker threads"],
  ["worker.channel", "native worker threads"],
  ["worker.portConstruct", "native worker threads"],
  ["worker.receiveMessageOnPort", "native worker threads"],
  ["worker.setEnvironmentData", "native worker threads"],
  ["worker.getEnvironmentData", "native worker threads"],
  // Intl over ICU reads ambient locale state and a data file that ships
  // beside an executable; a library archive carries neither.
  ["icu.", "the Intl surface at the default locale (ICU data and locale state are ambient)"],
  ["worker.markUntransferable", "native worker threads"],
  ["worker.isMarkedUntransferable", "native worker threads"],
  ["worker.broadcastChannel", "native worker threads"],
  ["worker.postMessageToThread", "native worker threads"],
];

/** Value/type kinds whose mere presence means an excluded unit's code (or
 * a fiber) would have to link. */
const LIB_MODE_REFUSED_KINDS: ReadonlyMap<string, string> = new Map([
  ["promise", "promise values"],
  ["generator", "generator values"],
  ["awaitExpr", "await"],
  ["awaitUnionExpr", "await"],
  ["yieldExpr", "yield"],
  ["child", "the child_process surface"],
  ["spawnRes", "the child_process surface"],
  ["childStream", "the child_process surface"],
  ["childWriter", "the child_process surface"],
  ["netServer", "the node:net surface"],
  ["netSocket", "the node:net surface"],
  ["http2Session", "the node:http2 surface"],
  ["http2Stream", "the node:http2 surface"],
  ["dgramSocket", "the node:dgram surface"],
  ["fsWatcher", "fs.watch"],
  ["statWatcher", "fs.watchFile"],
  ["testCtx", "the node:test surface"],
  ["httpReq", "the node:http surface"],
  ["httpRes", "the node:http surface"],
  ["httpClientReq", "the node:http surface"],
  ["secureCtx", "the node:tls surface"],
]);

/** First async/event-loop/ambient-process surface the module graph
 * reaches, or null when the graph is async_free (the v1 library requirement).
 * Typed slots use their declaration location and executable nodes use their
 * own location, so the refusal anchors at the reaching construct; the
 * coarse moduleUses* predicates are the safety net behind the fine-grained
 * table (a surface reached only through a spelling the table misses still
 * refuses, anchored at the entry). */
/** Surfaces a host-loop library (P1) admits that the async_free gate
 * refuses: the promise/generator/fiber kinds and the scheduling families
 * the pump owns. Everything else stays refused until a later packet widens
 * the allowlist (P2: fs/promises and async fs/crypto callbacks). */
const HOST_LOOP_ADMITTED_KINDS = new Set([
  "promise",
  "generator",
  "awaitExpr",
  "awaitUnionExpr",
  "yieldExpr",
]);
const HOST_LOOP_ADMITTED_PREFIXES = ["timers.", "tp.", "process.nextTick"];
/** P2's off-thread fs/promises v1: the ten logical operations whose raw
 * syscalls the job layer implements. Deferred spellings (stateful handles,
 * iteration, copy trees, globs, watchers, rare metadata/link ops) stay
 * SC4005; so do the sync-deferred callback forms. */
const HOST_LOOP_P2_FSP_ADMITTED: ReadonlySet<IrLibFn> = new Set<IrLibFn>([
  "fsp.readFile",
  "fsp.readFileBytes",
  "fsp.readFileEncoded",
  "fsp.writeFile",
  "fsp.writeFileMode",
  "fsp.writeFileFlags",
  "fsp.writeFileBytes",
  "fsp.writeFileBytesFlags",
  "fsp.appendFile",
  "fsp.appendFileBytes",
  "fsp.stat",
  "fsp.lstat",
  "fsp.readdir",
  "fsp.readdirBytes",
  "fsp.readdirEncoded",
  "fsp.mkdir",
  "fsp.mkdirMode",
  "fsp.mkdirRecursive",
  "fsp.mkdirRecursiveMode",
  "fsp.unlink",
  "fsp.rmdir",
  "fsp.rm",
  "fsp.rmOpts",
  "fsp.rmRetry",
  "fsp.rename",
  "fsp.copyFile",
  "fsp.copyFileFlags",
  "fsp.access",
  "fsp.realpath",
]);
const HOST_LOOP_P2_FSP_DEFERRED = [
  "fsp.open",
  "fsp.opendir",
  "fsp.cp",
  "fsp.glob",
  "fsp.watch",
  "fsp.chmod",
  "fsp.chown",
  "fsp.lchown",
  "fsp.lchmod",
  "fsp.truncate",
  "fsp.utimes",
  "fsp.lutimes",
  "fsp.link",
  "fsp.symlink",
  "fsp.readlink",
  "fsp.statfs",
  "fsp.mkdtemp",
  "fsp.readdirRecursive",
];
function hostLoopFspSurface(fn: string): { admitted: boolean; surface: string } | null {
  if (!fn.startsWith("fsp.") && !fn.startsWith("fs.promises")) return null;
  if (HOST_LOOP_P2_FSP_DEFERRED.some((prefix) => fn.startsWith(prefix))) {
    return { admitted: false, surface: `the deferred fs/promises surface (${fn})` };
  }
  if (HOST_LOOP_P2_FSP_ADMITTED.has(fn)) {
    return { admitted: true, surface: fn };
  }
  return { admitted: false, surface: `the deferred fs/promises surface (${fn})` };
}

export function moduleLibAsyncSurface(
  mod: IrModule,
  opts: { hostLoop?: boolean } = {},
): { surface: string; loc: SrcLoc } | null {
  const hostLoop = opts.hostLoop === true;
  const admittedKind = (kind: string): boolean => hostLoop && HOST_LOOP_ADMITTED_KINDS.has(kind);
  for (const fn of mod.functions) {
    if (!hostLoop && fn.async === true)
      return { surface: `an async function ('${fn.name.replace(/^%/, "")}')`, loc: fn.loc };
    if (!hostLoop && fn.generator !== undefined) {
      return { surface: `a generator function ('${fn.name.replace(/^%/, "")}')`, loc: fn.loc };
    }
  }
  const entryLoc: SrcLoc = { file: mod.sourceFile, start: 0, end: 0 };
  let found: { surface: string; loc: SrcLoc } | null = null;
  const checkKind = (kind: string, loc: SrcLoc): boolean => {
    if (admittedKind(kind)) return true;
    if (hostLoop && kind === "fileHandle") {
      found = {
        surface: "the fs FileHandle surface (stateful handles are not host-loop v1 operations)",
        loc,
      };
      return false;
    }
    const surface = LIB_MODE_REFUSED_KINDS.get(kind);
    if (surface === undefined) return true;
    found = { surface, loc };
    return false;
  };
  everyModuleNode(mod, {
    type: (node, loc) => checkKind(node.kind, loc),
    stmt: () => true,
    expr: (node) => {
      if (!checkKind(node.kind, node.loc)) return false;
      if (node.kind === "libCall") {
        if (hostLoop) {
          const fsp = hostLoopFspSurface(node.fn);
          if (fsp !== null) {
            if (fsp.admitted) return true;
            found = { surface: fsp.surface, loc: node.loc };
            return false;
          }
          // fs.rename(path, path, cb) is the one callback form P2 admits: it
          // already runs on the worker pool and delivers on the loop.
          if (node.fn.startsWith("fs.renameCb")) return true;
          if (HOST_LOOP_ADMITTED_PREFIXES.some((prefix) => node.fn.startsWith(prefix))) return true;
        }
        for (const [prefix, surface] of LIB_MODE_REFUSED_PREFIXES) {
          if (node.fn.startsWith(prefix)) {
            found = { surface, loc: node.loc };
            return false;
          }
        }
      }
      return true;
    },
  });
  if (found !== null) return found;
  // Safety net: the coarse unit predicates, entry-anchored. Every one of
  // these units is excluded from library links, so a true answer that the
  // fine-grained table missed must still refuse.
  const features = moduleRuntimeFeatures(mod);
  const coarse: [boolean, string][] = [
    [mod.workers === true, "native worker threads"],
    [features.processEvents, "process signal/exit listeners or the stdin event surface"],
    [features.net, "the node:net surface"],
    [features.http, "the node:http surface"],
    [features.http2, "the node:http2 surface"],
    [features.dgram, "the node:dgram surface"],
    [features.fsWatch, "fs.watch"],
    [features.stream, "the node:stream surface"],
    [features.tls, "the node:tls surface"],
    [features.pki, "asymmetric KeyObjects, generateKeyPair, sign and verify"],
    [features.fetch, "fetch"],
    [features.eventTarget, "the EventTarget surface"],
    [features.nodeTest, "the node:test surface"],
    // Checked-dynamic promise reactions build native reaction contexts that
    // the cycle collector does not trace. A pending promise whose handler
    // captures that promise therefore survives every application reference
    // drop, shutdown and re-init. Keep the surface refused until reaction
    // contexts take part in collection (follow-up: reaction-context tracing).
    [features.dynAsync, "the checked-dynamic async surface"],
    [features.dc, "the diagnostics_channel surface"],
    [features.perfLoop, "the perf_hooks event-loop metrics"],
    [features.nodeIsland, "calls into Node.js (@scriptc/node)"],
  ];
  for (const [on, surface] of coarse) {
    if (on) return { surface, loc: entryLoc };
  }
  return null;
}

/* ── the sidecar's determinism attestation ───────────────────────────────
 * `deterministic` is true exactly when the compiled module graph reaches
 * no ambient-nondeterminism or ambient-authority surface (random, live
 * clock, environment, filesystem, machine identity) — a static fact of
 * the graph, proven at compile time, never a runtime hope. Network,
 * timers, scheduling, and child processes are already impossible here:
 * the SC4005 async_free gate refused them before any library artifact
 * emitted. The scan is CONSERVATIVE by design: an ambient family reached
 * anywhere in the graph demotes the attestation even when a finer
 * analysis might prove the specific call pure (e.g. date formatting of a
 * stored value) — the attestation may honestly under-claim, never
 * over-claim (schema rule V14: computed, never defaulted). */

/** libCall families that demote `deterministic` (prefix match over
 * IrLibFn spellings). process.stdout/stderr writes are deliberately NOT
 * here: output is an effect, not a nondeterminism input, and console
 * policy is the profile's ask-5 business. process.platform/arch and the
 * version constants fold at compile time, so they are per-binary
 * constants, not ambient reads. Exported for the attestation-parity test
 * (tests/harness/surface-manifest.test.ts): every spelling this table
 * demotes on must be deniable by a manifest-id fence, or the ask-5 §4
 * invariant (compiles under full fences ⇒ deterministic) cannot be
 * stated. */
export const LIB_NONDETERMINISTIC_PREFIXES: readonly [string, string][] = [
  ["math.random", "Math.random"],
  // The host-loop pump admits scheduling the async_free gate refused before:
  // timers observe the live clock and their firing order is host-scheduled,
  // an immediate/microtask resumption observes scheduling, and a host
  // operation's answer belongs to the embedder. None may attest
  // `deterministic: true`. (In formats 1/2 these prefixes are unreachable
  // — SC4005 refused the surface first — so the attestation is unchanged.)
  ["timers.", "timers (host-clock scheduling)"],
  ["tp.", "timers/promises (host-clock scheduling)"],
  ["process.nextTick", "process.nextTick (scheduling)"],
  ["crypto.random", "crypto randomness"],
  ["date.", "the live clock (Date)"],
  ["perf.", "the live clock (performance)"],
  // new File() without lastModified reads Date.now().
  ["blob.fileNew", "the live clock (File lastModified)"],
  ["process.env", "environment reads"],
  ["process.argv", "process.argv"],
  ["process.execArgv", "process.execArgv"],
  ["process.cwd", "process.cwd"],
  ["process.chdir", "process.chdir"],
  ["process.pid", "process identity"],
  ["process.getuid", "process identity"],
  ["process.getgid", "process identity"],
  ["process.execPath", "process identity"],
  ["process.uptime", "the live clock (process.uptime)"],
  ["process.availableMemory", "machine memory state"],
  ["process.constrainedMemory", "machine memory state"],
  ["process.memoryUsage", "machine memory state (process.memoryUsage)"],
  ["process.rss", "machine memory state (process.memoryUsage.rss)"],
  ["process.ppid", "process identity"],
  ["process.geteuid", "process identity"],
  ["process.getegid", "process identity"],
  ["process.getgroups", "process identity"],
  ["process.title", "process identity"],
  ["process.setTitle", "process authority (process.title)"],
  ["process.rusage", "machine resource usage (process.resourceUsage)"],
  ["process.cpu", "the process CPU clock (process.cpuUsage)"],
  ["process.threadCpu", "the thread CPU clock (process.threadCpuUsage)"],
  ["process.isTTY", "terminal attachment (isTTY)"],
  ["process.columns", "terminal geometry (columns)"],
  ["process.rows", "terminal geometry (rows)"],
  ["process.kill", "process authority (kill)"],
  ["process.umask", "process authority (umask)"],
  ["process.exit", "process authority (exit)"],
  ["process.setExitCode", "process authority (exit status)"],
  ["fs.", "the filesystem"],
  ["fsp.", "the filesystem (fs/promises)"],
  ["os.", "machine/OS identity"],
  // The CA-store surface reads the host's certificate bundle (and the
  // NODE_EXTRA_CA_CERTS environment) — machine identity by another name.
  ["tlsca.", "the host CA store"],
];
/** `hostOperation` is a libCall the builtin table does not type, so it is a
 * set rather than a prefix of the table's spellings. */
const LIB_HOST_OPERATION_CALLS: ReadonlySet<IrLibFn> = new Set<IrLibFn>(["hostOperation"]);


/** First ambient-nondeterminism or ambient-authority surface the module
 * graph reaches, or null when the graph is clean (the sidecar then
 * attests `deterministic: true`). */
export function moduleLibNondeterministicSurface(mod: IrModule): string | null {
  let found: string | null = null;
  const expr = (node: IrExpr): boolean => {
    if (node.kind === "libCall") {
      if (LIB_HOST_OPERATION_CALLS.has(node.fn)) {
        found = "host operations (embedder-provided answers)";
        return false;
      }
      for (const [prefix, surface] of LIB_NONDETERMINISTIC_PREFIXES) {
        if (node.fn.startsWith(prefix)) {
          found = surface;
          return false;
        }
      }
    }
    return everyExprChild(node, expr, stmt);
  };
  const stmt = (node: IrStmt): boolean => everyStmtChild(node, expr, stmt);
  for (const fn of mod.functions) {
    if (!fn.body.every(stmt)) break;
  }
  return found;
}
