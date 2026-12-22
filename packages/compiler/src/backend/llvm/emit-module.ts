/* LlEmitter's module-level output: module parts, helper definitions, library declarations and FFI callback definitions. */
import { loopUnrollMetadata } from "./periodic-guards.js";
import { relieveHeapPressure } from "../../heap-pressure.js";
import { emitWasmModules } from "./wasm-modules.js";
import { weakTraceTable } from "./alloc.js";
import { DYN_ABSENT, type LlEmitter, ffiCallbackDummyLl, llStrBytes } from "./emitter.js";
import { type ChunkResult, EmitJournal } from "./emit-journal.js";
import { libHostStateType } from "./lib-host-state.js";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JS_GROUP_WORDS } from "./js-groups.js";
import { JS_IC_WORDS } from "./js-ic.js";
import {
  mangleAsyncSpawn,
  mangleClassObj,
  mangleFnClosure,
  mangleFunction,
  mangleGlobal,
  mangleVtInstance,
} from "../mangle.js";
import {
  type IrGlobal,
  type IrNodeIslandModules,
  type IrType,
  RUNTIME_ERROR_CLASSES,
  RUNTIME_EVENT_CLASS,
  RUNTIME_EVENT_TARGET_CLASS,
  ffiCallbackType,
  isFfiContextParam,
  isRefCounted,
  typeKey,
} from "../../ir/ir.js";
import {
  FN_ATTRS,
  limitInlineReleases,
  releaseSym,
  typedRefConstructor,
  vAdapters,
} from "./shapes.js";
import {
  ABORT_FRAMES_DECLARATIONS,
  ABORT_FRAMES_INSTALL,
  abortFramesDefinition,
} from "./frame-positions.js";
import { emitLlvmLayouts } from "./layouts.js";
import { emitArraySearchHelpers } from "./array-search.js";
import { emitClassMembershipHelper } from "./classes.js";
import { SCR_ELEM_F64, SCR_ELEM_I32 } from "./dense-array-access.js";
import { type RegexMatcherCode, compileRegexMatcher } from "./regex-matchers.js";
import {
  MAP_ITER_DECL,
  MAP_SIZE_DECL,
  MAP_ITER_NUM_DECL,
  SCR_MAP_NUM_DEAD,
  NUMBER_MAP_ENTRY_DECL,
  STRING_MAP_ENTRY_C_DECL,
  STRING_MAP_ENTRY_DECL,
} from "./map-number-lookup.js";
import { RUNTIME_ABI_MARKER } from "../runtime-abi.js";
import { bytesOfText, type TextPart, textOfPart } from "../../text-parts.js";
import { FunctionTexts } from "./function-texts.js";
import { foldIdenticalBodies } from "./function-dedupe.js";
import { threadLocalGlobals, threadSlotsBlockDefinitions } from "./thread-slots.js";
import {
  llvmCommentText,
  ABSENT_FIELD_PAYLOAD,
  exactIndexLines,
  f64Lit,
  ffiNativeParamLl,
  ffiNativeReturnLl,
  ffiNativeTypeLl,
} from "./common.js";
import { literalCapWord, literalCapWord32 } from "./string-key-hash.js";
import { hasLoneSurrogate, llvmBytes, wtf8Bytes } from "../literals.js";
import { nodeIslandManifest } from "../../node-islands/modules.js";
import { undefinedArmTag } from "../../ir/analysis.js";
import { NULLABLE_ABSENT, NULLABLE_NULL } from "./nullable-unions.js";
import {
  UNIT_KEY_ESCAPE,
  UNIT_KEY_NULL,
  UNIT_KEY_UNDEFINED,
  unitKeyBytes,
  unitKeyHelperDefinitions,
} from "./string-union-keys.js";
import { literalEqualityDefinition } from "./string-literal-equality.js";
import { STRING_READ_HELPERS, stringScanDecl, stringScanInline } from "./string-reads.js";
import { emitLibraryIdentityLines } from "../library-identity-markers.js";
import { InternalCompilerError } from "../../errors.js";
import { targetCpuAttribute } from "../target-cpu.js";
import {
  CPU_LEVEL_INIT_CALL,
  cpuCopyAttributes,
  cpuLevelDefs,
  targetLevelDefs,
} from "./cpu-dispatch.js";
import { LANE_INIT_CALL, lanePlansEnabled, laneToggleDefs } from "./lanes.js";
import type { IrFunction } from "../../ir/ir.js";
import { ERROR_READER_PROPERTIES, errorReaderName } from "../../ir/function-references.js";
import {
  type FunctionLayout,
  STARTUP_ORDER_MARKER,
  STARTUP_SECTION,
  STARTUP_TIER,
  definedSymbol,
  firstReachRanks,
  hasStartupTier,
  isStartupFunction,
  layoutTierOf,
} from "./function-layout.js";

/** The function bodies emitted in `chunks` contiguous ranges, each by its
 * own emitter (LlEmitter.chunkEmitter), then merged in function order: the
 * text one emitter gives. */
function emitFunctionsInChunks(emitter: LlEmitter, chunks: number): string[] {
  const functions = emitter.mod.functions;
  const size = Math.ceil(functions.length / chunks);
  const ranges: { chunk: LlEmitter; texts: string[] }[] = [];
  for (let start = 0; start < functions.length; start += size) {
    const chunk = emitter.chunkEmitter();
    const texts = functions.slice(start, start + size).map((fn) => {
      const text = chunk.emitFunction(fn);
      if (chunk.journal!.overclosed)
        throw new Error(`llvm emitter bug: journal definition closed twice in ${fn.name}`);
      if (chunk.journal!.unclosed.length > 0)
        throw new Error(
          `llvm emitter bug: unclosed journal definitions after ${fn.name}: ${chunk.journal!.unclosed.join(", ")}`,
        );
      return text;
    });
    ranges.push({ chunk, texts });
  }
  const fnDefs: string[] = [];
  for (const { chunk, texts } of ranges) {
    // The plain-data result a worker process would write, round-tripped.
    const result = JSON.parse(JSON.stringify(chunk.chunkResult())) as ChunkResult;
    const rename = emitter.mergeChunk(result);
    for (const text of texts) {
      const def = rename(text);
      emitter.fnDefText.set(functions[fnDefs.length]!.name, def);
      fnDefs.push(def);
    }
  }
  return fnDefs;
}

/** Modules with fewer functions emit in one process, and compute their
 * analyses in it: forking and merging would cost more than the workers save
 * (SCRIPTC_EMIT_WORKER_FUNCTIONS lowers it, for tests). */
export function workerMinFunctions(): number {
  const value = Number(process.env["SCRIPTC_EMIT_WORKER_FUNCTIONS"] ?? "2000");
  return Number.isFinite(value) && value > 0 ? value : 2000;
}

/** Whether the worker for `range` exits failing on purpose, from
 * SCRIPTC_EMIT_WORKER_FAIL (`all`, or one range's index). The self-hosting
 * driver pins that a failed worker's range falls back to this process and
 * still emits the serial text. */
function workerFailureRequested(range: number): boolean {
  const requested = process.env["SCRIPTC_EMIT_WORKER_FAIL"];
  return requested === "all" || requested === String(range);
}

/** A function's estimated emission cost beyond its IR nodes, in nodes:
 * fitted to the worker emission times of a large program's ranges. */
const FUNCTION_EMIT_COST = 22;

/** Where each of about `count` contiguous ranges of `functions` starts,
 * followed by the end: ranges of about equal estimated emission cost, a
 * function's node count plus FUNCTION_EMIT_COST. No range is empty. */
export function emitRangeStarts(
  functions: readonly IrFunction[],
  count: number,
  nodeCount: (fn: IrFunction) => number | undefined,
): number[] {
  const costs = functions.map((fn) => (nodeCount(fn) ?? 0) + FUNCTION_EMIT_COST);
  const total = costs.reduce((sum, cost) => sum + cost, 0);
  const starts = [0];
  let sum = 0;
  for (let i = 0; i < functions.length - 1 && starts.length < count; i++) {
    sum += costs[i]!;
    if (sum >= (total * starts.length) / count) starts.push(i + 1);
  }
  starts.push(functions.length);
  return starts;
}

/** The function bodies emitted on forked worker processes, `workers` at a
 * time: the function list splits into contiguous ranges of about equal
 * estimated cost (emitRangeStarts), each emitted in its own process, which
 * inherits this emitter as it is at the fork and records a journal
 * (emit-journal.ts). A new range starts whenever a worker ends, and ranges
 * merge in function order, so the text is the serial text. A range whose
 * worker fails is emitted here when its turn comes. Null without fork
 * primitives (Node, Windows, inside a worker) or when the module is small. */
function emitFunctionsOnWorkers(emitter: LlEmitter, workers: number): string[] | null {
  const fork = emitter.targetOptions.forkPrimitives;
  const functions = emitter.mod.functions;
  if (fork === undefined || workers < 2) return null;
  if (functions.length < workerMinFunctions()) return null;
  // More ranges than workers: a range's merge overlaps the later ranges'
  // emission, and a slow range holds back less. Ranges of equal cost finish
  // at about the same time.
  const starts = emitRangeStarts(functions, Math.min(functions.length, workers * 3), (fn) =>
    emitter.nodeIndex.nodeCount(fn),
  );
  const count = starts.length - 1;
  const rangeFunctions = (range: number): readonly IrFunction[] =>
    functions.slice(starts[range], starts[range + 1]);
  const dir = mkdtempSync(join(tmpdir(), "scriptc-emit-"));
  const pids: number[] = [];
  // The workers not yet reaped, by pid, with their ranges.
  const running = new Map<number, number>();
  const start = (range: number): void => {
    const pid = fork.fork();
    if (pid === 0) {
      let code = 1;
      try {
        if (workerFailureRequested(range)) throw new Error("requested worker failure");
        emitter.journal = new EmitJournal(() => emitter.currentFunctionFile);
        emitter.debug?.record();
        const texts: string[] = [];
        for (const fn of rangeFunctions(range)) {
          texts.push(emitter.emitFunction(fn));
          relieveHeapPressure();
        }
        writeFileSync(join(dir, `${range}.json`), JSON.stringify(emitter.chunkResult()));
        // Function text never holds NUL, so it separates the functions.
        writeFileSync(join(dir, `${range}.ll`), texts.join("\0"));
        code = 0;
      } catch {
        // The parent emits the range itself.
      }
      fork.exit(code);
    }
    pids.push(pid);
    if (pid > 0) running.set(pid, range);
  };
  const fnDefs: string[] = [];
  // Ended ranges by index, with what their workers wrote (null when a worker
  // failed), waiting to merge in function order.
  const ended = new Map<number, { result: ChunkResult; texts: string[] } | null>();
  // Reaps a worker and starts the next range in its place. A worker's journal
  // records requests, not table contents, so its range's text doesn't depend
  // on what merged before it forked.
  const reap = (pid: number, range: number): void => {
    const status = pid > 0 ? fork.wait(pid) : -1;
    running.delete(pid);
    if (pids.length < count) start(pids.length);
    ended.set(range, status === 0 ? readRange(dir, range) : null);
  };
  try {
    for (let range = 0; range < Math.min(workers, count); range++) start(range);
    for (let range = 0; range < count; range++) {
      // Until this range's worker ends, reap whichever worker ends first, so
      // that `workers` keep running while ranges merge in order. A child
      // that isn't a worker (or no `exited`) waits for this range's worker.
      while (!ended.has(range)) {
        const pid = pids[range]!;
        const first = pid > 0 && fork.exited !== undefined ? fork.exited() : pid;
        const other = running.get(first);
        if (first !== pid && other !== undefined) reap(first, other);
        else reap(pid, range);
      }
      // A failed range's worker, or one whose files are missing, left null:
      // this process emits that range itself.
      const merged = ended.get(range) ?? null;
      ended.delete(range);
      const slice = rangeFunctions(range);
      if (merged !== null && merged.texts.length === slice.length) {
        const rename = emitter.mergeChunk(merged.result);
        slice.forEach((fn, index) => {
          const def = rename(merged.texts[index]!);
          emitter.fnDefText.set(fn.name, def);
          fnDefs.push(def);
        });
      } else
        for (const fn of slice) {
          const def = emitter.emitFunction(fn);
          emitter.fnDefText.set(fn.name, def);
          fnDefs.push(def);
          relieveHeapPressure();
        }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return fnDefs;
}

/** A worker's range result, or null when its files are missing. */
function readRange(dir: string, range: number): { result: ChunkResult; texts: string[] } | null {
  try {
    const result = JSON.parse(readFileSync(join(dir, `${range}.json`), "utf8")) as ChunkResult;
    const texts = readFileSync(join(dir, `${range}.ll`), "utf8").split("\0");
    return { result, texts };
  } catch {
    return null;
  }
}

/** The attribute groups of the emitted functions: #0 for every function,
 * #1 for coroutine bodies and #2 for out-of-line record clones. Each carries
 * the build's `--target-cpu` level, `sanitize_address` in sanitized builds,
 * `uwtable` on native targets, so every function has an unwind table entry,
 * including those LLVM infers `nounwind` (profilers and debuggers unwind
 * through them), and `+simd128` in WASI modules. A group needs one
 * attribute: without any, #0 holds a string attribute that LLVM ignores.
 * Builds with CPU copies add the x86-64-v3 copies' #3 and #4, and for an
 * x86-64-v3 target the baseline copies' #5 and #6 (cpu-dispatch.ts). */
function functionAttributes(emitter: LlEmitter, hasNoInlineRecordClone: boolean): string[] {
  const cpu = targetCpuAttribute(emitter.targetCpu);
  const asan = emitter.sanitizeAttributes ? " sanitize_address" : "";
  const common = `${asan}${emitter.wasi ? "" : " uwtable"}`;
  // WebAssembly SIMD128 is a target feature, not a CPU level: every function
  // carries it so LLVM lowers the vector code it derives to `v128` operations.
  const simd = emitter.wasmSimd ? ` "target-features"="+simd128"` : "";
  const base = `${common}${cpu}${simd}` || ` "scriptc-function"`;
  return [
    `attributes #0 = {${base} }`,
    ...(emitter.usesCoroutines
      ? [`attributes #1 = {${common} presplitcoroutine${cpu}${simd} }`]
      : []),
    ...(hasNoInlineRecordClone ? [`attributes #2 = { noinline${common}${cpu}${simd} }`] : []),
    ...(emitter.cpuCopies === null ? [] : cpuCopyAttributes(common, emitter.cpuCopies)),
  ];
}

/** The group line written before each function's text. Functions from one
 * source file share a group, which the LLVM helper keeps in the same
 * partitions so that their calls to each other stay inside a partition
 * (native/llvm-codegen/src/partition.h). A group is numbered by the first
 * function of its file in the module's function order: the helper picks a
 * group's partitions by hashing its key, so the numbers are not a label but
 * the placement itself, and hashing the file name instead moved whole files
 * to other partitions and cost tsc-ts about 1.5% on trpc c1 (#2950, reverted
 * here). Stable names live on the %init functions, which do not choose a
 * partition. Functions without a source file get no group. */
function partitionGroupLines(functions: readonly IrFunction[]): string[] {
  const groups = new Map<string, number>();
  return functions.map((fn) => {
    const file = fn.loc.file;
    if (file === "") return PARTITION_GROUP_END;
    let group = groups.get(file);
    if (group === undefined) groups.set(file, (group = groups.size));
    return `${PARTITION_GROUP_END} ${group}`;
  });
}

/** Ends the group of the definitions that follow. */
const PARTITION_GROUP_END = "; scriptc-group";

/** Written before the entry module's top-level code (its `%init.<n>`). The
 * LLVM helper gives that function and the chain that follows it a partition
 * of their own, so an edit of the program's top level recompiles only that
 * code (native/llvm-codegen/src/partition.cpp). */
const PARTITION_ENTRY_LINE = "; scriptc-entry";

/** Whether each function is the entry module's top-level code. */
function partitionEntries(functions: readonly IrFunction[], sourceFile: string): boolean[] {
  return functions.map((fn) => fn.name.startsWith("%init.") && fn.loc.file === sourceFile);
}

/** The section attribute of a definition, which a definition's text gets when
 * it is the start-up tier's. */
const STARTUP_ATTRIBUTE = `section "${STARTUP_SECTION}"`;

/** `text` with each of its definitions that is a start-up function moved into
 * STARTUP_SECTION: the attribute goes on the definition's header line, before
 * the body's brace. Every definition passes through here, the generated
 * helpers too, so a thunk the start-up path reaches keeps its code with the
 * rest of the start-up code. */
function startupSectioned(text: string, layout: FunctionLayout): string {
  return text
    .split("\n")
    .map((line) => {
      if (!line.startsWith("define ") || line.includes(STARTUP_ATTRIBUTE)) return line;
      const symbol = definedSymbol(line);
      if (symbol === undefined || !isStartupFunction(layout, symbol)) return line;
      const brace = line.lastIndexOf("{");
      if (brace < 0) return line;
      // The section goes after the function's attribute group and before the
      // trailing clauses LLVM orders after it (partition, comdat, align, gc,
      // prefix, prologue, personality), which the emitter writes as a group.
      const group = / #\d+(?= |$)/.exec(line);
      let at: number;
      if (group !== null) at = group.index + group[0].length;
      else {
        const clause = / (?:partition|comdat|align|gc|prefix|prologue|personality)\b/.exec(line);
        at = clause !== null && clause.index < brace ? clause.index : brace;
      }
      const before = line.slice(0, at).trimEnd();
      const after = line.slice(at).trimStart();
      return `${before} ${STARTUP_ATTRIBUTE}${after === "" ? "" : ` ${after}`}`;
    })
    .join("\n");
}

/** The symbols of `text`'s definitions that STARTUP_SECTION holds. */
function sectionedSymbols(text: string): string[] {
  const symbols: string[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("define ") || !line.includes(STARTUP_ATTRIBUTE)) continue;
    const symbol = definedSymbol(line);
    if (symbol !== undefined) symbols.push(symbol);
  }
  return symbols;
}

/** Writes the generated helpers, then the function definitions with their
 * group lines, and the entry line before the entry module's top-level code.
 * With a layout, the definitions it lists, helpers included, move after the
 * unlisted helpers and before the other functions, by tier, each in its
 * tier's group (`layout-<tier>`). The helper compiles each
 * partition's definitions in text order, so listed ones come first in their
 * partitions, and it places a group's definitions in the same partitions.
 * Everything else keeps its order and its source-file group.
 *
 * The start-up tier comes out in first-reach order. On a target whose linker
 * places STARTUP_SECTION first, its definitions move into that section, and the
 * symbols come back in that order: the link plan hands them to the linker. */
function writeDefinitions(
  out: TextPart[],
  layout: FunctionLayout | undefined,
  helperTexts: readonly (readonly string[])[],
  fnDefs: readonly TextPart[],
  groups: readonly string[],
  entries: readonly boolean[],
  roots: readonly string[] = [],
  startupSection = false,
): string[] {
  const tierLine = (tier: number) => `${PARTITION_GROUP_END} layout-${tier}`;
  const listed = new Map<number, string[]>();
  const listIn = (tier: number, lines: readonly string[]) => {
    const list = listed.get(tier) ?? [];
    if (!listed.has(tier)) listed.set(tier, list);
    for (const line of lines) list.push(line);
  };
  /** The start-up tier's whole definitions, ordered first-reach below. */
  const startup: { lines: readonly string[]; text: string }[] = [];
  /** Lists a whole definition in its tier, in the start-up tier's list when it
   * is that tier's. */
  const listDefinition = (tier: number, lines: readonly string[], text: string) => {
    if (tier === STARTUP_TIER) startup.push({ lines, text });
    else listIn(tier, lines);
  };
  /** A definition's text, put in STARTUP_SECTION when it is the start-up
   * tier's and the target's linker places that section first. */
  const definitionText = (tier: number, text: string) =>
    startupSection && tier === STARTUP_TIER && layout !== undefined
      ? startupSectioned(text, layout)
      : text;
  if (layout === undefined || layout.size === 0) {
    for (const texts of helperTexts) for (const text of texts) out.push(text);
  } else {
    // A helper's text can span several entries (one per line), so the
    // definitions are found in the joined text. A listed definition moves
    // through its closing brace; what follows it stays in place.
    const joined: string[] = [];
    for (const texts of helperTexts) for (const text of texts) joined.push(text);
    for (const part of joined.join("\n").split(/\n(?=define )/)) {
      const tier = part.startsWith("define ") ? layoutTierOf(layout, part) : undefined;
      const close = tier === undefined ? -1 : part.search(/\n}(\n|$)/);
      if (tier === undefined || close < 0) {
        out.push(part);
        continue;
      }
      const body = definitionText(tier, part.slice(0, close + 2));
      listDefinition(tier, [tierLine(tier), body], body);
      const rest = part.slice(close + 3);
      if (rest !== "") out.push(rest);
    }
  }
  const unlisted: number[] = [];
  fnDefs.forEach((part, i) => {
    if (layout === undefined || layout.size === 0) {
      unlisted.push(i);
      return;
    }
    const text = textOfPart(part);
    const tier = layoutTierOf(layout, text);
    if (tier === undefined) unlisted.push(i);
    else {
      const body = definitionText(tier, text);
      listDefinition(
        tier,
        ["", ...(entries[i] ? [PARTITION_ENTRY_LINE] : []), tierLine(tier), body],
        body,
      );
    }
  });
  const startupSymbols: string[] = [];
  if (startup.length > 0) {
    const ranks = firstReachRanks(
      startup.map((item) => item.text),
      roots,
    );
    // A walk that reaches none of them leaves their order as it was.
    const order = startup
      .map((_, i) => i)
      .sort((a, b) => {
        const rankA = ranks[a]!;
        const rankB = ranks[b]!;
        return rankA === rankB ? a - b : rankA < rankB ? -1 : 1;
      });
    for (const i of order) {
      const item = startup[i]!;
      listIn(STARTUP_TIER, item.lines);
      for (const symbol of sectionedSymbols(item.text)) startupSymbols.push(symbol);
    }
  }
  for (const tier of [...listed.keys()].sort((a, b) => a - b))
    for (const line of listed.get(tier)!) out.push(line);
  for (const [k, i] of unlisted.entries()) {
    if (k > 0 || listed.size > 0) out.push("");
    if (entries[i]) out.push(PARTITION_ENTRY_LINE);
    out.push(groups[i] ?? PARTITION_GROUP_END, fnDefs[i]!);
  }
  return startupSymbols;
}

/** The per-site globals the emitter numbers from module-wide counters as it
 * emits (inline caches, dyn read caches, guard groups), as `@<prefix><n>`. */
const SITE_PREFIXES = ["@sc_js_ic_", "@sc_dyn_read_ic_", "@sc_js_group_"] as const;

/** One use of a numbered site in a function's text. */
interface SiteUse {
  start: number;
  end: number;
  name: string;
  prefix: string;
}

function isNameChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 46 ||
    code === 36 ||
    code === 45
  );
}

/** The uses of numbered sites in `def`, in text order. A use's name is the
 * constant prefix plus the site's digits, never a slice of `def`: a V8 string
 * slice of 13 characters or more is a view that keeps the whole function text
 * alive, and `nameSitesByOwner` collects the names of every function before it
 * rewrites any of them, so a sliced name would hold the module's decoded text
 * on the heap again. A module's counter passes 99 sites early, which makes the
 * name 13 characters (9 of prefix, 3 of digits) at the first hundred. */
function siteUses(def: string): SiteUse[] {
  const uses: SiteUse[] = [];
  for (const prefix of SITE_PREFIXES) {
    for (let at = def.indexOf(prefix); at >= 0; at = def.indexOf(prefix, at + 1)) {
      let end = at + prefix.length;
      while (end < def.length && def.charCodeAt(end) >= 48 && def.charCodeAt(end) <= 57) end++;
      if (end === at + prefix.length || (end < def.length && isNameChar(def.charCodeAt(end))))
        continue;
      // The digits are a slice of `def` too, but a short one: a counter has at
      // most ten digits, and V8 copies a slice below 13 characters rather than
      // viewing its parent.
      const digits = def.slice(at + prefix.length, end);
      uses.push({ start: at, end, name: prefix.slice(1) + digits, prefix: prefix.slice(1, -1) });
    }
  }
  return uses.sort((left, right) => left.start - right.start);
}

/** Renames each numbered site global that exactly one function's body uses
 * to a name of that function and the site's place in it
 * (`sc_js_ic.<function>.<k>`), in `fnDefs` and `fnDefText`, and answers the
 * renames. A counter numbers a site by every site any function emitted
 * before it, so one more function earlier in the module renumbered every
 * site after it: an edit, or another app's own code, changed the text of
 * every function that holds an inline cache, and with it every compiled
 * partition the LLVM helper could reuse (native-codegen.ts). Named by its
 * function, a site keeps its name wherever its function lands. A site
 * another function or a helper also names keeps its number. */
function nameSitesByOwner(
  emitter: LlEmitter,
  fnDefs: TextPart[],
  spill?: (text: string) => TextPart,
): Map<string, string> {
  const owner = new Map<string, number>();
  const usesOf: (SiteUse[] | undefined)[] = [];
  fnDefs.forEach((part, index) => {
    const uses = siteUses(textOfPart(part));
    if (uses.length === 0) return;
    usesOf[index] = uses;
    for (const { name } of uses) {
      const known = owner.get(name);
      if (known === undefined) owner.set(name, index);
      else if (known !== index) owner.set(name, -1);
    }
  });
  const renames = new Map<string, string>();
  // Only a function whose own site names it keeps needs its text decoded
  // again: every other function keeps its part as it is.
  const rewrittenAt = usesOf.map(
    (uses, index) => uses !== undefined && uses.some(({ name }) => owner.get(name) === index),
  );
  usesOf.forEach((uses, index) => {
    const fn = emitter.mod.functions[index];
    if (uses === undefined || fn === undefined || rewrittenAt[index] !== true) return;
    const symbol = mangleFunction(fn.name);
    const counts = new Map<string, number>();
    const parts: string[] = [];
    const original = fnDefs[index]!;
    const def = textOfPart(original);
    let from = 0;
    for (const { start, end, name, prefix } of uses) {
      if (owner.get(name) !== index) continue;
      let to = renames.get(name);
      if (to === undefined) {
        const k = counts.get(prefix) ?? 0;
        counts.set(prefix, k + 1);
        renames.set(name, (to = `${prefix}.${symbol}.${k}`));
      }
      parts.push(def.slice(from, start + 1), to);
      from = end;
    }
    if (parts.length === 0) return;
    parts.push(def.slice(from));
    const text = parts.join("");
    // A spilled module keeps the rewritten text on disk too: only its range
    // stays in memory.
    const rewritten: TextPart =
      spill !== undefined ? spill(text) : typeof original === "string" ? text : bytesOfText(text);
    fnDefs[index] = rewritten;
    if (emitter.fnDefText.get(fn.name) === original) emitter.fnDefText.set(fn.name, rewritten);
  });
  return renames;
}

/** The emitted function texts past this many characters leave the V8 heap: on
 * a large program they are most of the heap the build holds while it emits
 * (see `emitModuleParts`). They are written to a temporary file, and only
 * their byte ranges stay in memory. A program whose text stays under the
 * threshold keeps its strings and touches no file. */
const OFF_HEAP_TEXT_CHARS = 16 * 1024 * 1024;

function classTypeKeyRegistrationLines(emitter: LlEmitter): string[] {
  if (!emitter.runtimeFeatures.inspectCustom) return [];
  const calls: string[] = [];
  for (const [key, adapter] of emitter.liveDynRefAdapters)
    if (adapter.classOps !== undefined)
      calls.push(
        `  call void @scr_dyn_typed_class_set_key(ptr ${adapter.classOps}, ptr ${emitter.cstr(key)})`,
      );
  return calls;
}

export function emitModuleParts(emitter: LlEmitter): TextPart[] {
  // Function bodies first (the literal/unit/fn-value tables fill as they
  // emit), then the file assembles around them — the runtime ABI’s order.
  const chunks = emitter.targetOptions.functionChunks ?? 1;
  let texts: FunctionTexts | null = null;
  const fnDefs: TextPart[] =
    (chunks > 1 ? emitFunctionsInChunks(emitter, chunks) : null) ??
    emitFunctionsOnWorkers(emitter, emitter.targetOptions.functionWorkers ?? 1) ??
    [];
  if (fnDefs.length === 0) {
    // A function's whole text is built once and then held until the file is
    // written; on a very large program that holding is the heap's peak. Past
    // the threshold every text emitted so far and every later one is written
    // to a temporary file, and the passes that read a text read it back one at
    // a time (FunctionTexts). A build with a pass that reads the module's
    // whole text after the emission (the unwinding bridge, the CPU-copy
    // passes) keeps the texts on the heap instead, as it always has: those
    // passes need the text as it was emitted, before its entry alignment.
    const spill = !emitter.keepsWholeText();
    const offHeapChars = emitter.targetOptions.offHeapTextChars ?? OFF_HEAP_TEXT_CHARS;
    let chars = 0;
    let offHeap = false;
    for (const fn of emitter.mod.functions) {
      const def = emitter.emitFunction(fn);
      chars += def.length;
      if (spill && texts === null && chars >= offHeapChars) {
        texts = new FunctionTexts();
        for (let i = 0; i < fnDefs.length; i++) {
          const spilled = texts.add(textOfPart(fnDefs[i]!));
          fnDefs[i] = spilled;
          emitter.fnDefText.set(emitter.mod.functions[i]!.name, spilled);
        }
      }
      // Without a spill, a very large text is kept as UTF-8 bytes past the
      // threshold, which V8 does not count in its heap.
      if (!spill && !offHeap && chars >= offHeapChars) {
        offHeap = true;
        for (const [name, part] of emitter.fnDefText) {
          if (typeof part === "string") emitter.fnDefText.set(name, bytesOfText(part));
        }
        for (let i = 0; i < fnDefs.length; i++) {
          const converted = emitter.fnDefText.get(emitter.mod.functions[i]!.name);
          if (converted !== undefined) fnDefs[i] = converted;
        }
      }
      const part: TextPart = texts !== null ? texts.add(def) : offHeap ? bytesOfText(def) : def;
      fnDefs.push(part);
      emitter.fnDefText.set(fn.name, part);
      relieveHeapPressure();
    }
  }
  const store = texts;
  const spillText = store === null ? undefined : (text: string): TextPart => store.add(text);
  emitter.selectStacklessAsync(fnDefs, spillText);
  const siteNames = nameSitesByOwner(emitter, fnDefs, spillText);
  if (store !== null) store.finish();
  const errorViews: string[] = [];
  for (const property of ERROR_READER_PROPERTIES) {
    const reader = errorReaderName(property);
    if (emitter.mod.functions.some((fn) => fn.name === reader)) {
      emitter.declare(`declare void @scr_error_install_${property}_reader(ptr)`);
      errorViews.push(
        `  call void @scr_error_install_${property}_reader(ptr @${mangleFunction(reader)})`,
      );
    }
  }
  for (const meta of emitter.classMeta.values()) {
    if (meta.def.runtime || meta.root.def.name !== "%Error") continue;
    const type: IrType = { kind: "object", className: meta.def.name };
    const adapter = emitter.liveDynRefAdapter(type);
    const rc = vAdapters(emitter.shapeHost, type);
    const key = typeKey(type);
    const name = emitter.contentSymbol("sc_error_view_", key);
    emitter.resolveThunkDefs.push(
      `define internal ptr @${name}(ptr %v) ${FN_ATTRS} {`,
      `entry:`,
      `  %d = call ptr ${typedRefConstructor(emitter.shapeHost, type)}(ptr %v, ptr ${rc.retain}, ptr ${rc.release}, ptr ${emitter.cstr(key)}, ${emitter.sizeType} ${Buffer.byteLength(key, "utf8")}, ptr @${adapter.snapshot}, ptr ${adapter.commit})`,
      `  ret ptr %d`,
      `}`,
      ``,
    );
    emitter.declare(`declare void @scr_error_register_dyn(ptr, ptr)`);
    errorViews.push(
      `  call void @scr_error_register_dyn(ptr @${mangleVtInstance(meta.def.name)}, ptr @${name})`,
    );
  }
  const layouts = emitLlvmLayouts(
    emitter.shapeHost,
    emitter.mod,
    emitter.classMeta,
    emitter.classObjs,
    emitter.fnByName,
    (t) => emitter.llType(t),
    emitter.nullableFields,
    emitter.int32Slots,
  );
  const shapes = layouts.records;
  const classShapes = layouts.classes;
  const classObjDefs = layouts.classObjects;
  // The function-source lookup the runtime prints a boxed function through
  // (function-source-text.ts): rows keyed by link-time entry addresses, so
  // the table is one of the module's definitions, and main installs it.
  // Asked for here, before the wrappers are emitted (a row's entry is one),
  // the string constants are, and the extern block flushes.
  const fnSources = emitter.dyn.fnSourceTable();
  const wrappers = emitter.emitFnValueDefs();
  const asyncDefs = emitter.emitAsyncScaffolding();
  const ffiCallbacks = emitter.emitFfiCallbackDefs();
  const hasNoInlineRecordClone = [...emitter.recordCloneShapes].some(
    (shapeId) => (emitter.recordsById.get(shapeId)?.fields.length ?? 0) >= 16,
  );

  // Module globals, FIRST OCCURRENCE per id: a class-expression static
  // instantiated through several mixin applications registers one global
  // id several times (2041-mixin-values) — C's tentative definitions
  // accept the duplicates without an error, LLVM rejects redefinition, so the
  // storage AND the release emit once per id here.
  const seenGlobalIds = new Set<string>();
  const globals = (emitter.mod.globals ?? []).filter((g) => {
    if (seenGlobalIds.has(g.id)) return false;
    seenGlobalIds.add(g.id);
    return true;
  });
  // Refcounted globals release before main returns — the runtime ABI’s
  // sc_release_globals, keeping the RC audit's live count exact. Built
  // before the declaration table flushes (it adds the release symbols).
  // Two spellings with distinct temp names: the normal exit and the
  // uncaught-exception exit are separate blocks of the same function.
  // Interned function-value closures are IMMORTAL (rc == SIZE_MAX), so
  // an own-property table Object.defineProperties hung on one would
  // outlive the RC audit — release it with the globals (the runtime ABI’s
  // sc_release_globals tail). Only when the dispatch unit is even
  // linked (defineProps is the only writer).
  const runtimeFeatures = emitter.runtimeFeatures;
  const usesAssertInspect = runtimeFeatures.assertIfErrorDyn === true;
  const fnValueProps = [...emitter.fnValues];
  if (fnValueProps.length > 0) emitter.declare(`declare void @scr_box_release(ptr)`);
  if (emitter.classObjs.size > 0)
    emitter.declare(`declare void @scr_classobj_clear_properties(ptr)`);
  const globalReleaseLines = (prefix: string): string[] => {
    const lines: string[] = [];
    globals.forEach((g, i) => {
      if (!isRefCounted(g.type)) return;
      lines.push(
        `  %${prefix}${i} = load ptr, ptr @${mangleGlobal(g.id)}`,
        `  call void ${releaseSym(emitter.shapeHost, g.type)}(ptr %${prefix}${i}) ; ${llvmCommentText(g.name)}`,
      );
    });
    fnValueProps.forEach((name, i) => {
      // props sits at %ScrClosure field 3; release is NULL-tolerant —
      // cleared so a second release path stays idempotent.
      lines.push(
        `  %${prefix}fp${i} = load ptr, ptr getelementptr inbounds (%ScrClosure, ptr @${mangleFnClosure(name)}, i64 0, i32 3)`,
        `  call void @scr_box_release(ptr %${prefix}fp${i}) ; ${llvmCommentText(name)}.props`,
        `  store ptr null, ptr getelementptr inbounds (%ScrClosure, ptr @${mangleFnClosure(name)}, i64 0, i32 3)`,
      );
    });
    for (const name of emitter.classObjs.keys())
      lines.push(`  call void @scr_classobj_clear_properties(ptr @${mangleClassObj(name)})`);
    return lines;
  };
  // Exit listeners can read MODULE GLOBALS directly, so they must run
  // BEFORE the global releases (the runtime ABI’s runExitListeners
  // ordering — the atexit half becomes an idempotent no-op).
  const usesEvents = runtimeFeatures.processEvents;
  const usesChildProcess = runtimeFeatures.childProcess;
  // A program that can register an 'error' listener on a child installs
  // the builder of a failed spawn's error object (runtime-features.ts).
  const usesChildErrorEvent = runtimeFeatures.childErrorEvent;
  // fsPromises.watch iterates over the watcher unit, so it installs the
  // same loop hooks.
  const usesFsWatch = runtimeFeatures.fsWatch || runtimeFeatures.fsWatchEvents;
  // fs.watchFile programs register the poller unit's exit cleanup — the
  // same one-line gating (native/executable.ts links scr_watch_file.c on
  // the same predicate).
  const usesFsWatchFile = runtimeFeatures.fsWatchFile;
  // fsPromises.watch programs register the iterator unit's exit cleanup —
  // the same one-line gating (native/executable.ts links scr_watch_async.c
  // on the same predicate).
  const usesFsWatchEvents = runtimeFeatures.fsWatchEvents;
  // Programs that call into Node record the libnode pack and its Node
  // version before %main (scr_node_island.c).
  const usesNodeIsland = runtimeFeatures.nodeIsland;
  // Stream-surface programs fill the loop's stream hook (the deferred
  // next-tick emissions) and the emitter's post-registration flow kick
  // before %main — scr_stream.c links only when the line is emitted
  // (native/executable.ts gates on the same predicate).
  const usesStream = runtimeFeatures.stream;
  // Net-surface programs fill the loop's net hooks (and the netSocket
  // handle-dispatch ops for the checked-dynamic boundary); http-surface
  // programs additionally stamp the httpReq/httpRes ops — the C main's
  // install lines, gated on the same predicates native/executable.ts links by.
  const usesNet = runtimeFeatures.net;
  /** The global WebSocket client dials through the net unit: its loop hooks
   * and its socket machinery are installed like node:net's. */
  const usesWebSocket = runtimeFeatures.webSocket === true;
  const usesNetLookup = runtimeFeatures.netLookup;
  const usesDgram = runtimeFeatures.dgram;
  // The stub resolver (dns.Resolver, resolve*, reverse, setServers): its
  // install registers the loop's share and the Resolver handle class, and
  // native/executable.ts links scr_dns_resolve.c by the same predicate.
  const usesDnsResolve = runtimeFeatures.dnsResolve;
  const usesHttp2 = runtimeFeatures.http2;
  const usesHttp = runtimeFeatures.http;
  // The URLPattern global's handle ops: the registry is thread-local, so
  // every execution context (main and each worker) installs them.
  const usesUrlPattern = runtimeFeatures.urlPattern;
  // The Proxy global's descriptor and set paths: the object model reaches them
  // through the table this installs (scr_dyn_proxy_ops.h).
  const usesProxy = runtimeFeatures.proxy === true;
  // Fetch-referencing programs register native fetch before main.
  // Runtime selection compiles scr_fetch.c on the same predicate.
  const usesFetch = runtimeFeatures.fetch;
  const usesAsyncHooks = runtimeFeatures.asyncHooks;
  // URL programs give the host parser the IDNA unit's ToASCII.
  const usesUrlIdna = runtimeFeatures.urlIdna;
  // Programs whose checked-dynamic reads answer Buffer.prototype methods by
  // name fill scr_bytes_dyn.c's member hook; the hook's table links every
  // scr_dyn_invoke_buffer entry, so only these programs install it.
  const usesDynBufferMembers = runtimeFeatures.dynBufferMembers;
  // Buffer.prototype as a value registers Symbol(nodejs.util.inspect.custom)
  // through the symbol unit's Symbol.for, which only these programs install.
  const usesBufferPrototypeObject = runtimeFeatures.bufferPrototypeObject;
  // util.inspect as a value carries Symbol.for('nodejs.util.inspect.custom')
  // as `custom`, and util.promisify reads and marks with
  // Symbol.for('nodejs.util.promisify.custom'), so those programs install the
  // symbol unit's Symbol.for too.
  const usesSymbolFor =
    usesBufferPrototypeObject ||
    runtimeFeatures.inspectFunctionValue ||
    runtimeFeatures.utilPromisify;
  // Programs that read Symbol.toPrimitive install ToNumber's
  // Symbol.toPrimitive step; the others do not link it.
  const usesToPrimitiveNumber = runtimeFeatures.toPrimitiveNumber;
  // A program that can register a rejection listener keeps the owed queue
  // linked; without one no notification runs, so the queue is unreachable.
  const usesRejectionEvents =
    runtimeFeatures.rejectionEvents === true ||
    runtimeFeatures.processEvents === true ||
    runtimeFeatures.nodeIsland === true;
  // A program that links the dynamic-invoke unit installs the handle
  // `.constructor` hooks from main(). They used to ride an .init_array
  // constructor, which kept Date, Map, Set and Weak* linked in every
  // dynamic program; each constructor family is installed separately, and
  // only when the program can reach it. The predicate matches the pack's
  // selection of scr_dyn_invoke.c: any("dynInvoke", "nativeFetch",
  // "nodeIsland") at runtime-pack-matrix.mjs:114, where the link feature
  // dynInvoke is the fact OR fsWebStream OR fsOpenAsBlob
  // (executable-features.ts). An island can hand any of these values across
  // the bridge, so it enables every family.
  const dynConstructorAny =
    runtimeFeatures.dynConstructorAny === true || runtimeFeatures.nodeIsland === true;
  const usesDynConstructors =
    runtimeFeatures.dynInvoke === true ||
    runtimeFeatures.fsWebStream === true ||
    runtimeFeatures.fsOpenAsBlob === true ||
    runtimeFeatures.fetch === true ||
    runtimeFeatures.nodeIsland === true;
  const usesDynCtorDate =
    usesDynConstructors && (runtimeFeatures.date === true || dynConstructorAny);
  const usesDynCtorCollections =
    usesDynConstructors &&
    (runtimeFeatures.mapSet === true ||
      runtimeFeatures.dynCollections === true ||
      runtimeFeatures.weakCollections === true ||
      dynConstructorAny);
  const snapshotsTlsCa = runtimeFeatures.tls || runtimeFeatures.tlsCa;
  // The process verdict has the same precedence as the C reference
  // emitter: node:test owns the final status when present; otherwise an
  // embedded process.exitCode owns it; ordinary programs return zero.
  const usesNodeTest = runtimeFeatures.nodeTest;
  /* The entry file path the runner's tracing events carry, interned here so
   * the string constant exists before the globals are written. */
  const testEntryPtr = usesNodeTest ? emitter.cstr(emitter.mod.sourceFile) : "";
  // Declared NOW — the extern block flushes before main assembles.
  if (usesEvents) emitter.declare(`declare void @scr_events_install()`);
  // Arrays the program gives a prototype are born with the collector header
  // (scr_array.h): their element kinds are stamped before %main.
  const prototypeArrayKinds = emitter.mod.prototypeOverrideArrayKinds ?? [];
  if (prototypeArrayKinds.length > 0)
    emitter.declare(`declare void @scr_arr_force_cyclic_kind(double)`);
  if (usesChildProcess) emitter.declare(`declare void @scr_child_dyn_install()`);
  if (usesChildErrorEvent) emitter.declare(`declare void @scr_child_error_event_install()`);
  const childStreamBoxes =
    usesChildProcess &&
    usesStream &&
    emitter.classMeta.has("%Readable") &&
    emitter.classMeta.has("%Writable")
      ? [
          emitter.dyn.toDynHelper({ kind: "object", className: "%Readable" }),
          emitter.dyn.toDynHelper({ kind: "object", className: "%Writable" }),
        ]
      : null;
  // worker.stdout and worker.stderr box the stream unit's Readable the
  // same way, and worker.stdin its Writable when the program has one
  // (scr_worker_stdio_install, scr_worker_events.c).
  const workerStdioBox =
    emitter.mod.workers === true && usesStream && emitter.classMeta.has("%Readable")
      ? (childStreamBoxes?.[0] ??
        emitter.dyn.toDynHelper({ kind: "object", className: "%Readable" }))
      : null;
  const workerStdinBox =
    emitter.mod.workers === true && usesStream && emitter.classMeta.has("%Writable")
      ? (childStreamBoxes?.[1] ??
        emitter.dyn.toDynHelper({ kind: "object", className: "%Writable" }))
      : null;
  if (childStreamBoxes || workerStdioBox || workerStdinBox) {
    emitter.declare(
      `@scr_stream_child_ops = external constant { ptr, ptr, ptr, ptr, ptr, ptr, ptr, ptr, ptr }`,
    );
  }
  if (childStreamBoxes)
    emitter.declare(`declare void @scr_child_dyn_streams_install(ptr, ptr, ptr)`);
  if (workerStdioBox || workerStdinBox)
    emitter.declare(`declare void @scr_worker_stdio_install(ptr, ptr, ptr)`);
  if (usesFsWatch) emitter.declare(`declare void @scr_watch_install()`);
  if (usesFsWatchFile) emitter.declare(`declare void @scr_watch_file_install()`);
  if (usesFsWatchEvents) emitter.declare(`declare void @scr_watch_events_install()`);
  if (usesNodeIsland) emitter.declare(`declare void @scr_node_island_install(ptr, ptr)`);
  if (usesAssertInspect) emitter.declare(`declare void @scr_inspect_install()`);
  // Interned now: the C-string constants flush before main assembles.
  const nodeIslandConfig = usesNodeIsland
    ? [
        emitter.cstr(emitter.mod.nodeIsland?.libnode ?? ""),
        emitter.cstr(emitter.mod.nodeIsland?.nodeVersion ?? ""),
      ]
    : null;
  // The island module tree: its manifest, and its files unless they ship
  // beside the executable (node-islands/modules.ts).
  const nodeIslandModules = usesNodeIsland ? emitter.mod.nodeIsland?.modules : undefined;
  const nodeIslandModulesCall =
    nodeIslandModules === undefined ? null : nodeIslandModulesInstall(emitter, nodeIslandModules);
  if (emitter.ffiHasForeignCallback) emitter.declare(`declare void @scr_ffi_install()`);
  if (usesStream) emitter.declare(`declare void @scr_stream_install()`);
  if (usesNetLookup) emitter.declare(`declare void @scr_net_lookup_install()`);
  if (usesNet || usesWebSocket || usesFetch) {
    emitter.declare(`declare void @scr_net_install()`);
    emitter.declare(`declare void @scr_net_dyn_install()`);
  }
  if (usesDgram) emitter.declare(`declare void @scr_dgram_install()`);
  if (usesDnsResolve) emitter.declare(`declare void @scr_dns_resolve_install()`);
  if (usesHttp2) emitter.declare(`declare void @scr_http2_dyn_install()`);
  if (usesHttp || usesFetch) emitter.declare(`declare void @scr_http_dyn_install()`);
  if (usesUrlPattern) emitter.declare(`declare void @scr_urlpattern_install()`);
  // The proxy descriptor and set entry points, before any program code can
  // create a proxy (runtime-features.ts proxy).
  if (usesProxy) emitter.declare(`declare void @scr_dyn_proxy_install()`);
  if (usesFetch) emitter.declare(`declare void @scr_fetch_install()`);
  if (usesAsyncHooks) emitter.declare(`declare void @scr_async_hooks_install()`);
  if (usesUrlIdna) emitter.declare(`declare void @scr_url_idna_install()`);
  if (usesDynBufferMembers) emitter.declare(`declare void @scr_bytes_buffer_members_install()`);
  if (usesSymbolFor) emitter.declare(`declare void @scr_sym_for_install()`);
  if (usesToPrimitiveNumber) emitter.declare(`declare void @scr_dyn_to_primitive_number_install()`);
  if (usesRejectionEvents) emitter.declare(`declare void @scr_rjh_owed_install()`);
  if (usesDynConstructors) emitter.declare(`declare void @scr_dyn_global_constructor_install()`);
  if (usesDynCtorDate) emitter.declare(`declare void @scr_dyn_ctor_date_install()`);
  if (usesDynCtorCollections) emitter.declare(`declare void @scr_dyn_ctor_collections_install()`);

  if (usesNodeTest) {
    emitter.declare(`declare i32 @scr_test_exit_code()`);
    emitter.declare(`declare void @scr_test_init(ptr)`);
  }
  if (snapshotsTlsCa) {
    emitter.declare(`declare void @scr_tls_ca_install()`);
  }
  // Inline exit listeners run when something they must beat exists:
  // the refcounted-global releases, the retained-FFI atexit ledger
  // sweep (a listener may legitimately release or pump a registration,
  // and only the inline call orders ahead of every atexit handler —
  // the runtime ABI’s runExitListeners stance), or fs.Utf8Stream, whose
  // unit registers its listener-edge teardown when the first stream is
  // created — later than scr_events_install, so that atexit runs before
  // the exit listeners and takes the listeners a synchronous write from
  // one of them still needs. Plain event programs with none keep the
  // atexit path, so their listener timing is unchanged.
  const hasRefGlobals = globals.some((g) => isRefCounted(g.type)) || fnValueProps.length > 0;
  const inlineExitListeners =
    usesEvents &&
    (emitter.mod.workers ||
      hasRefGlobals ||
      emitter.ffiHasRetainedCallback ||
      runtimeFeatures.fsUtf8Stream);
  emitter.declare(`declare i32 @scr_exit_code_hint_get()`);
  if (inlineExitListeners) {
    emitter.declare(`declare void @scr_run_exit_listeners(double)`);
    emitter.declare(`declare i32 @scr_exit_code_hint_get()`);
  }
  const exitListenerLines = (prefix: string): string[] => {
    if (!inlineExitListeners) return [];
    return [
      `  %${prefix}h = call i32 @scr_exit_code_hint_get()`,
      `  %${prefix}hd = sitofp i32 %${prefix}h to double`,
      `  call void @scr_run_exit_listeners(double %${prefix}hd)`,
    ];
  };
  // The entry's exits release the module globals only where the thread
  // frees its heap when its script ends (scr_exit_frees: workers, and
  // builds that check for leaks); the main thread of other builds leaves
  // it to the operating system.
  const exitReleaseLines = (prefix: string): string[] => {
    const releases = globalReleaseLines(prefix);
    if (releases.length === 0) return releases;
    emitter.declare(`declare zeroext i1 @scr_exit_frees()`);
    return [
      `  %${prefix}.frees = call zeroext i1 @scr_exit_frees()`,
      `  br i1 %${prefix}.frees, label %${prefix}.release, label %${prefix}.kept`,
      `${prefix}.release:`,
      ...releases,
      `  br label %${prefix}.kept`,
      `${prefix}.kept:`,
    ];
  };
  const globalReleases = exitReleaseLines("g");
  const asyncEntry = emitter.fnByName.get(emitter.mod.entry)?.async === true;
  const entryMayThrow = emitter.mayThrow.has(emitter.mod.entry);
  // The event loop runs when timers appeared, a promise is made (the loop's
  // end reports an unhandled rejection, Node's exit 1), OR any
  // async/generator function exists (the C main's hasAsync ||
  // hasGenerators || usesTimers gate). Generator programs run
  // the loop too: its exit accounting notes still-suspended generator
  // fibers as abandoned, so the RC audit downgrades exactly like the
  // async loop-exhaustion story.
  const runsLoop =
    emitter.needsLoop ||
    emitter.usesTimers ||
    emitter.usesPromises ||
    usesWebSocket ||
    emitter.ffiHasForeignCallback ||
    emitter.mod.functions.some((f) => f.async === true || f.generator !== undefined);
  const uncaughtReleases = entryMayThrow && !asyncEntry ? exitReleaseLines("gu") : [];
  const loopReleasesU = runsLoop ? exitReleaseLines("gl") : [];
  const loopReleasesR = runsLoop ? exitReleaseLines("gr") : [];
  const topRejectReleases = asyncEntry ? exitReleaseLines("gt") : [];
  const topPendingReleases = asyncEntry ? exitReleaseLines("gp") : [];
  const loopReportedReleases = runsLoop ? exitReleaseLines("gq") : [];
  // main's epilogues read the flag / the loop entry points — declared
  // HERE, before the extern block flushes. They run once, so they keep
  // the out-of-line scr_exc_pending call; per-call checks inline the
  // test (pendingTestLines).
  if (entryMayThrow || runsLoop) emitter.declare(`declare zeroext i1 @scr_exc_pending()`);
  // A synchronous program that reads the loop milestones marks the loop's
  // start and end around its exit listeners (main's epilogue below); a
  // program that runs the loop marks the start before it and the loop's
  // exit hook marks the end.
  if (emitter.readsLoopMetrics()) {
    emitter.declare(`declare void @scr_perf_loop_mark()`);
    if (!runsLoop) emitter.declare(`declare void @scr_perf_loop_end()`);
  }
  if (runsLoop) {
    emitter.declare(`declare zeroext i1 @scr_loop_run(ptr)`);
    if (emitter.mod.commonJsEntry === true)
      emitter.declare(`declare void @scr_loop_commonjs_entry()`);
    emitter.declare(`declare zeroext i1 @scr_report_unhandled_rejections()`);
    emitter.declare(`declare void @scr_discard_unhandled_rejections()`);
  }
  if (asyncEntry) {
    emitter.declare(`declare i32 @scr_promise_finish_top_level(ptr)`);
    emitter.declare(`declare void @scr_promise_rethrow_top_level(ptr)`);
    emitter.declare(`declare void @scr_promise_release(ptr)`);
    emitter.declare(`declare void @scr_exit_code_note(i32)`);
  }
  const topPendingExitLines = (): string[] => {
    if (!asyncEntry) return [];
    const lines: string[] = [];
    // finish_top_level noted 13 unless the program set process.exitCode.
    // A failed node:test run outranks either before exit listeners run.
    if (usesNodeTest) {
      lines.push(
        `  %tla_program_exit = call i32 @scr_test_exit_code()`,
        `  %tla_program_exit_zero = icmp eq i32 %tla_program_exit, 0`,
        `  %tla_hint = call i32 @scr_exit_code_hint_get()`,
        `  %tla_exit_status = select i1 %tla_program_exit_zero, i32 %tla_hint, i32 %tla_program_exit`,
        `  call void @scr_exit_code_note(i32 %tla_exit_status)`,
      );
    }
    for (const line of exitListenerLines("xp")) lines.push(line);
    for (const line of topPendingReleases) lines.push(line);
    // An exit listener may set process.exitCode again, as in Node.
    lines.push(`  %tla_exit_code = call i32 @scr_exit_code_hint_get()`, `  ret i32 %tla_exit_code`);
    return lines;
  };
  // LIBRARY mode: the runtime entry points the generated library
  // symbols delegate to — declared before the extern block flushes.
  if (emitter.mod.lib !== undefined) {
    if (emitter.wasi) {
      emitter.declare(`declare ptr @malloc(${emitter.sizeType})`);
      emitter.declare(`declare void @free(ptr)`);
    }
    emitter.declare(`declare void @scr_library_entry(i1 zeroext, ptr)`);
    emitter.declare(`declare void @scr_library_reset()`);
    emitter.declare(`declare void @scr_library_check_exc()`);
    emitter.declare(`declare void @scr_library_set_sink(ptr, ptr)`);
    emitter.declare(`declare void @scr_library_callback_entry_guard(ptr)`);
    emitter.declare(`declare void @scr_library_arena_reset()`);
    emitter.declare(`declare void @scr_library_collect()`);
    if ((emitter.mod.lib.callbacks?.length ?? 0) > 0) {
      // Host-callback channels: the registration define's dispatch
      // (strcmp over the declared names + the runtime slot store).
      // The call-site fetch pair (scr_library_cb_require/_ctx) is
      // declared at ffiCall emission like every body-driven runtime
      // symbol.
      emitter.declare(`declare void @scr_library_cb_set(${emitter.sizeType}, ptr, ptr)`);
      emitter.declare(`declare i32 @strcmp(ptr, ptr)`);
    }
    if (emitter.mod.lib.exports.some((e) => e.params.includes("string"))) {
      emitter.declare(`declare ptr @scr_library_str_in(ptr, ${emitter.sizeType})`);
    }
    if (emitter.mod.lib.exports.some((e) => e.params.includes("bytes"))) {
      emitter.declare(`declare ptr @scr_library_bytes_in(ptr, ${emitter.sizeType}, ptr)`);
    }
    if (emitter.mod.lib.exports.some((e) => e.params.includes("i64"))) {
      emitter.declare(`declare double @scr_library_i64_in(i64, ptr)`);
    }
    if (emitter.mod.lib.exports.some((e) => e.params.includes("u64"))) {
      emitter.declare(`declare double @scr_library_u64_in(i64, ptr)`);
    }
    if (emitter.mod.lib.exports.some((e) => e.returns === "string")) {
      emitter.declare(`declare void @scr_library_str_out(ptr, ptr, ptr)`);
    }
    if (emitter.mod.lib.exports.some((e) => e.returns === "bytes")) {
      emitter.declare(`declare void @scr_library_bytes_out(ptr, ptr, ptr)`);
      if (emitter.mod.lib!.hostLoop !== undefined) {
        emitter.declare(`declare ptr @scr_library_bytes_snapshot(ptr)`);
        emitter.declare(`declare void @scr_bytes_release(ptr)`);
      }
    }
    if (emitter.mod.lib.exports.some((e) => e.params.includes("cstring"))) {
      emitter.declare(`declare ptr @scr_library_cstr_in(ptr, ptr)`);
    }
    if (emitter.mod.lib.exports.some((e) => e.returns === "cstring")) {
      emitter.declare(`declare ptr @scr_library_cstr_out(ptr)`);
    }
  }
  // The IC table allocator's out-of-memory path uses sc_oom, which the
  // helper list defines only when the flag is set before it assembles. The
  // libc entry points are declared through the declaration table (which
  // dedupes): a program that already declares free() would otherwise emit a
  // second declaration, which LLVM rejects.
  if (emitter.jsIcTableMode && emitter.icFileSiteCounts.size > 0) {
    emitter.needOom();
    emitter.declare(`declare ptr @calloc(i64, i64)`);
    // Windows registers the thread's IC release on the context's exit stack,
    // after the pass that clears the cache records; the other platforms free
    // a table through the pthread key destructor.
    emitter.declare(`declare void @free(ptr)`);
    if (emitter.targetWindows) {
      emitter.declare(`declare i32 @scr_context_atexit(ptr)`);
    } else {
      emitter.declare(`declare i32 @pthread_key_create(ptr, ptr)`);
      emitter.declare(`declare ptr @pthread_getspecific(${emitter.sizeType})`);
      emitter.declare(`declare i32 @pthread_setspecific(${emitter.sizeType}, ptr)`);
    }
  }
  // Helpers assemble BEFORE the declaration table flushes (they add
  // write/abort declarations).
  const helpers = [
    ...emitter.helperDefs(),
    ...emitArraySearchHelpers(emitter.arraySearchKinds, emitter.sizeType, (line) =>
      emitter.declare(line),
    ),
    ...emitClassMembershipHelper(emitter.classMeta, emitter.sizeType),
    ...(emitter.publishWalkersCache?.defs() ?? []),
    ...emitter.publishedClassNamesDefs(),
    ...(emitter.regions?.moduleDefs() ?? []),
    ...(emitter.cpuDispatch
      ? cpuLevelDefs((line) => emitter.declare(line))
      : emitter.cpuCopies === "target"
        ? targetLevelDefs()
        : []),
    ...(lanePlansEnabled(emitter) ? laneToggleDefs((line) => emitter.declare(line)) : []),
  ];
  if (emitter.constantNumericTables.size > 0)
    emitter.declare(`declare double @scr_arr_get_number(ptr, double)`);
  // Native matchers of the regex literals inside the compiled subset.
  const regexMatchers = new Map<string, RegexMatcherCode>();
  for (const [key, re] of emitter.regexInstances) {
    const code = compileRegexMatcher(
      `${re.sym}_match`,
      re.pattern,
      re.flags,
      emitter.sizeType,
      !emitter.wasi,
    );
    if (code === null) continue;
    regexMatchers.set(key, code);
    for (const decl of code.decls) emitter.declare(decl);
  }
  // Replacers of global substitutions with a literal replacement; the call
  // sites register only patterns inside the compiled subset.
  const regexReplacers: RegexMatcherCode[] = [];
  for (const rr of emitter.regexReplacers.values()) {
    const code = compileRegexMatcher(
      rr.sym,
      rr.pattern,
      rr.flags,
      emitter.sizeType,
      !emitter.wasi,
      rr.replacement,
    );
    if (code === null)
      throw new InternalCompilerError(`llvm emitter bug: replacer ${rr.sym} did not compile`);
    regexReplacers.push(code);
    for (const decl of code.decls) emitter.declare(decl);
  }

  const out: TextPart[] = [
    `; Generated by scriptc (LLVM backend) from ${llvmCommentText(emitter.mod.sourceFile)}. Do not edit.`,
    // The header a tool needs to read this module with the alignments its
    // emission used: without a data layout, opt and llc assume i64 alignment
    // 4 and miscompile a 64-bit field the runtime stores at offset 8.
    ...(emitter.targetOptions.dataLayout === undefined || emitter.targetOptions.dataLayout === ""
      ? []
      : [`target datalayout = "${emitter.targetOptions.dataLayout}"`]),
    ...(emitter.targetOptions.targetTriple === undefined ||
    emitter.targetOptions.targetTriple === ""
      ? []
      : [`target triple = "${emitter.targetOptions.targetTriple}"`]),
    ``,
    // Type shapes shared with the runtime's C ABI. ScrStr is the header
    // prefix only (the flexible-array tail is concrete per literal);
    // ScrLogArg is { i32 tag; 8-byte union } — i64 at offset 8 matches
    // the C layout (4 bytes padding after the tag). ScrUnion/ScrClosure
    // mirror scr_runtime.h field-for-field (tag reads, slot peeks, the
    // fn pointer, and the caps[] tail all address through them).
    `%ScrStr = type { ${emitter.sizeType}, ${emitter.sizeType}, ${emitter.sizeType} }`,
    `%ScrLogArg = type { i32, i64 }`,
    `%ScrVt = type { ${emitter.sizeType}, ${emitter.sizeType}, ptr }`,
    `%ScrUnion = type { ${emitter.sizeType}, i32, ptr, ptr, ptr, i64 }`,
    `%ScrClosure = type { ${emitter.sizeType}, ptr, ${emitter.sizeType}, ptr, i32, i32, ptr, ptr }`,
    `%ScrFfiTable = type { ptr, ${emitter.sizeType}, ${emitter.sizeType}, ptr, i8, ptr, ptr, ${emitter.sizeType}, ${emitter.sizeType}, ${emitter.sizeType}, ptr, ptr }`,
    `%ScrRegex = type { ${emitter.sizeType}, ptr, ptr, ptr, double, ptr, ptr, ptr, ptr }`,
    // The library host-callback state (scr_core.h's ScrLibHostState, built
    // by lib-host-state.ts): native call sites GEP a channel's fn, ctx and
    // the callback-depth counter through it instead of calling the
    // accessors. Only a native library module can name it.
    ...(emitter.mod.lib !== undefined && !emitter.wasi ? [libHostStateType(emitter.sizeType)] : []),
    // ScrArr mirrors scr_runtime.h field-for-field: { rc, len (i32), cap
    // (i32), elem, cyc, spare, filled, data } (field numbers in
    // SCR_ARR_FIELD), where the dense states follow the cap value slots at
    // data, filled bounds the hole-free prefix, and spare holds the storage
    // flags and the registry id of the element type's RC descriptor
    // (%ScrArrOps, SCR_ELEM_REF only; the runtime assigns ids). An array
    // with out-of-line sparse, property or metadata storage keeps a pointer
    // to it in the word before its dense allocation. Live dynamic stream
    // commits swap its dense, presence and out-of-line storage while
    // preserving the target object's identity.
    `%ScrArr = type { ${emitter.sizeType}, i32, i32, i8, i8, i16, i32, ptr }`,
    `%ScrArrOps = type { ptr, ptr, ptr, i32 }`,
    // The ScrMap prefix { rc, key_kind, val_kind, traced } — the inline
    // RC fast paths test the traced byte (shapes.ts).
    ...(emitter.rcHelpers === null ? [] : [`%ScrMapRc = type { ${emitter.sizeType}, i8, i8, i8 }`]),
    // The complete ScrMap and its entries, read by the inline number-key
    // lookup (sc_map_entry_f64), the inline iteration steps
    // (sc_map_iter_entry, sc_map_iter_entry_num) and Map.size
    // (sc_map_size): field 5 is the i32 entry count, field 6 the i32 live
    // count, field 7 the i32 bucket count, entries and buckets fields 8 and
    // 9, field 10 the i64 absent-key filter, the direct index and its i32
    // length fields 11 and 12, field 13 the entry capacity, and the ops
    // tables, iteration depth and deleted-prefix head fields 14 to 17.
    ...(emitter.decls.has(NUMBER_MAP_ENTRY_DECL) ||
    emitter.decls.has(STRING_MAP_ENTRY_DECL) ||
    emitter.decls.has(STRING_MAP_ENTRY_C_DECL) ||
    emitter.decls.has(MAP_ITER_DECL) ||
    emitter.decls.has(MAP_ITER_NUM_DECL) ||
    emitter.decls.has(MAP_SIZE_DECL)
      ? [
          `%ScrMapIx = type { ${emitter.sizeType}, i8, i8, i8, i8, i32, i32, i32, ptr, ptr, i64, ptr, i32, i32, ptr, ptr, i32, i32 }`,
        ]
      : []),
    // The { key, val, hash } entry of every map but a number-key one, whose
    // entry is { key, val } (scr_map.h ScrMapNumEntry). String-keyed
    // reference reads load the value slot of the entry scr_map_entry_str
    // returns (map-number-lookup.ts).
    ...(emitter.decls.has(NUMBER_MAP_ENTRY_DECL) ||
    emitter.decls.has(STRING_MAP_ENTRY_DECL) ||
    emitter.decls.has(MAP_ITER_DECL) ||
    emitter.decls.has(MAP_ITER_NUM_DECL)
      ? [`%ScrMapEntry = type { i64, i64, i64 }`, `%ScrMapNumEntry = type { i64, i64 }`]
      : []),
    // A compact-value map's { key, hash, val } entry (scr_map.h ScrMapCEntry):
    // a 32-bit hash and the value as an address over 8.
    ...(emitter.decls.has(STRING_MAP_ENTRY_C_DECL)
      ? [`%ScrMapCEntry = type { i64, i32, i32 }`]
      : []),
    // The runtime error prefix { rc, vt, name, message, code, cause } and the
    // class-object shape { rc, pre, post, ctor, name } — field reads on
    // builtin errors and classval loads GEP through these.
    `%ScrError = type { ${emitter.sizeType}, ptr, ptr, ptr, ptr, ptr, i8, i8, i8, i8, i8, ptr, ptr }`,
    `%ScrClassObj = type { ${emitter.sizeType}, ${emitter.sizeType}, ${emitter.sizeType}, ptr, ptr, ${emitter.sizeType}, ${emitter.sizeType}, ptr, ptr, ptr, ${emitter.sizeType} }`,
    // The runtime emitter prefix { rc, vt, reg, cls } — user subclasses
    // embed it (classes.ts), and bare-emitter GEPs address through it.
    `%ScrEmitter = type { ${emitter.sizeType}, ptr, ptr, ptr }`,
    // The runtime stream layout { rc, vt, reg, cls, st } — one struct
    // for all five stream classes; stream subclasses embed it.
    `%ScrStream = type { ${emitter.sizeType}, ptr, ptr, ptr, ptr }`,
    // The EventTarget and Event subclass prefixes { rc, vt, state, cls }.
    ...(emitter.classMeta.has(RUNTIME_EVENT_TARGET_CLASS)
      ? [`%ScrEventTargetObj = type { ${emitter.sizeType}, ptr, ptr, ptr }`]
      : []),
    ...(emitter.classMeta.has(RUNTIME_EVENT_CLASS)
      ? [`%ScrEventObj = type { ${emitter.sizeType}, ptr, ptr, ptr }`]
      : []),
    // The catch-binding snapshot box { rc, kind, f64, b, payload,
    // retain_fn, release_fn, trace_fn } — caughtTest kind reads and
    // caughtNarrow payload extraction GEP through it (offsets match
    // scr_runtime.h's natural alignment: kind at 8, f64 at 16, b at 24,
    // payload at 32).
    `%ScrCaught = type { ${emitter.sizeType}, i32, double, i8, ptr, ptr, ptr, ptr }`,
    // ScrBytes { rc, len, elem(i32+pad), data, backing, brands, shared }. Indexed
    // typed-array access GEPs through this directly: the IR type already
    // fixes elem, so the hot path needs neither a runtime kind load nor
    // the generic scr_bytes_get/set call.
    `%ScrBytes = type { ${emitter.sizeType}, ${emitter.sizeType}, i32, ptr, ptr, i8, i8, i8, i8, ptr }`,
    // The capture box { rc, kind, obj_retain, obj_release, obj_trace,
    // slot } — TDZ reads peek the payload slot (offset 40) directly.
    `%ScrBox = type { ${emitter.sizeType}, i32, ptr, ptr, ptr, i64 }`,
    // The stack buffer of the emitted JSON serializers { data, len, cap }.
    `%ScrJsonBuf = type { ptr, ${emitter.sizeType}, ${emitter.sizeType}, ptr, ${emitter.sizeType}, ${emitter.sizeType} }`,
    // The dynCheck error-path spine { parent, key, index } — the emitted
    // builders stack-allocate one per recursion level (dyn.ts).
    `%ScrDynPath = type { ptr, ptr, ${emitter.sizeType} }`,
    `%ScrIslandModule = type { ptr, ptr, ${emitter.sizeType}, ${emitter.sizeType}, i32, ptr, ${emitter.sizeType}, ${emitter.sizeType} }`,
    `%ScrIslandEdge = type { ptr, ptr, ptr, i32 }`,
    // A generator's prefix { rc, receiver, fiber, state, out } and its
    // value slot { kind, f64, b, payload, release_fn } (scr_async.c pins
    // both): number and boolean yields and drives address OUT directly.
    ...(emitter.usesGenSlots
      ? [
          `%ScrGenSlot = type { i32, double, i8, ptr, ptr }`,
          `%ScrGenHead = type { ${emitter.sizeType}, ptr, ptr, i32, %ScrGenSlot }`,
        ]
      : []),
  ];
  for (const line of shapes.typeDefs) out.push(line);
  for (const line of classShapes.typeDefs) out.push(line);
  if (emitter.needsDynAbsent) {
    // The ABSENT marker of an optional checked-dynamic record field slot:
    // an immortal ScrDyn (rc == SIZE_MAX, so RC and the collector skip it)
    // of kind SCR_DYN_UNDEF (= 6), address-distinct from the module-wide
    // scr_dyn_undefined() singleton. Layout follows scr_dyn.h: rc, i32
    // kind, four bools, then the payload union. Compiled code only
    // compares its address (reads select it to scr_dyn_undefined, boxing
    // omits it, presence tests compare it), so the payload is zero.
    const S = emitter.sizeType;
    out.push(
      `${DYN_ABSENT} = internal global { ${S}, i32, i8, i8, i8, i8, [8 x i8] } { ${S} -1, i32 6, i8 0, i8 0, i8 0, i8 0, [8 x i8] zeroinitializer } ; optional dyn absent field`,
      ``,
    );
  }
  // Thread-instanced library state (abi.instance_per_thread): the
  // program TU's mutable globals — module globals, run-once guards, the
  // lazily-compiled regex literal caches — and the runtime globals its
  // init stamps live in thread-local storage, matching the runtime
  // objects compiled with -DSCR_THREAD_INSTANCES. Immutable interned
  // data (string literals, unit arms, template arrays, vtables) stays
  // shared.
  const tl = threadLocalGlobals(emitter.mod) ? "thread_local " : "";
  // The program's own mutable storage follows threadLocalCode: a program
  // that links the worker units for MessageChannel but starts no Worker runs
  // compiled code on one thread only.
  const codeTl = emitter.threadLocalCode ? "thread_local " : "";
  out.push(
    ``,
    `@scr_error_vts = external ${tl}global [${RUNTIME_ERROR_CLASSES.size} x %ScrVt]`,
    `declare void @scr_init()`,
    ...(emitter.compactRegion ? [`declare void @scr_plr_init()`] : []),
    // A compact field holding an array, a map, a set or a heap instance
    // (emitter.windowRefs) keeps address >> 3 in 32 bits.
    ...(emitter.windowRefs ? [`declare void @scr_sa_require_window()`] : []),
    `declare void @scr_lib_init(i32, ptr)`,
    ...(emitter.mod.workers ? [`declare void @scr_runtime_workers_v8()`] : []),
    ...(emitter.stackChecks?.size ? [`declare void @scr_stack_guard_init()`] : []),
    ...(emitter.runtimeAbiMarker && emitter.mod.lib === undefined
      ? [`declare void @${RUNTIME_ABI_MARKER}()`]
      : []),
    // Overrides the runtime's weak default (scr_lib.c).
    ...(emitter.detachedExit && emitter.mod.lib === undefined
      ? [`@scr_detached_exit = constant i8 1`]
      : []),
    // Overrides the runtime's weak default (scr_console.c).
    ...(emitter.stdoutBuffering && emitter.mod.lib === undefined
      ? [`@scr_stdout_buffering = constant i8 1`]
      : []),
  );
  if (emitter.abortFrames) for (const d of ABORT_FRAMES_DECLARATIONS) emitter.declare(d);
  if (emitter.nullableUnions.usesUnitKeys) {
    // What the two helpers of the key escape call (string-union-keys.ts).
    emitter.declare(`declare ptr @scr_str_concat(ptr, ptr)`);
    emitter.declare(`declare ptr @scr_str_new(ptr, ${emitter.sizeType})`);
  }
  for (const d of emitter.decls) out.push(d);
  out.push(``);
  const flushedDecls = new Set(emitter.decls);
  {
    // ThreadSlots blocks keep the runtime fact: they are few, and their
    // experimental semantics stay identical in every worker-mode build.
    out.push(...threadSlotsBlockDefinitions(emitter.threadSlotsBlocks, tl !== ""));
    const site = (name: string): string => siteNames.get(name) ?? name;
    for (let n = 0; n < emitter.dynReadIcSites; n++)
      out.push(
        `@${site(`sc_dyn_read_ic_${n}`)} = internal ${codeTl}global { ptr, ${emitter.sizeType}, ${emitter.sizeType}, ptr } zeroinitializer`,
      );
    for (let n = 0; n < emitter.jsIcSiteCount; n++) {
      // Table mode: the site names its record's byte offset in its source
      // file's table, which the entry allocates per thread on the heap. The
      // global stays one symbol per site so nameSitesByOwner keeps each
      // function's text stable.
      if (emitter.jsIcTableMode) {
        const offset = emitter.icSiteOffsets[n];
        if (offset === undefined)
          throw new InternalCompilerError(`llvm emitter bug: IC site ${n} has no table offset`);
        out.push(`@${site(`sc_js_ic_${n}`)} = internal constant i64 ${offset}`);
      } else
        out.push(
          `@${site(`sc_js_ic_${n}`)} = internal ${codeTl}global [${JS_IC_WORDS} x i64] zeroinitializer`,
        );
    }
    if (emitter.jsIcTableMode)
      for (const [group] of emitter.icFileSiteCounts)
        out.push(`@${emitter.icFileSlot(group)} = internal thread_local global ptr null`);
    for (let n = 0; n < emitter.jsGroupCount; n++)
      out.push(
        `@${site(`sc_js_group_${n}`)} = internal ${codeTl}global [${JS_GROUP_WORDS} x i64] zeroinitializer`,
      );
    for (const [name, keys] of emitter.jsGroupKeysTable)
      out.push(
        `${name} = internal constant [${keys.length} x ptr] [${keys.map((key) => `ptr ${key}`).join(", ")}]`,
      );
  }
  if (emitter.jsIcTableMode && emitter.icFileSiteCounts.size > 0) {
    // Per-thread inline-cache tables (emitter.jsIcTableMode). A worker
    // executable's IC records would otherwise all be static TLS, which the
    // loader places at the top of every thread's stack: a large program's
    // cache is megabytes, and the default 8 MiB stack could not hold it.
    // Each source file's table is heap storage behind a thread_local
    // pointer, allocated when a context thread starts and freed when the
    // thread exits.
    if (!emitter.targetWindows) out.push(`@sc_ic_key = internal global ${emitter.sizeType} 0`);
    if (emitter.targetWindows)
      // Windows has no pthread thread-exit destructors: each context thread
      // links its blocks on one thread_local head, and the last step of the
      // context's exit stack frees the list.
      out.push(`@sc_ic_head = internal thread_local global ptr null`);
    out.push(
      `define internal void @sc_ic_free_blocks(ptr %head) {`,
      `entry:`,
      `  br label %loop`,
      `loop:`,
      `  %block = phi ptr [ %head, %entry ], [ %next, %body ]`,
      `  %done = icmp eq ptr %block, null`,
      `  br i1 %done, label %end, label %body`,
      `body:`,
      `  %next = load ptr, ptr %block`,
      `  call void @free(ptr %block)`,
      `  br label %loop`,
      `end:`,
      `  ret void`,
      `}`,
      ``,
    );
    if (emitter.targetWindows)
      out.push(
        `define internal void @sc_ic_release_thread() {`,
        `entry:`,
        `  %head = load ptr, ptr @sc_ic_head`,
        `  store ptr null, ptr @sc_ic_head`,
        `  call void @sc_ic_free_blocks(ptr %head)`,
        `  ret void`,
        `}`,
        ``,
      );
    out.push(
      `define internal ptr @sc_ic_new(i64 %bytes) {`,
      `entry:`,
      `  %total = add i64 %bytes, 16`,
      `  %raw = call ptr @calloc(i64 1, i64 %total)`,
      `  %none = icmp eq ptr %raw, null`,
      `  br i1 %none, label %oom, label %ok`,
      `oom:`,
      `  call void @sc_oom()`,
      `  unreachable`,
      `ok:`,
    );
    if (!emitter.targetWindows)
      out.push(
        `  %key = load ${emitter.sizeType}, ptr @sc_ic_key`,
        `  %head = call ptr @pthread_getspecific(${emitter.sizeType} %key)`,
        `  store ptr %head, ptr %raw`,
        `  call i32 @pthread_setspecific(${emitter.sizeType} %key, ptr %raw)`,
      );
    else
      out.push(
        `  %head = load ptr, ptr @sc_ic_head`,
        `  store ptr %head, ptr %raw`,
        `  store ptr %raw, ptr @sc_ic_head`,
      );
    out.push(`  %data = getelementptr inbounds i8, ptr %raw, i64 16`, `  ret ptr %data`, `}`, ``);
  }
  if (nodeIslandModulesCall !== null) out.push(...nodeIslandModulesCall.globals);
  for (const table of emitter.constantNumericTables.values()) {
    const n = table.values.length;
    let tableTmp = 0;
    const tableIndex = exactIndexLines("%i", String(n), "i64", () => `%ix${tableTmp++}`);
    out.push(
      `@${table.symbol} = private constant [${n} x double] [${table.values.map((v) => `double ${f64Lit(v)}`).join(", ")}]`,
      `define internal double @${table.symbol}_get(ptr %a, double %i) alwaysinline #0 {`,
      `entry:`,
      `  %initialized = icmp ne ptr %a, null`,
      ...tableIndex.lines.map((line) => `  ${line}`),
      `  %safe = and i1 %initialized, ${tableIndex.ok}`,
      `  br i1 %safe, label %read, label %fallback`,
      `read:`,
      `  %slot = getelementptr inbounds [${n} x double], ptr @${table.symbol}, i64 0, i64 ${tableIndex.wide}`,
      `  %value = load double, ptr %slot`,
      `  ret double %value`,
      `fallback:`,
      `  %generic = call double @scr_arr_get_number(ptr %a, double %i)`,
      `  ret double %generic`,
      `}`,
      ``,
    );
  }
  for (const [text, lit] of emitter.literals) {
    // Immortal interned ScrStr: { rc = SIZE_MAX, len, cap = len, bytes\0 } —
    // the runtime ABI’s static table, retain/release skip rc == SIZE_MAX.
    // 64-bit (little-endian) targets split the capacity word: the high
    // half carries the precomputed Map key hash (SCR_STR_HASH_CACHE).
    // Bit 31 marks all-ASCII literals (SCR_STR_ASCII_BIT) on every target.
    const capWord =
      emitter.sizeType === "i64"
        ? literalCapWord(wtf8Bytes(text))
        : literalCapWord32(wtf8Bytes(text));
    out.push(
      `@${lit.sym} = internal global { ${emitter.sizeType}, ${emitter.sizeType}, ${emitter.sizeType}, [${lit.len + 1} x i8] } ` +
        `{ ${emitter.sizeType} -1, ${emitter.sizeType} ${lit.len}, ${emitter.sizeType} ${capWord}, [${lit.len + 1} x i8] c"${llStrBytes(text)}" }`,
    );
  }
  if (emitter.literals.size > 0) out.push(``);
  for (const lit of emitter.bigintLiterals.values()) {
    // Immortal ScrBigInt: { rc = SIZE_MAX, len, sign, cap, limbs } with
    // pointer-sized little-endian limbs (scr_bigint.c); zero keeps one
    // zero limb so limb 0 is always readable.
    const size = emitter.sizeType;
    const limbBits = size === "i64" ? 64n : 32n;
    const mask = (1n << limbBits) - 1n;
    const limbs: string[] = [];
    for (let m = lit.value < 0n ? -lit.value : lit.value; m > 0n; m = m >> limbBits) {
      limbs.push(`${size} ${m & mask}`);
    }
    const len = limbs.length;
    if (len === 0) limbs.push(`${size} 0`);
    const sign = lit.value < 0n ? -1 : lit.value > 0n ? 1 : 0;
    out.push(
      `@${lit.sym} = internal global { ${size}, ${size}, i32, i32, [${limbs.length} x ${size}] } ` +
        `{ ${size} -1, ${size} ${len}, i32 ${sign}, i32 ${limbs.length}, [${limbs.length} x ${size}] [${limbs.join(", ")}] }`,
    );
  }
  if (emitter.bigintLiterals.size > 0) out.push(``);
  for (const [key, sym] of emitter.unitInstances) {
    // One immortal instance per unit-armed (union, tag): tag set, payload
    // slot and RC entry points zero — retain/release/collector all skip
    // rc == SIZE_MAX, so these never join the RC audit or a trace walk.
    const [unionId, tag] = key.split(":");
    out.push(
      `@${sym} = internal global %ScrUnion { ${emitter.sizeType} -1, i32 ${tag}, ptr null, ptr null, ptr null, i64 0 } ; ${llvmCommentText(unionId ?? "")} unit arm`,
    );
  }
  if (emitter.unitInstances.size > 0) out.push(``);
  for (const [unionId, sym] of emitter.retypeGuards) {
    // Thread-local like module globals: a thread's cast caches hold only
    // its own boxes. Never written, the flag folds to false.
    out.push(
      `@${sym} = internal ${codeTl}global i8 0 ; ${llvmCommentText(unionId)} boxes in a cast cache`,
    );
  }
  if (emitter.retypeGuards.size > 0) out.push(``);
  for (const [unionId, sym] of emitter.absentInstances) {
    // One immortal ABSENT field-slot instance per undefined-armed union:
    // the undefined arm's tag with payload 1 (ordinary unit instances
    // carry 0). Every tag reader sees undefined; recordHas and the
    // field reads compare tag and payload, never the address, so the
    // per-object copies of separately compiled units agree.
    const tag = undefinedArmTag({ kind: "union", unionId }, emitter.unionsById);
    out.push(
      `@${sym} = internal global %ScrUnion { ${emitter.sizeType} -1, i32 ${tag}, ptr null, ptr null, ptr null, i64 ${ABSENT_FIELD_PAYLOAD} } ; ${llvmCommentText(unionId)} absent field`,
    );
  }
  if (emitter.absentInstances.size > 0) out.push(``);
  if (emitter.needsUnionNone)
    out.push(
      `@sc_union_none = internal constant %ScrUnion zeroinitializer ; NULL union dummy read by inline stores`,
      ``,
    );
  if (emitter.nullableUnions.usesNullSentinel) {
    // `null` in every `C | null | undefined` union (NULL is undefined):
    // one module-scope immortal object like the ABSENT sentinel.
    const S = emitter.sizeType;
    out.push(
      `${NULLABLE_NULL} = internal global { ${S}, ${S}, ${S}, ${S} } { ${S} -1, ${S} 0, ${S} 0, ${S} 0 } ; nullable null arm`,
      ``,
    );
  }
  if (emitter.nullableUnions.usesUnitKeys) {
    // The keys a Map or Set of a string-key union stores for `undefined`
    // and `null` (string-union-keys.ts): two immortal strings like the
    // literals above, which no stored string equals; then the byte an
    // escaped key starts with, and the two helpers of the escape.
    const S = emitter.sizeType;
    for (const symbol of [UNIT_KEY_UNDEFINED, UNIT_KEY_NULL, UNIT_KEY_ESCAPE]) {
      const bytes = unitKeyBytes(symbol);
      const capWord = S === "i64" ? literalCapWord(bytes) : literalCapWord32(bytes);
      out.push(
        `${symbol} = internal global { ${S}, ${S}, ${S}, [${bytes.length + 1} x i8] } ` +
          `{ ${S} -1, ${S} ${bytes.length}, ${S} ${capWord}, [${bytes.length + 1} x i8] c"${llvmBytes(bytes)}" } ; unit key`,
      );
    }
    out.push(``, ...unitKeyHelperDefinitions(S));
  }
  if (emitter.needsNullableAbsent) {
    // The ABSENT field-slot state of every nullable-pointer union: one
    // module-scope immortal object (rc == SIZE_MAX), distinct from NULL
    // (undefined) and from every instance. RC entry points and the
    // collector skip it like any immortal; field reads compare its address.
    const S = emitter.sizeType;
    out.push(
      `${NULLABLE_ABSENT} = internal global { ${S}, ${S}, ${S}, ${S} } { ${S} -1, ${S} 0, ${S} 0, ${S} 0 } ; nullable absent field`,
      ``,
    );
  }
  for (const [key, re] of emitter.regexInstances) {
    // One immortal ScrRegex per (pattern, flags) literal, pointing at
    // the interned source/flags strings. The bc and translated-program
    // slots start null (lazy compile, cached by the runtime) — a mutable
    // global, not constant. The last slot is the build-time matcher.
    const matcher = regexMatchers.has(key) ? `@${re.sym}_match` : "null";
    out.push(
      `@${re.sym} = internal ${codeTl}global %ScrRegex { ${emitter.sizeType} -1, ptr ${re.src}, ptr ${re.fl}, ptr null, double 0.0, ptr null, ptr null, ptr ${matcher}, ptr null } ; ${llvmCommentText(key.replace(/\n/g, "\\n"))}`,
    );
  }
  if (emitter.regexInstances.size > 0) out.push(``);
  for (const code of regexMatchers.values()) out.push(...code.lines, ``);
  for (const code of regexReplacers) out.push(...code.lines, ``);
  for (const [, inst] of emitter.templateStringsInstances) {
    // One immortal ScrArr per tagged-template site: a data global of
    // interned cooked-string literals, and the ScrArr header over it
    // (rc == SIZE_MAX, len == cap == filled, SCR_ELEM_STR = 2, no REF entry
    // points, no state bytes: every dense slot is present). Reads retain
    // immortal strings — a no-op. Slots are 8 bytes on every target: on
    // 32-bit targets each holds the pointer in its low half and zero in its
    // high half.
    const n = inst.slots.length;
    const wide = emitter.sizeType === "i64";
    const slot = wide ? "ptr" : "<{ ptr, i32 }>";
    const slotValue = (s: string): string =>
      wide ? `ptr ${s}` : `<{ ptr, i32 }> <{ ptr ${s}, i32 0 }>`;
    out.push(
      `@${inst.sym}_data = internal constant [${n} x ${slot}] [ ${inst.slots.map(slotValue).join(", ")} ], align 8`,
      `@${inst.sym} = internal global %ScrArr { ${emitter.sizeType} -1, i32 ${n}, i32 ${n}, i8 2, i8 0, i16 0, i32 ${n}, ptr @${inst.sym}_data }`,
      // The site's heap copy of the header (expr-primitives.ts).
      ...(emitter.compactRegion ? [`@${inst.sym}_win = internal global ptr null, align 8`] : []),
    );
  }
  if (emitter.templateStringsInstances.size > 0) out.push(``);
  for (const [text, c] of emitter.cstrs) {
    // NUL-terminated byte-array constants for scr_jb_puts and indentation.
    out.push(`@${c.sym} = internal constant [${c.len + 1} x i8] c"${llStrBytes(text)}"`);
  }
  if (emitter.cstrs.size > 0) out.push(``);
  for (const [body, sym] of emitter.mapOpsConsts) {
    // A ScrMapOps, or a ScrMapIdentityOps (promise keys) with one more field.
    const fields = body
      .split(", ")
      .map(() => "ptr")
      .join(", ");
    out.push(`@${sym} = internal constant { ${fields} } { ${body} }`);
  }
  if (emitter.mapOpsConsts.size > 0) out.push(``);
  for (const c of emitter.arrayConstData.values()) {
    // A static table's data is the array's own storage, and ScrArr's slot
    // field is 64-bit: keep the block aligned even for i32 elements. The
    // header is initialized here too, like a tagged template's: it is a
    // module's shared image, and a worker build or a thread-instanced
    // library initializes that image in more than one thread, so writing the
    // fields after the program starts would be an unsynchronized write to
    // the same array metadata. `values` holds the rendered literals (emitter
    // staticArrayData): they cross a chunk's JSON boundary unrounded.
    const values = c.values.map((v) => `${c.type} ${v}`);
    const n = c.values.length;
    out.push(`@${c.sym} = internal constant [${n} x ${c.type}] [ ${values.join(", ")} ], align 8`);
    out.push(
      `@${c.sym}_h = internal global %ScrArr { ${emitter.sizeType} -1, i32 ${n}, i32 ${n}, i8 ${c.type === "i32" ? SCR_ELEM_I32 : SCR_ELEM_F64}, i8 0, i16 0, i32 ${n}, ptr @${c.sym} }`,
    );
  }
  if (emitter.arrayConstData.size > 0) out.push(``);
  for (const [definition, sym] of emitter.imageDataSyms) out.push(`@${sym} = ${definition}`);
  if (emitter.imageDataSyms.size > 0) out.push(``);
  for (const sym of emitter.methodIdSlots.values()) out.push(`@${sym} = internal global i32 -1`);
  if (emitter.methodIdSlots.size > 0) out.push(``);

  for (const line of ffiCallbacks.globals) out.push(line);
  if (ffiCallbacks.globals.length > 0) out.push(``);
  for (const g of globals) {
    const ty = emitter.llType(g.type);
    const zero = ty === "double" ? f64Lit(0) : ty === "ptr" ? "null" : ty === "i64" ? "0" : "false";
    const debug = emitter.debug?.global(g);
    out.push(
      `@${mangleGlobal(g.id)} = internal ${codeTl}global ${ty} ${zero}${debug ? `, !dbg ${debug}` : ""} ; ${llvmCommentText(g.name)}`,
    );
  }
  if (globals.length > 0) out.push(``);
  const startupSymbols = writeDefinitions(
    out,
    emitter.targetOptions.functionLayout,
    [
      helpers,
      ffiCallbacks.defs,
      shapes.defs,
      classShapes.defs,
      classObjDefs,
      emitter.walkers.defs,
      emitter.dyn.defs,
      wrappers,
      asyncDefs,
      emitter.resolveThunkDefs,
    ],
    fnDefs,
    partitionGroupLines(emitter.mod.functions),
    partitionEntries(emitter.mod.functions, emitter.mod.sourceFile),
    // The entry and the initialisers start the start-up walk, whether or not
    // the layout lists them.
    emitter.mod.functions.flatMap((fn, i) => {
      if (fn.name !== "%main" && !fn.name.startsWith("%init.")) return [];
      const part = fnDefs[i];
      return [part === undefined ? "" : textOfPart(part)];
    }),
    emitter.targetOptions.startupSection === true,
  );
  if (startupSymbols.length > 0)
    out.push("", `${STARTUP_ORDER_MARKER} ${startupSymbols.join(" ")}`);
  if (fnDefs.length === 0) out.push("");
  out.push(PARTITION_GROUP_END, "");
  // WebAssembly modules translated into this program, and the registry.
  for (const line of emitWasmModules(
    emitter.mod,
    flushedDecls,
    emitter.wasmBoundsChecks,
    targetCpuAttribute(emitter.targetCpu),
  ))
    out.push(line);
  // The traces the weak analysis reads; overrides the runtime's weak, empty
  // default (scr_json.c).
  for (const line of weakTraceTable(emitter.weakTraces)) out.push(line);
  if (fnSources !== null) {
    // Declared inline: the extern block already flushed (the
    // scr_error_set_traced precedent).
    out.push(`declare void @scr_dyn_fn_source_install(ptr)`, ``);
  }

  // main(): scr_init, the program-dependent error-vt interval stamps,
  // scr_lib_init(argc, argv), then the entry function. An uncaught
  // exception escaping top-level code prints and exits 1 (Node).
  // The exception epilogue is emitted when the entry may throw.
  const stamps: string[] = [...errorViews];
  for (const iv of emitter.errorIntervals) {
    const fields: [number, number][] = [
      [0, iv.pre],
      [1, iv.post],
    ];
    for (const [field, value] of fields) {
      stamps.push(
        `  store ${emitter.sizeType} ${value}, ptr getelementptr inbounds ([${RUNTIME_ERROR_CLASSES.size} x %ScrVt], ptr @scr_error_vts, i64 0, i64 ${iv.kind}, i32 ${field})${field === 1 ? ` ; ${llvmCommentText(iv.lib)}` : ""}`,
      );
    }
  }
  if (emitter.emitterInterval !== null) {
    // The runtime emitter vtable's interval (emitterVtStampLines): bare
    // EventEmitter instances answer instanceof and dispatch dynamic
    // teardown under THIS module's preorder numbering.
    out.push(`@scr_emitter_vt = external ${tl}global %ScrVt`, ``);
    stamps.push(
      `  store ${emitter.sizeType} ${emitter.emitterInterval.pre}, ptr getelementptr inbounds (%ScrVt, ptr @scr_emitter_vt, i64 0, i32 0)`,
      `  store ${emitter.sizeType} ${emitter.emitterInterval.post}, ptr getelementptr inbounds (%ScrVt, ptr @scr_emitter_vt, i64 0, i32 1) ; EventEmitter`,
    );
  }
  for (const iv of emitter.streamIntervals) {
    // The runtime stream vtables' intervals (streamVtStampLines) — the
    // emitter story: instanceof and dynamic teardown dispatch through
    // them.
    out.push(`@${iv.vt} = external ${tl}global %ScrVt`);
    stamps.push(
      `  store ${emitter.sizeType} ${iv.pre}, ptr getelementptr inbounds (%ScrVt, ptr @${iv.vt}, i64 0, i32 0)`,
      `  store ${emitter.sizeType} ${iv.post}, ptr getelementptr inbounds (%ScrVt, ptr @${iv.vt}, i64 0, i32 1) ; ${llvmCommentText(iv.lib)}`,
    );
  }
  if (emitter.streamIntervals.length > 0) out.push(``);
  if ([...emitter.literals.keys(), ...emitter.cstrs.keys()].some(hasLoneSurrogate)) {
    // The runtime skips surrogate work until a lone surrogate may exist
    // (scr_wtf8_any); its own producers note one, and literals do here.
    out.push(`declare void @scr_wtf8_note()`, ``);
    stamps.push(`  call void @scr_wtf8_note()`);
  }
  if (emitter.errorIntervals.length > 0 && emitter.tracedShapes.has("object:%Error")) {
    // The cycle fixpoint marked the Error hierarchy (a user subclass
    // holds cycle-capable fields — capability is hierarchy-uniform), so
    // the runtime's own error allocations need collector headers too.
    // Declared inline: the extern block already flushed (LLVM is
    // order-free, the helper-defs precedent).
    out.push(`declare void @scr_error_set_traced()`, ``);
    stamps.push(`  call void @scr_error_set_traced()`);
  }
  if ((entryMayThrow || runsLoop) && emitter.mod.lib === undefined) {
    // Declared inline: the extern block already flushed (LLVM is
    // order-free — the scr_error_set_traced precedent). Only the
    // printer emits here (nothing else declares it); scr_exc_pending
    // and the loop entry points rode the Set before the flush.
    out.push(
      `declare void @scr_exc_print_uncaught()`,
      `declare zeroext i1 @scr_exc_handle_uncaught(i1 zeroext)`,
      ``,
    );
  }
  // Every array of a prototype-bearing element kind carries the collector
  // header, so the stamps that set the flags are shared by the executable
  // entry and the library initializer: both run them before compiled code can
  // allocate an array.
  for (const kind of prototypeArrayKinds)
    stamps.push(`  call void @scr_arr_force_cyclic_kind(double ${kind}.0)`);
  if (emitter.mod.lib !== undefined) {
    // LIBRARY mode: no @main — the profile-declared external
    // symbols specified by the library IR instead.
    for (const line of emitter.emitLibDefs(globals, globalReleaseLines, stamps)) out.push(line);
    for (const line of emitter.inlineRcTail(flushedDecls)) out.push(line);
    // A metadata table for a large program holds more lines than one call
    // can take as arguments: append each table's lines one at a time.
    for (const line of functionAttributes(emitter, hasNoInlineRecordClone)) out.push(line);
    out.push(``);
    for (const line of emitter.fieldAliasMetadata()) out.push(line);
    for (const line of loopUnrollMetadata(out)) out.push(line);
    if (emitter.debug !== null) out.push(emitter.debug.render());
    return out;
  }
  if (emitter.abortFrames) out.push(...abortFramesDefinition(FN_ATTRS));
  // Each context's thread allocates the per-file inline-cache tables before
  // the program's module initializers can read them (js-ic table mode).
  const icTableInit: string[] = [];
  let icTableIndex = 0;
  if (emitter.jsIcTableMode) {
    for (const [group, count] of emitter.icFileSiteCounts) {
      const slot = `%ic_table.${icTableIndex++}`;
      icTableInit.push(
        `  ${slot} = call ptr @sc_ic_new(i64 ${count * JS_IC_WORDS * 8})`,
        `  store ptr ${slot}, ptr @${emitter.icFileSlot(group)}`,
      );
    }
    // Windows frees a thread's tables as its last exit-stack step: the cache
    // records that point into them are cleared by an earlier one, and this
    // registration runs before any record can join that stack.
    if (emitter.targetWindows && emitter.icFileSiteCounts.size > 0)
      icTableInit.push(`  %ic.release = call i32 @scr_context_atexit(ptr @sc_ic_release_thread)`);
  }
  const classKeyCalls = classTypeKeyRegistrationLines(emitter);
  if (classKeyCalls.length > 0) out.push(`declare void @scr_dyn_typed_class_set_key(ptr, ptr)`, ``);
  const entryStart = out.length;
  // A large module has one release line pair per refcounted global: spreading
  // them (or the other epilogues' releases) into push() overflows the engine's
  // argument limit on a big batch. Append an array element by element.
  const pushAll = (...items: (string | readonly string[])[]): void => {
    for (const item of items) {
      if (typeof item === "string") out.push(item);
      else for (const line of item) out.push(line);
    }
  };
  pushAll(
    `define i32 @${emitter.mod.workers ? "sc_context_entry" : emitter.wasi ? "__main_argc_argv" : "main"}(i32 %argc, ptr %argv) ${FN_ATTRS} {`,
    `entry:`,
    ...(emitter.runtimeAbiMarker ? [`  call void @${RUNTIME_ABI_MARKER}()`] : []),
    ...(emitter.cpuDispatch && !emitter.mod.workers ? [CPU_LEVEL_INIT_CALL] : []),
    ...(lanePlansEnabled(emitter) ? [LANE_INIT_CALL] : []),
    ...(emitter.mod.workers ? [`  call void @scr_runtime_workers_v8()`] : []),
    `  call void @scr_init()`,
    ...classKeyCalls,
    ...(emitter.abortFrames ? [ABORT_FRAMES_INSTALL] : []),
    // Compressed fields hold addresses in the program-lifetime region, which
    // is reserved below 32 GiB before compiled code runs.
    ...(emitter.compactRegion ? [`  call void @scr_plr_init()`] : []),
    // A reference block the window cannot serve ends the process here rather
    // than reaching a compact field, which would truncate its address.
    ...(emitter.windowRefs ? [`  call void @scr_sa_require_window()`] : []),
    // Each context (the main thread, every worker) installs its stack
    // guard before running compiled code that checks it.
    ...(emitter.stackChecks?.size ? [`  call void @scr_stack_guard_init()`] : []),
    ...icTableInit,
    ...stamps,
    // Event-surface programs (signal/exit listeners) fill the loop's
    // nullable event hooks before %main — scr_events.c links only when
    // this line is emitted (native/executable.ts gates on the same predicate).
    ...(usesEvents ? [`  call void @scr_events_install()`] : []),
    // assert.ifError's inspect table: installed here, not from a constructor,
    // so a program that only prints keeps the renderer out of its link.
    ...(usesAssertInspect ? [`  call void @scr_inspect_install()`] : []),
    // The runtime prints a boxed function through the program's own source
    // rows, so a program with any installs its lookup before %main runs.
    ...(fnSources !== null
      ? [`  call void @scr_dyn_fn_source_install(ptr @${fnSources.symbol})`]
      : []),
    ...(usesChildProcess ? [`  call void @scr_child_dyn_install()`] : []),
    ...(usesChildErrorEvent ? [`  call void @scr_child_error_event_install()`] : []),
    ...(childStreamBoxes
      ? [
          `  call void @scr_child_dyn_streams_install(ptr @scr_stream_child_ops, ptr @${childStreamBoxes[0]}, ptr @${childStreamBoxes[1]})`,
        ]
      : []),
    ...(workerStdioBox || workerStdinBox
      ? [
          `  call void @scr_worker_stdio_install(ptr @scr_stream_child_ops, ptr ${workerStdioBox ? `@${workerStdioBox}` : "null"}, ptr ${workerStdinBox ? `@${workerStdinBox}` : "null"})`,
        ]
      : []),
    // fs.watch programs fill the loop's watch hooks the same way —
    // scr_watch.c links only when this line is emitted.
    ...(usesFsWatch ? [`  call void @scr_watch_install()`] : []),
    // fs.watchFile programs register the poller unit's atexit cleanup the
    // same way — scr_watch_file.c links only when this line is emitted.
    ...(usesFsWatchFile ? [`  call void @scr_watch_file_install()`] : []),
    ...(usesFsWatchEvents ? [`  call void @scr_watch_events_install()`] : []),
    ...(nodeIslandConfig
      ? [
          `  call void @scr_node_island_install(ptr ${nodeIslandConfig[0]}, ptr ${nodeIslandConfig[1]})`,
        ]
      : []),
    ...(nodeIslandModulesCall === null ? [] : [nodeIslandModulesCall.call]),
    ...(emitter.ffiHasForeignCallback ? [`  call void @scr_ffi_install()`] : []),
    ...(snapshotsTlsCa ? [`  call void @scr_tls_ca_install()`] : []),
    ...(usesFetch ? [`  call void @scr_fetch_install()`] : []),
    ...(usesAsyncHooks ? [`  call void @scr_async_hooks_install()`] : []),
    ...(usesUrlIdna ? [`  call void @scr_url_idna_install()`] : []),
    ...(usesDynBufferMembers ? [`  call void @scr_bytes_buffer_members_install()`] : []),
    ...(usesSymbolFor ? [`  call void @scr_sym_for_install()`] : []),
    ...(usesToPrimitiveNumber ? [`  call void @scr_dyn_to_primitive_number_install()`] : []),
    ...(usesRejectionEvents ? [`  call void @scr_rjh_owed_install()`] : []),
    ...(usesDynConstructors ? [`  call void @scr_dyn_global_constructor_install()`] : []),
    ...(usesDynCtorDate ? [`  call void @scr_dyn_ctor_date_install()`] : []),
    ...(usesDynCtorCollections ? [`  call void @scr_dyn_ctor_collections_install()`] : []),
    ...(usesNet || usesWebSocket || usesFetch
      ? [`  call void @scr_net_install()`, `  call void @scr_net_dyn_install()`]
      : []),
    ...(usesNetLookup ? [`  call void @scr_net_lookup_install()`] : []),
    ...(usesHttp || usesFetch ? [`  call void @scr_http_dyn_install()`] : []),
    ...(usesProxy ? [`  call void @scr_dyn_proxy_install()`] : []),
    ...(usesUrlPattern ? [`  call void @scr_urlpattern_install()`] : []),
    ...(usesDgram ? [`  call void @scr_dgram_install()`] : []),
    ...(usesDnsResolve ? [`  call void @scr_dns_resolve_install()`] : []),
    ...(usesHttp2 ? [`  call void @scr_http2_dyn_install()`] : []),
    ...(usesStream ? [`  call void @scr_stream_install()`] : []),
    `  call void @scr_lib_init(i32 %argc, ptr %argv)`,
    // node:test takes Node's runtime options (the snapshot update flag and
    // the reporter options) out of argv first.
    ...(usesNodeTest ? [`  call void @scr_test_init(ptr ${testEntryPtr})`] : []),
    ...(asyncEntry
      ? [`  %top = call ptr @${mangleAsyncSpawn(emitter.mod.entry)}()`]
      : // The entry runs once: `noinline` keeps LLVM from inlining the
        // program into this function and re-optimizing it here. The entry's
        // own calls into the file initializers carry it too (emitter.ts
        // entryChainCall), so the top-level code is optimized where it is
        // written rather than again at every level of the chain.
        [`  call void @${mangleFunction(emitter.mod.entry)}() noinline`]),
    // Uncaught exception from top-level code: Node exits 1.
    ...(entryMayThrow && !asyncEntry
      ? [
          `  %exc = call zeroext i1 @scr_exc_pending()`,
          `  br i1 %exc, label %uncaught, label %ok`,
          `uncaught:`,
          `  %handled = call zeroext i1 @scr_exc_handle_uncaught(i1 false)`,
          `  br i1 %handled, label %ok, label %fatal`,
          `fatal:`,
          `  call void @scr_exc_print_uncaught()`,
          ...exitListenerLines("xu"),
          uncaughtReleases,
          `  %failure_code_0 = call i32 @scr_exit_code_hint_get()`,
          `  ret i32 %failure_code_0`,
          `ok:`,
        ]
      : []),
    // The event loop runs to exhaustion (microtasks before timers). A
    // throw escaping a timer callback and unhandled promise rejections
    // both exit 1, like Node — the C main's loop block exactly.
    ...(runsLoop
      ? [
          ...(emitter.mod.commonJsEntry === true ? [`  call void @scr_loop_commonjs_entry()`] : []),
          // performance.eventLoopUtilization measures from here on.
          ...(emitter.readsLoopMetrics() ? [`  call void @scr_perf_loop_mark()`] : []),
          `  %loop_rejection = call zeroext i1 @scr_loop_run(ptr ${asyncEntry ? "%top" : "null"})`,
          `  %lexc = call zeroext i1 @scr_exc_pending()`,
          `  br i1 %lexc, label %luncaught, label %lok`,
          `luncaught:`,
          `  call void @scr_exc_print_uncaught()`,
          ...(asyncEntry ? [`  call void @scr_promise_release(ptr %top)`] : []),
          ...exitListenerLines("xl"),
          loopReleasesU,
          `  %failure_code_1 = call i32 @scr_exit_code_hint_get()`,
          `  ret i32 %failure_code_1`,
          `lok:`,
          `  br i1 %loop_rejection, label %lreported, label %lclean`,
          `lreported:`,
          `  call void @scr_discard_unhandled_rejections()`,
          ...(asyncEntry ? [`  call void @scr_promise_release(ptr %top)`] : []),
          ...exitListenerLines("xq"),
          loopReportedReleases,
          `  %failure_code_2 = call i32 @scr_exit_code_hint_get()`,
          `  ret i32 %failure_code_2`,
          `lclean:`,
          ...(asyncEntry
            ? [
                `  %tla_status = call i32 @scr_promise_finish_top_level(ptr %top)`,
                `  %tla_rejected = icmp eq i32 %tla_status, 1`,
                `  br i1 %tla_rejected, label %tla_fail, label %tla_not_rejected`,
                `tla_fail:`,
                // The loop already delivered every earlier-checkpoint
                // rejection. Drop same-checkpoint competitors before
                // surfacing the fatal module verdict.
                `  call void @scr_discard_unhandled_rejections()`,
                `  call void @scr_promise_rethrow_top_level(ptr %top)`,
                `  call void @scr_promise_release(ptr %top)`,
                `  call void @scr_exc_print_uncaught()`,
                ...exitListenerLines("xt"),
                topRejectReleases,
                `  %failure_code_3 = call i32 @scr_exit_code_hint_get()`,
                `  ret i32 %failure_code_3`,
                `tla_not_rejected:`,
                `  call void @scr_promise_release(ptr %top)`,
              ]
            : []),
          `  %rej = call zeroext i1 @scr_report_unhandled_rejections()`,
          `  br i1 %rej, label %lrej, label %lrok`,
          `lrej:`,
          ...exitListenerLines("xr"),
          loopReleasesR,
          `  %failure_code_4 = call i32 @scr_exit_code_hint_get()`,
          `  ret i32 %failure_code_4`,
          `lrok:`,
          ...(asyncEntry
            ? [
                `  %tla_pending = icmp eq i32 %tla_status, 13`,
                `  br i1 %tla_pending, label %tla_stuck, label %tla_ok`,
                `tla_stuck:`,
                // A release pair per refcounted global; pass the array as one
                // item (pushAll flattens it) rather than spreading it into
                // this call, which overflows on a large module.
                topPendingExitLines(),
                `tla_ok:`,
              ]
            : []),
        ]
      : []),
    // A synchronous program never runs the loop, but Node's loop starts and
    // stops before a normal exit's listeners do, so the milestones read there
    // are set. An exit from inside the body (process.exit, an uncaught throw)
    // returns through another epilogue and leaves them at -1, as Node does.
    ...(emitter.readsLoopMetrics() && !runsLoop
      ? [`  call void @scr_perf_loop_mark()`, `  call void @scr_perf_loop_end()`]
      : []),
    ...exitListenerLines("xn"),
    globalReleases,
    ...(usesNodeTest
      ? [`  %test_exit = call i32 @scr_test_exit_code()`, `  ret i32 %test_exit`]
      : [`  %native_exit = call i32 @scr_exit_code_hint_get()`, `  ret i32 %native_exit`]),
    `}`,
    ``,
  );
  // Inline RC helpers are emitted here rather than with the other helpers;
  // the start-up section claims them with the rest of the text appended after
  // the listed definitions (below).
  for (const line of emitter.inlineRcTail(flushedDecls)) out.push(line);
  // The sanitized lane's -fsanitize=address link instruments the functions
  // marked sanitize_address (the runtime TUs get theirs from clang).
  for (const line of functionAttributes(emitter, hasNoInlineRecordClone)) out.push(line);
  out.push(``);
  if (emitter.mod.workers) {
    out.push(
      `declare void @scr_context_cleanup()`,
      `declare i32 @scr_worker_argc()`,
      `declare ptr @scr_worker_argv()`,
      `define i32 @sc_worker_entry(i32 %root) ${FN_ATTRS} {`,
      `entry:`,
      `  %argc = call i32 @scr_worker_argc()`,
      `  %argv = call ptr @scr_worker_argv()`,
      `  %result = call i32 @sc_context_entry(i32 %argc, ptr %argv)`,
      `  ret i32 %result`,
      `}`,
      `define i32 @main(i32 %argc, ptr %argv) ${FN_ATTRS} {`,
      `entry:`,
      // Worker threads enter at sc_worker_entry and read the level main set.
      ...(emitter.cpuDispatch ? [CPU_LEVEL_INIT_CALL] : []),
      // One process-wide key; its destructor frees a thread's cache tables
      // when that thread exits. Created here, before any worker thread can
      // exist.
      ...(emitter.jsIcTableMode && emitter.icFileSiteCounts.size > 0 && !emitter.targetWindows
        ? [`  %ic.key = call i32 @pthread_key_create(ptr @sc_ic_key, ptr @sc_ic_free_blocks)`]
        : []),
      `  %result = call i32 @sc_context_entry(i32 %argc, ptr %argv)`,
      `  call void @scr_context_cleanup()`,
      `  ret i32 %result`,
      `}`,
    );
  }
  for (const line of emitter.fieldAliasMetadata()) out.push(line);
  for (const line of loopUnrollMetadata(out)) out.push(line);
  if (emitter.debug !== null) out.push(emitter.debug.render());
  // The definitions written after the listed ones (the inline RC helpers, the
  // entry wrapper, worker and runtime glue) meet the start-up section here:
  // the ones the layout's start-up tier names go in it, and the marker's
  // second line hands their symbols to the linker.
  const layout = emitter.targetOptions.functionLayout;
  const lateStartup: string[] = [];
  if (
    emitter.targetOptions.startupSection === true &&
    hasStartupTier(layout) &&
    layout !== undefined
  )
    for (let i = entryStart; i < out.length; i++) {
      const part = out[i]!;
      const text = textOfPart(part);
      if (!text.includes("define ")) continue;
      const sectioned = startupSectioned(text, layout);
      if (sectioned === text) continue;
      out[i] = typeof part === "string" ? sectioned : bytesOfText(sectioned);
      for (const symbol of sectionedSymbols(sectioned)) lateStartup.push(symbol);
    }
  if (lateStartup.length > 0) out.push("", `${STARTUP_ORDER_MARKER} ${lateStartup.join(" ")}`);
  return out;
}

/** The `.loop` lookup helpers only read memory and always return, as
 * declared: LLVM then merges two lookups of one key (a has() followed by
 * get()) before it inlines them. */
const INLINED_LOOKUP_ATTRS = "alwaysinline memory(read) nounwind willreturn";

/** The number-key entry lookups (sc_map_entry_f64 and sc_map_entry_f64_int)
 * and their hashed probes. With `loop` they are the `.loop` flavor, which
 * lookups inside a loop call (emitNumberMapEntry): each of its functions is
 * inlined, so a lookup that finds its key in a bucket table makes no call,
 * and the loop keeps no argument moves or spills around one. */
function numberMapEntryHelpers(sz: string, loop: boolean): string[] {
  const flavor = loop ? ".loop" : "";
  const attrs = loop ? `${INLINED_LOOKUP_ATTRS} ${FN_ATTRS}` : FN_ATTRS;
  let mapTmp = 0;
  const mapIndex = exactIndexLines("%k", "%nd", sz, () => `%ix${mapTmp++}`);
  return [
    `define internal ptr @sc_map_entry_f64${flavor}(ptr %m, double %k) ${attrs} {`,
    `entry:`,
    `  %ndp = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 12`,
    ...(sz === "i64"
      ? [`  %nd32 = load i32, ptr %ndp`, `  %nd = zext i32 %nd32 to i64`]
      : [`  %nd = load i32, ptr %ndp`]),
    // A non-integral key inside the table is as absent as one outside it.
    ...mapIndex.lines.map((line) => `  ${line}`),
    `  br i1 ${mapIndex.ok}, label %slot, label %slow`,
    `slot:`,
    sz === "i64"
      ? `  %i = add i64 ${mapIndex.wide}, 0`
      : `  %i = trunc i64 ${mapIndex.wide} to ${sz}`,
    `  %dp = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 11`,
    `  %dense = load ptr, ptr %dp`,
    `  %sp = getelementptr inbounds i32, ptr %dense, ${sz} %i`,
    `  %s = load i32, ptr %sp`,
    `  %empty = icmp eq i32 %s, 0`,
    `  br i1 %empty, label %miss, label %hit`,
    `hit:`,
    `  %e32 = sub i32 %s, 1`,
    sz === "i32" ? `  %e = add i32 %e32, 0` : `  %e = zext i32 %e32 to ${sz}`,
    `  %ep = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 8`,
    `  %entries = load ptr, ptr %ep`,
    `  %found = getelementptr inbounds %ScrMapNumEntry, ptr %entries, ${sz} %e`,
    `  ret ptr %found`,
    `miss:`,
    `  ret ptr null`,
    `slow:`,
    `  %hashed = call ptr @sc_map_entry_f64_hashed${flavor}(ptr %m, double %k)`,
    `  ret ptr %hashed`,
    `}`,
    ``,
    // The same lookup for a key the emitter knows is an integer (`%ki`,
    // the double `%k`'s exact value): the direct index tests the integer
    // itself, so the double is converted only by the hashed probe. A
    // negative key is not below the index's size as an unsigned value.
    `define internal ptr @sc_map_entry_f64_int${flavor}(ptr %m, i64 %ki, double %k) ${attrs} {`,
    `entry:`,
    `  %ndp = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 12`,
    `  %nd32 = load i32, ptr %ndp`,
    `  %nd = zext i32 %nd32 to i64`,
    `  %inside = icmp ult i64 %ki, %nd`,
    `  br i1 %inside, label %slot, label %slow`,
    `slot:`,
    sz === "i64" ? `  %i = add i64 %ki, 0` : `  %i = trunc i64 %ki to ${sz}`,
    `  %dp = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 11`,
    `  %dense = load ptr, ptr %dp`,
    `  %sp = getelementptr inbounds i32, ptr %dense, ${sz} %i`,
    `  %s = load i32, ptr %sp`,
    `  %empty = icmp eq i32 %s, 0`,
    `  br i1 %empty, label %miss, label %hit`,
    `hit:`,
    `  %e32 = sub i32 %s, 1`,
    sz === "i32" ? `  %e = add i32 %e32, 0` : `  %e = zext i32 %e32 to ${sz}`,
    `  %ep = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 8`,
    `  %entries = load ptr, ptr %ep`,
    `  %found = getelementptr inbounds %ScrMapNumEntry, ptr %entries, ${sz} %e`,
    `  ret ptr %found`,
    `miss:`,
    `  ret ptr null`,
    `slow:`,
    `  %hashed = call ptr @sc_map_entry_f64_hashed_int${flavor}(ptr %m, i64 %ki, double %k)`,
    `  ret ptr %hashed`,
    `}`,
    ``,
    // Hashing (scr_map_find_f64): the SameValueZero key word and its
    // scr_key_word_hash mix. sc_map_entry_f64_int's probe takes the key's
    // double with its integer view: its bits are the key word, never NaN,
    // and +0 for the integer 0. The caller converts the integer: cvtsi2sd
    // writes only the low half of its register, so in a function entry,
    // where LLVM cannot clear the register first, it waits for the
    // register's last value, in a loop of lookups often a value the
    // previous iteration loaded.
    ...hashedNumberProbe(
      `sc_map_entry_f64_hashed${flavor}`,
      loop,
      "double %k",
      sz,
      [
        `  %kbits = bitcast double %k to i64`,
        `  %kmag = and i64 %kbits, 9223372036854775807`,
        `  %isnan = icmp ugt i64 %kmag, 9218868437227405312`,
        `  %iszero = icmp eq i64 %kmag, 0`,
        `  %ksn = select i1 %isnan, i64 9221120237041090560, i64 %kbits`,
        `  %kb = select i1 %iszero, i64 0, i64 %ksn`,
      ],
      "%k",
    ),
    ...hashedNumberProbe(
      `sc_map_entry_f64_hashed_int${flavor}`,
      loop,
      "i64 %ki, double %k",
      sz,
      [
        `  %kzero = icmp eq i64 %ki, 0`,
        `  %kbits = bitcast double %k to i64`,
        `  %kb = select i1 %kzero, i64 0, i64 %kbits`,
      ],
      "%k",
    ),
  ];
}

/** The hashed probe of a number-key map (scr_map_find_f64), out of line,
 * or inlined with `loop`: `keyLines` define the normalized key word %kb
 * from the parameter, and `runtimeKey` is the double passed to the runtime
 * lookup. A map with at most SCR_MAP_LINEAR_LIMIT entries keeps no bucket
 * table, and neither does a map with the direct index, whose lookups reach
 * the probe only for a key outside the index, which is absent. In a small
 * map the absent-key filter is tested before its entries are scanned.
 * A bucket table is probed without the filter: the filter keeps two of its
 * 64 bits per key, so past a few dozen keys it rejects few absent keys, and
 * the probe's first bucket read answers those. Compact tables tag each
 * 24-bit entry index (+1) with the hash's top byte; wider tables take the
 * runtime lookup. */
function hashedNumberProbe(
  name: string,
  loop: boolean,
  param: string,
  sz: string,
  keyLines: string[],
  runtimeKey: string,
): string[] {
  return [
    `define internal ptr @${name}(ptr %m, ${param}) ${loop ? INLINED_LOOKUP_ATTRS : "noinline"} ${FN_ATTRS} {`,
    `entry:`,
    ...keyLines,
    `  %x1s = lshr i64 %kb, 32`,
    `  %x1 = xor i64 %kb, %x1s`,
    `  %x2 = mul i64 %x1, -7046029254386353131`,
    `  %x3s = lshr i64 %x2, 29`,
    `  %x3 = xor i64 %x2, %x3s`,
    `  %hz = icmp eq i64 %x3, 0`,
    `  %h = select i1 %hz, i64 1, i64 %x3`,
    `  %nbp = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 7`,
    ...(sz === "i64"
      ? [`  %nb32 = load i32, ptr %nbp`, `  %nb = zext i32 %nb32 to i64`]
      : [`  %nb = load i32, ptr %nbp`]),
    `  %eps = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 8`,
    `  %ents = load ptr, ptr %eps`,
    `  %linear = icmp eq ${sz} %nb, 0`,
    `  br i1 %linear, label %unbucketed, label %buckets`,
    // A map without a bucket table either indexes its keys directly, and
    // then holds none outside the index, or scans its entries.
    `unbucketed:`,
    `  %ndp = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 12`,
    `  %nd = load i32, ptr %ndp`,
    `  %indexed = icmp ne i32 %nd, 0`,
    `  br i1 %indexed, label %miss, label %filter`,
    `filter:`,
    `  %f1s = lshr i64 %h, 44`,
    `  %f1a = and i64 %f1s, 63`,
    `  %f1 = shl i64 1, %f1a`,
    `  %f2s = lshr i64 %h, 50`,
    `  %f2a = and i64 %f2s, 63`,
    `  %f2 = shl i64 1, %f2a`,
    `  %fb = or i64 %f1, %f2`,
    `  %fp = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 10`,
    `  %filter.bits = load i64, ptr %fp`,
    `  %fm = and i64 %filter.bits, %fb`,
    `  %fin = icmp eq i64 %fm, %fb`,
    `  br i1 %fin, label %scan, label %miss`,
    // A number-key entry has no cached hash; a dead entry's key matches no key.
    `scan:`,
    `  %nep = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 5`,
    ...(sz === "i64"
      ? [`  %ne32 = load i32, ptr %nep`, `  %ne = zext i32 %ne32 to i64`]
      : [`  %ne = load i32, ptr %nep`]),
    `  br label %scan.loop`,
    `scan.loop:`,
    `  %si = phi ${sz} [ 0, %scan ], [ %si.next, %scan.next ]`,
    `  %sdone = icmp eq ${sz} %si, %ne`,
    `  br i1 %sdone, label %miss, label %scan.entry`,
    `scan.entry:`,
    `  %se = getelementptr inbounds %ScrMapNumEntry, ptr %ents, ${sz} %si`,
    `  %sk = load i64, ptr %se`,
    `  %skq = icmp eq i64 %sk, %kb`,
    `  br i1 %skq, label %scan.found, label %scan.next`,
    `scan.found:`,
    `  ret ptr %se`,
    `scan.next:`,
    `  %si.next = add ${sz} %si, 1`,
    `  br label %scan.loop`,
    `buckets:`,
    `  %wide = icmp ugt ${sz} %nb, 16777216`,
    `  br i1 %wide, label %runtime, label %probe`,
    `probe:`,
    `  %bp = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 9`,
    `  %bk = load ptr, ptr %bp`,
    `  %mask = sub ${sz} %nb, 1`,
    `  %ht = lshr i64 %h, 32`,
    `  %ht32 = trunc i64 %ht to i32`,
    `  %tag = and i32 %ht32, -16777216`,
    sz === "i64" ? `  %hi = add i64 %h, 0` : `  %hi = trunc i64 %h to ${sz}`,
    `  %i0 = and ${sz} %hi, %mask`,
    `  br label %probe.loop`,
    `probe.loop:`,
    `  %pi = phi ${sz} [ %i0, %probe ], [ %pi.next, %probe.next ]`,
    `  %bep = getelementptr inbounds i32, ptr %bk, ${sz} %pi`,
    `  %b = load i32, ptr %bep`,
    `  %bempty = icmp eq i32 %b, 0`,
    `  br i1 %bempty, label %miss, label %probe.tag`,
    `probe.tag:`,
    `  %bt = and i32 %b, -16777216`,
    `  %btq = icmp eq i32 %bt, %tag`,
    `  br i1 %btq, label %probe.entry, label %probe.next`,
    `probe.entry:`,
    `  %bix = and i32 %b, 16777215`,
    `  %bix1 = sub i32 %bix, 1`,
    sz === "i32" ? `  %bi = add i32 %bix1, 0` : `  %bi = zext i32 %bix1 to ${sz}`,
    `  %pe = getelementptr inbounds %ScrMapNumEntry, ptr %ents, ${sz} %bi`,
    `  %pk = load i64, ptr %pe`,
    `  %pkq = icmp eq i64 %pk, %kb`,
    `  br i1 %pkq, label %probe.found, label %probe.next`,
    `probe.found:`,
    `  ret ptr %pe`,
    `probe.next:`,
    `  %pi.inc = add ${sz} %pi, 1`,
    `  %pi.next = and ${sz} %pi.inc, %mask`,
    `  br label %probe.loop`,
    `miss:`,
    `  ret ptr null`,
    `runtime:`,
    `  %r = call ptr @scr_map_entry_f64(ptr %m, double ${runtimeKey}) memory(read) nounwind willreturn`,
    `  ret ptr %r`,
    `}`,
    ``,
  ];
}

/** The shared abort helpers (emitted only when referenced): the OOM
 * abort of untraced shape allocation and the invalid-union-tag abort —
 * both print the runtime ABI’s exact message on fd 2 and abort. */
/** The island module tree's install call before %main, and the constant
 * that carries its files when the executable ships them itself
 * (scr_node_island.c: scr_node_island_install_modules). */
function nodeIslandModulesInstall(
  emitter: LlEmitter,
  modules: IrNodeIslandModules,
): { call: string; globals: string[] } {
  emitter.declare(
    `declare void @scr_node_island_install_modules(ptr, ${emitter.sizeType}, ptr, ${emitter.sizeType}, ptr)`,
  );
  const manifest = nodeIslandManifest(modules);
  const manifestPtr = emitter.cstr(manifest);
  const location = emitter.cstr(modules.location ?? "");
  const data = modules.location === undefined ? emitter.nodeIslandModuleData : null;
  const globals =
    data === null || data.length === 0
      ? []
      : [
          `@sc_node_island_modules = private unnamed_addr constant [${data.length} x i8] c"${llvmBytes(data, false)}", align 16`,
        ];
  const st = emitter.sizeType;
  return {
    call: `  call void @scr_node_island_install_modules(ptr ${manifestPtr}, ${st} ${Buffer.byteLength(manifest, "utf8")}, ptr ${globals.length > 0 ? "@sc_node_island_modules" : "null"}, ${st} ${globals.length > 0 ? data!.length : 0}, ptr ${location})`,
    globals,
  };
}

export function helperDefs(emitter: LlEmitter): string[] {
  const defs: string[] = [];
  const msgHelper = (fnName: string, msgSym: string, msg: string): void => {
    // The message routes through the runtime's trap funnel: executable
    // builds expand to the historical bytes-on-stderr + abort; library
    // builds route to the registered panic sink (scr_runtime.h).
    const bytes = Buffer.byteLength(msg, "utf8");
    emitter.declare(`declare void @scr_trap(ptr)`);
    defs.push(
      `@${msgSym} = internal constant [${bytes + 1} x i8] c"${llStrBytes(msg)}"`,
      `define internal void @${fnName}() ${FN_ATTRS} {`,
      `entry:`,
      `  call void @scr_trap(ptr @${msgSym})`,
      `  unreachable`,
      `}`,
      ``,
    );
  };
  for (const kind of emitter.traceStubs) {
    // A message type is a collector node whose trace only hands the
    // referent to the visit callback; the collector walks it through the
    // descriptor the runtime registered for the type. Local linkage, so no
    // runtime export is involved.
    const name = kind === "httpReq" ? "__sc_trace_http_req" : "__sc_trace_http_res";
    defs.push(
      `define internal void @${name}(ptr %o, ptr %visit, ptr %ctx) ${FN_ATTRS} {`,
      `entry:`,
      `  call void %visit(ptr %o, ptr %ctx)`,
      `  ret void`,
      `}`,
      ``,
    );
  }
  if (emitter.needsOom) msgHelper("sc_oom", "sc_oom_msg", "scriptc: out of memory\n");
  if (emitter.needsBadTag) {
    msgHelper("sc_bad_tag", "sc_bad_tag_msg", "scriptc: internal error: invalid union tag\n");
  }
  if (emitter.needsBadKey) {
    // The keyed-read miss on a result type that cannot say `undefined`:
    // trap like an array OOB read instead of corrupting a typed slot
    // (SEMANTICS.md; the C helper's message additionally interpolates
    // the runtime key — a trap-path debugging nicety, never reachable
    // by a program whose behavior matches Node).
    msgHelper(
      "sc_bad_key",
      "sc_bad_key_msg",
      "scriptc: TypeError: record has no key (typed slot — no undefined is representable)\n",
    );
  }
  if (emitter.needsRetainBox) {
    // scr_box_retain is a static inline (increment-unless-immortal);
    // emitted once with internal linkage, like the record retains.
    defs.push(
      `define internal ptr @sc_retain_box(ptr %b) ${FN_ATTRS} {`,
      `entry:`,
      `  %rc = load ${emitter.sizeType}, ptr %b`,
      `  %imm = icmp eq ${emitter.sizeType} %rc, -1`,
      `  br i1 %imm, label %done, label %inc`,
      `inc:`,
      `  %n = add ${emitter.sizeType} %rc, 1`,
      `  store ${emitter.sizeType} %n, ptr %b`,
      `  br label %done`,
      `done:`,
      `  ret ptr %b`,
      `}`,
      ``,
    );
  }
  // Number-key Map/Set lookups probe the runtime's direct index inline:
  // while ndense is nonzero every live key is an integer below it, so an
  // in-range integral key reads its slot (entry index + 1, 0 = absent).
  // Any other key goes to sc_map_entry_f64_hashed, which probes a compact
  // bucket table as scr_map_find_f64 does, calls the runtime lookup for a
  // wide table, and in a map without a bucket table answers absent when the
  // map has the index (a map with buckets keeps no index, scr_map.h) and
  // scans the entries otherwise. A lookup in a hashed map so tests the
  // index once. The probe stays out of line so that the direct-index path
  // stays small at every call site, except in the `.loop` flavor
  // (numberMapEntryHelpers). Both only read memory, so LLVM merges lookups
  // of one key when nothing is stored in between (a has() followed by
  // get(), for example).
  if (emitter.decls.has(NUMBER_MAP_ENTRY_DECL))
    defs.push(
      ...numberMapEntryHelpers(emitter.sizeType, false),
      ...numberMapEntryHelpers(emitter.sizeType, true),
    );
  // Map/Set iteration steps read the entries array inline: an index is
  // live when it is below the entry count and its entry's cached hash is
  // nonzero (a tombstone's is zero), as scr_map_iter_live decides, or for
  // a number-key map when its key is not SCR_MAP_NUM_DEAD. The entry count
  // is read again at every step, so entries appended during the iteration
  // are visited.
  if (emitter.decls.has(MAP_ITER_DECL) || emitter.decls.has(MAP_ITER_NUM_DECL)) {
    const sz = emitter.sizeType;
    if (emitter.decls.has(MAP_ITER_DECL))
      defs.push(
        `define internal ptr @sc_map_iter_entry(ptr %m, double %i) ${FN_ATTRS} {`,
        `entry:`,
        `  %np = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 5`,
        `  %n = load i32, ptr %np`,
        `  %nf = uitofp i32 %n to double`,
        `  %lo = fcmp oge double %i, 0.0`,
        `  %hi = fcmp olt double %i, %nf`,
        `  %in = and i1 %lo, %hi`,
        `  br i1 %in, label %load, label %none`,
        `load:`,
        `  %ix = fptoui double %i to ${sz}`,
        `  %ep = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 8`,
        `  %entries = load ptr, ptr %ep`,
        `  %e = getelementptr inbounds %ScrMapEntry, ptr %entries, ${sz} %ix`,
        `  %hp = getelementptr inbounds %ScrMapEntry, ptr %e, i32 0, i32 2`,
        `  %h = load i64, ptr %hp`,
        `  %live = icmp ne i64 %h, 0`,
        `  br i1 %live, label %yes, label %none`,
        `yes:`,
        `  ret ptr %e`,
        `none:`,
        `  ret ptr null`,
        `}`,
        ``,
      );
    if (emitter.decls.has(MAP_ITER_NUM_DECL))
      defs.push(
        `define internal ptr @sc_map_iter_entry_num(ptr %m, double %i) ${FN_ATTRS} {`,
        `entry:`,
        `  %np = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 5`,
        `  %n = load i32, ptr %np`,
        `  %nf = uitofp i32 %n to double`,
        `  %lo = fcmp oge double %i, 0.0`,
        `  %hi = fcmp olt double %i, %nf`,
        `  %in = and i1 %lo, %hi`,
        `  br i1 %in, label %load, label %none`,
        `load:`,
        `  %ix = fptoui double %i to ${sz}`,
        `  %ep = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 8`,
        `  %entries = load ptr, ptr %ep`,
        `  %e = getelementptr inbounds %ScrMapNumEntry, ptr %entries, ${sz} %ix`,
        `  %key = load i64, ptr %e`,
        `  %live = icmp ne i64 %key, ${SCR_MAP_NUM_DEAD}`,
        `  br i1 %live, label %yes, label %none`,
        `yes:`,
        `  ret ptr %e`,
        `none:`,
        `  ret ptr null`,
        `}`,
        ``,
      );
    defs.push(
      `define internal double @sc_map_iter_count(ptr %m) ${FN_ATTRS} {`,
      `entry:`,
      `  %np = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 5`,
      `  %n = load i32, ptr %np`,
      `  %nf = uitofp i32 %n to double`,
      `  ret double %nf`,
      `}`,
      ``,
    );
  }
  // Map.size and Set.size read the live entry count (scr_map_size).
  if (emitter.decls.has(MAP_SIZE_DECL))
    defs.push(
      `define internal double @sc_map_size(ptr %m) ${FN_ATTRS} {`,
      `entry:`,
      `  %np = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 6`,
      `  %n = load i32, ptr %np`,
      `  %nf = uitofp i32 %n to double`,
      `  ret double %nf`,
      `}`,
      ``,
    );
  // String-key Map/Set lookups test the map's absent-key filter inline
  // (scr_map.c scr_map_filter_bits): a key whose two filter bits are not
  // both set is absent, so most misses on small and medium maps return
  // without a call. On 64-bit targets the key's cached hash h is the high
  // half of its capacity word, the runtime's widened hash is (h << 32) | h,
  // and the filter reads its bits 44..55, which are the capacity word's
  // own. A possible hit then passes h to the runtime's hash-carrying probe,
  // which skips the second hash load and the second filter test. A key
  // without a cached hash takes the complete lookup.
  // A compact-value map's lookup (sc_map_entry_str_c) tests the same filter
  // and calls scr_map_entry_str_c_h; its iteration step (sc_map_iter_entry_c)
  // reads 16-byte entries and their 32-bit hash.
  const stringMapEntry = (helper: string, runtime: string, runtimeH: string): string[] => [
    `define internal ptr @${helper}(ptr %m, ptr %k) ${FN_ATTRS} {`,
    `entry:`,
    ...(emitter.sizeType === "i64"
      ? [
          `  %fp = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 10`,
          `  %filter = load i64, ptr %fp`,
          `  %capp = getelementptr inbounds %ScrStr, ptr %k, i32 0, i32 2`,
          `  %cap = load i64, ptr %capp`,
          `  %cached = icmp uge i64 %cap, 4294967296`,
          `  br i1 %cached, label %test, label %slow`,
          `test:`,
          `  %s1 = lshr i64 %cap, 44`,
          `  %i1 = and i64 %s1, 63`,
          `  %b1 = shl i64 1, %i1`,
          `  %s2 = lshr i64 %cap, 50`,
          `  %i2 = and i64 %s2, 63`,
          `  %b2 = shl i64 1, %i2`,
          `  %bits = or i64 %b1, %b2`,
          `  %have = and i64 %filter, %bits`,
          `  %maybe = icmp eq i64 %have, %bits`,
          `  br i1 %maybe, label %lookup, label %absent`,
          `lookup:`,
          `  %h64 = lshr i64 %cap, 32`,
          `  %h = trunc i64 %h64 to i32`,
          `  %hit = call ptr @${runtimeH}(ptr %m, ptr %k, i32 %h)`,
          `  ret ptr %hit`,
          `absent:`,
          `  ret ptr null`,
        ]
      : [`  br label %slow`]),
    `slow:`,
    `  %r = call ptr @${runtime}(ptr %m, ptr %k)`,
    `  ret ptr %r`,
    `}`,
    ``,
  ];
  // The hash-carrying runtime probes are referenced by the helpers below, and
  // the helpers are emitted for keyed reads and for iteration steps alike, so
  // their declarations belong here rather than with the keyed-read decl.
  if (emitter.decls.has(STRING_MAP_ENTRY_DECL))
    defs.push(
      `declare ptr @scr_map_entry_str_h(ptr, ptr, i32)`,
      ``,
      ...stringMapEntry("sc_map_entry_str", "scr_map_entry_str", "scr_map_entry_str_h"),
    );
  if (emitter.decls.has(STRING_MAP_ENTRY_C_DECL)) {
    const sz = emitter.sizeType;
    defs.push(
      `declare ptr @scr_map_entry_str_c_h(ptr, ptr, i32)`,
      ``,
      ...stringMapEntry("sc_map_entry_str_c", "scr_map_entry_str_c", "scr_map_entry_str_c_h"),
      `define internal ptr @sc_map_iter_entry_c(ptr %m, double %i) ${FN_ATTRS} {`,
      `entry:`,
      `  %np = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 5`,
      `  %n = load i32, ptr %np`,
      `  %nf = uitofp i32 %n to double`,
      `  %lo = fcmp oge double %i, 0.0`,
      `  %hi = fcmp olt double %i, %nf`,
      `  %in = and i1 %lo, %hi`,
      `  br i1 %in, label %load, label %none`,
      `load:`,
      `  %ix = fptoui double %i to ${sz}`,
      `  %ep = getelementptr inbounds %ScrMapIx, ptr %m, i32 0, i32 8`,
      `  %entries = load ptr, ptr %ep`,
      `  %e = getelementptr inbounds %ScrMapCEntry, ptr %entries, ${sz} %ix`,
      `  %hp = getelementptr inbounds %ScrMapCEntry, ptr %e, i32 0, i32 1`,
      `  %h = load i32, ptr %hp`,
      `  %live = icmp ne i32 %h, 0`,
      `  br i1 %live, label %yes, label %none`,
      `yes:`,
      `  ret ptr %e`,
      `none:`,
      `  ret ptr null`,
      `}`,
      ``,
    );
  }
  // String comparisons enter through small internal wrappers that LLVM
  // inlines at each site: interned literals and shared values compare by
  // identity, and equality rejects different byte lengths, before any
  // runtime call (scr_str_eq/scr_str_cmp keep the complete semantics).
  if (emitter.decls.has(`declare zeroext i1 @scr_str_eq(ptr, ptr)`)) {
    defs.push(
      `define internal zeroext i1 @sc_str_eq(ptr %a, ptr %b) ${FN_ATTRS} {`,
      `entry:`,
      `  %same = icmp eq ptr %a, %b`,
      `  br i1 %same, label %yes, label %lengths`,
      `lengths:`,
      `  %alen.p = getelementptr inbounds %ScrStr, ptr %a, i32 0, i32 1`,
      `  %blen.p = getelementptr inbounds %ScrStr, ptr %b, i32 0, i32 1`,
      `  %alen = load ${emitter.sizeType}, ptr %alen.p`,
      `  %blen = load ${emitter.sizeType}, ptr %blen.p`,
      `  %samelen = icmp eq ${emitter.sizeType} %alen, %blen`,
      `  br i1 %samelen, label %bytes, label %no`,
      `bytes:`,
      `  %eq = call zeroext i1 @scr_str_eq(ptr %a, ptr %b)`,
      `  ret i1 %eq`,
      `yes:`,
      `  ret i1 true`,
      `no:`,
      `  ret i1 false`,
      `}`,
      ``,
    );
  }
  for (const [text, name] of emitter.literalEqualities) {
    defs.push(
      ...literalEqualityDefinition(
        name,
        wtf8Bytes(text),
        emitter.internLiteral(text),
        emitter.sizeType,
        FN_ATTRS,
      ),
      ``,
    );
  }
  // String length and charCodeAt read proven-ASCII strings inline: bit 31
  // of the capacity word (SCR_STR_ASCII_BIT, the low half's sign bit on
  // little-endian targets) makes UTF-16 units bytes. Unproven strings and
  // anything but an in-range index take the runtime's UTF-16 mapping.
  // A scan's receiver reads inline too (ScrStrScan): from ordinary global
  // storage, or, in worker executables, from the thread's static TLS block,
  // one thread-pointer-relative load (see executableTls).
  const scanInline = stringScanInline(emitter);
  let scanDeclared = false;
  for (const helper of STRING_READ_HELPERS) {
    if (!emitter.decls.has(helper.decl)) continue;
    if (scanInline && !scanDeclared) {
      defs.push(stringScanDecl(emitter.sizeType, emitter.executableTls), ``);
      scanDeclared = true;
    }
    defs.push(...helper.define(emitter.sizeType, FN_ATTRS, scanInline), ``);
  }
  // Ordering decides inline from the first differing bytes. The bytes
  // before them are equal, so both strings are at the same position of a
  // character: either both bytes continue characters with the same lead
  // byte, or both start a character. Byte order is the UTF-16 order for
  // two continuation bytes, and for two lead bytes when one starts a
  // character below U+D000, whose UTF-16 unit is below every unit of a
  // character with a lead byte of at least 0xED. Between lead bytes of at
  // least 0xED, a supplementary character (0xF0..0xF4, a high surrogate
  // unit) orders below U+E000..U+FFFF (0xEE, 0xEF), and a lead byte of
  // 0xED (U+D000..U+D7FF or a lone surrogate) takes the runtime.
  // Differing words without a byte of at least 0xED decide in byte
  // order; other differing words decide by their first differing byte,
  // and strings shorter than a word by their first byte. Otherwise a
  // proven-ASCII string on either side orders by bytes (scr_str_cmp), and
  // other pairs call scr_str_cmp_u16_bytes. Both only read the two strings,
  // so LLVM can merge repeated comparisons of one pair. Callers
  // only test the sign of the result.
  if (emitter.decls.has(`declare i32 @scr_str_cmp_u16(ptr, ptr)`)) {
    const fn = "scr_str_cmp_u16";
    emitter.declare("declare i64 @llvm.bswap.i64(i64)");
    emitter.declare("declare i64 @llvm.cttz.i64(i64, i1 immarg)");
    emitter.declare("declare i8 @llvm.umin.i8(i8, i8)");
    emitter.declare("declare i32 @scr_str_cmp(ptr, ptr)");
    emitter.declare("declare i32 @scr_str_cmp_u16_bytes(ptr, ptr)");
    defs.push(
      `define internal i32 @${fn.replace(/^scr_/, "sc_")}(ptr %a, ptr %b) ${FN_ATTRS} {`,
      `entry:`,
      `  %same = icmp eq ptr %a, %b`,
      `  br i1 %same, label %equal, label %lengths`,
      `lengths:`,
      `  %alen.p = getelementptr inbounds %ScrStr, ptr %a, i32 0, i32 1`,
      `  %blen.p = getelementptr inbounds %ScrStr, ptr %b, i32 0, i32 1`,
      `  %alen = load ${emitter.sizeType}, ptr %alen.p`,
      `  %blen = load ${emitter.sizeType}, ptr %blen.p`,
      `  %aempty = icmp eq ${emitter.sizeType} %alen, 0`,
      `  %bempty = icmp eq ${emitter.sizeType} %blen, 0`,
      `  %empty = or i1 %aempty, %bempty`,
      `  br i1 %empty, label %order, label %words`,
      // Both at least 8 bytes: the first word of each.
      `words:`,
      `  %along = icmp uge ${emitter.sizeType} %alen, 8`,
      `  %blong = icmp uge ${emitter.sizeType} %blen, 8`,
      `  %long = and i1 %along, %blong`,
      `  br i1 %long, label %word, label %first`,
      `word:`,
      `  %awp = getelementptr inbounds %ScrStr, ptr %a, i32 1`,
      `  %bwp = getelementptr inbounds %ScrStr, ptr %b, i32 1`,
      `  %aw = load i64, ptr %awp, align 1`,
      `  %bw = load i64, ptr %bwp, align 1`,
      `  %wdiffer = icmp ne i64 %aw, %bw`,
      `  br i1 %wdiffer, label %differ, label %wsame`,
      // Equal first words and one length of at most 16 bytes: the word
      // ending at that length covers the rest, and any difference lies
      // past the equal first word.
      `wsame:`,
      `  %samelen = icmp eq ${emitter.sizeType} %alen, %blen`,
      `  %short = icmp ule ${emitter.sizeType} %alen, 16`,
      `  %tailable = and i1 %samelen, %short`,
      `  br i1 %tailable, label %tail, label %order`,
      `tail:`,
      `  %toff = sub ${emitter.sizeType} %alen, 8`,
      `  %atp = getelementptr inbounds i8, ptr %awp, ${emitter.sizeType} %toff`,
      `  %btp = getelementptr inbounds i8, ptr %bwp, ${emitter.sizeType} %toff`,
      `  %at = load i64, ptr %atp, align 1`,
      `  %bt = load i64, ptr %btp, align 1`,
      `  %tdiffer = icmp ne i64 %at, %bt`,
      `  br i1 %tdiffer, label %differ, label %equal`,
      `first:`,
      `  %adata = getelementptr inbounds %ScrStr, ptr %a, i32 1`,
      `  %bdata = getelementptr inbounds %ScrStr, ptr %b, i32 1`,
      `  %x = load i8, ptr %adata`,
      `  %y = load i8, ptr %bdata`,
      `  %fdiffer = icmp ne i8 %x, %y`,
      `  br i1 %fdiffer, label %bytes, label %order`,
      // Two differing words. When neither has a byte of at least 0xED
      // (a byte b is when its high bit and bit 7 of (b & 0x7f) + 0x13 are
      // set), byte-swapped little-endian words compare in byte order.
      // Otherwise the lowest set byte of their xor is the first differing
      // byte.
      `differ:`,
      `  %dx = phi i64 [ %aw, %word ], [ %at, %tail ]`,
      `  %dy = phi i64 [ %bw, %word ], [ %bt, %tail ]`,
      `  %xl = and i64 %dx, 9187201950435737471`,
      `  %yl = and i64 %dy, 9187201950435737471`,
      `  %xa = add i64 %xl, 1374463283923456787`,
      `  %ya = add i64 %yl, 1374463283923456787`,
      `  %xh = and i64 %dx, %xa`,
      `  %yh = and i64 %dy, %ya`,
      `  %hh = or i64 %xh, %yh`,
      `  %whigh = and i64 %hh, -9187201950435737472`,
      `  %dlow = icmp eq i64 %whigh, 0`,
      `  br i1 %dlow, label %wordorder, label %locate`,
      `wordorder:`,
      `  %xsw = call i64 @llvm.bswap.i64(i64 %dx)`,
      `  %ysw = call i64 @llvm.bswap.i64(i64 %dy)`,
      `  %wbelow = icmp ult i64 %xsw, %ysw`,
      `  %wsign = select i1 %wbelow, i32 -1, i32 1`,
      `  ret i32 %wsign`,
      `locate:`,
      `  %dxor = xor i64 %dx, %dy`,
      `  %dtz = call i64 @llvm.cttz.i64(i64 %dxor, i1 true)`,
      `  %dshift = and i64 %dtz, 56`,
      `  %dxs = lshr i64 %dx, %dshift`,
      `  %dys = lshr i64 %dy, %dshift`,
      `  %dxb = trunc i64 %dxs to i8`,
      `  %dyb = trunc i64 %dys to i8`,
      `  br label %bytes`,
      // The first differing bytes.
      `bytes:`,
      `  %bx = phi i8 [ %x, %first ], [ %dxb, %locate ]`,
      `  %by = phi i8 [ %y, %first ], [ %dyb, %locate ]`,
      `  %bmin = call i8 @llvm.umin.i8(i8 %bx, i8 %by)`,
      `  %blow = icmp ult i8 %bmin, -19`,
      `  br i1 %blow, label %byte, label %high`,
      // Both at least 0xED. A lone surrogate (0xED) takes the runtime;
      // supplementary lead bytes (0xF0..0xF4) order below 0xEE and 0xEF
      // once 0x10 is subtracted from them.
      `high:`,
      `  %xed = icmp eq i8 %bx, -19`,
      `  %yed = icmp eq i8 %by, -19`,
      `  %ed = or i1 %xed, %yed`,
      `  br i1 %ed, label %order, label %planes`,
      `planes:`,
      `  %xsupp = icmp uge i8 %bx, -16`,
      `  %ysupp = icmp uge i8 %by, -16`,
      `  %xlow = add i8 %bx, -16`,
      `  %ylow = add i8 %by, -16`,
      `  %xk = select i1 %xsupp, i8 %xlow, i8 %bx`,
      `  %yk = select i1 %ysupp, i8 %ylow, i8 %by`,
      `  %kbelow = icmp ult i8 %xk, %yk`,
      `  %ksign = select i1 %kbelow, i32 -1, i32 1`,
      `  ret i32 %ksign`,
      `byte:`,
      `  %below = icmp ult i8 %bx, %by`,
      `  %sign = select i1 %below, i32 -1, i32 1`,
      `  ret i32 %sign`,
      `order:`,
      `  %acw.p = getelementptr inbounds %ScrStr, ptr %a, i32 0, i32 2`,
      `  %bcw.p = getelementptr inbounds %ScrStr, ptr %b, i32 0, i32 2`,
      `  %acw = load i32, ptr %acw.p`,
      `  %bcw = load i32, ptr %bcw.p`,
      `  %cws = or i32 %acw, %bcw`,
      `  %anyascii = icmp slt i32 %cws, 0`,
      `  br i1 %anyascii, label %memorder, label %units`,
      `memorder:`,
      `  %m = call i32 @scr_str_cmp(ptr %a, ptr %b) nounwind willreturn memory(argmem: read)`,
      `  ret i32 %m`,
      `units:`,
      `  %c = call i32 @scr_str_cmp_u16_bytes(ptr %a, ptr %b) nounwind willreturn memory(argmem: read)`,
      `  ret i32 %c`,
      `equal:`,
      `  ret i32 0`,
      `}`,
      ``,
    );
  }
  // The declarations these helpers added must land in the extern block,
  // which already flushed — append here instead (LLVM is order-free).
  return defs.length > 0 ? [...defs] : defs;
}

/** LIBRARY mode: the profile-declared external definitions — the
 * export-map wrappers plus init / sink-registration / reset / collect.
 * Plain `define` (not `define internal`) — the exact linkage distinction
 * that separates the executable lane's @main from everything else. The
 * bodies delegate every runtime half to scr_library.c, mirroring the C
 * emission line for line, so the two lanes are identical by
 * construction. */
export function emitLibDefs(
  emitter: LlEmitter,
  globals: IrGlobal[],
  globalReleaseLines: (prefix: string) => string[],
  stamps: string[],
): string[] {
  const lib = emitter.mod.lib!;
  // The executable entry installs the dynamic constructor hooks before the
  // program runs (the call block in the @main emission); a library has no
  // @main, so the library initializer carries the same calls. A library
  // entry that constructs through a stored global constructor
  // (dyn.globalConstructor) needs them, or the NULL hooks answer the
  // unsupported-constructor TypeError.
  const libFeatures = emitter.runtimeFeatures;
  const libDynConstructorAny =
    libFeatures.dynConstructorAny === true || libFeatures.nodeIsland === true;
  // The same reachability the executable entry uses: scr_dyn_invoke.c is in
  // the link exactly when one of these facts selects it.
  const libUsesDynConstructors =
    libFeatures.dynInvoke === true ||
    libFeatures.fsWebStream === true ||
    libFeatures.fsOpenAsBlob === true ||
    libFeatures.fetch === true ||
    libFeatures.nodeIsland === true;
  const libUsesDynCtorDate =
    libUsesDynConstructors && (libFeatures.date === true || libDynConstructorAny);
  const libUsesDynCtorCollections =
    libUsesDynConstructors &&
    (libFeatures.mapSet === true ||
      libFeatures.dynCollections === true ||
      libFeatures.weakCollections === true ||
      libDynConstructorAny);
  const autoReset = lib.resultResetSymbol === null;
  const out: string[] = [
    ``,
    `; ── library-mode entries (profile: ${llvmCommentText(lib.profileName)}) ──`,
    ``,
  ];
  // Every entry's prologue records its external symbol in the funnel's
  // current-entry slot (structured trap-teaching field 2); the symbols
  // live as internal constants, one per entry.
  const symConst = (sym: string): string => `@sc_lib_sym_${sym}`;
  const emitSymConst = (sym: string): void => {
    out.push(
      `${symConst(sym)} = internal constant [${Buffer.byteLength(sym, "utf8") + 1} x i8] c"${llStrBytes(sym)}"`,
    );
  };
  emitSymConst(lib.initSymbol);
  emitSymConst(lib.sinkRegisterSymbol);
  if (lib.callbackRegisterSymbol !== null && lib.callbackRegisterSymbol !== undefined)
    emitSymConst(lib.callbackRegisterSymbol);
  if (lib.resultResetSymbol !== null) emitSymConst(lib.resultResetSymbol);
  if (lib.collectSymbol !== null) emitSymConst(lib.collectSymbol);
  if (lib.hostLoop !== undefined) {
    for (const sym of [
      lib.hostLoop.initSymbol,
      lib.hostLoop.stepSymbol,
      lib.hostLoop.nextDeadlineSymbol,
      lib.hostLoop.pollFdsSymbol,
      lib.hostLoop.shutdownSymbol,
      lib.hostLoop.waitHandlesSymbol,
      lib.hostLoop.opResolveSymbol,
      lib.hostLoop.opRejectSymbol,
      lib.hostLoop.opCancelSymbol,
    ]) {
      if (sym !== undefined) emitSymConst(sym);
    }
  }
  for (const e of lib.exports) emitSymConst(e.symbol);
  out.push(``);
  if (emitter.wasi) {
    for (const symbol of ["scriptc_alloc", "scriptc_free"]) emitSymConst(symbol);
    out.push(
      `define ptr @scriptc_alloc(i32 %size) ${FN_ATTRS} {`,
      `entry:`,
      `  call void @scr_library_entry(i1 zeroext false, ptr ${symConst("scriptc_alloc")})`,
      `  %p = call ptr @malloc(i32 %size)`,
      `  ret ptr %p`,
      `}`,
      ``,
      `define void @scriptc_free(ptr %p) ${FN_ATTRS} {`,
      `entry:`,
      `  call void @scr_library_entry(i1 zeroext false, ptr ${symConst("scriptc_free")})`,
      `  call void @free(ptr %p)`,
      `  ret void`,
      `}`,
      ``,
    );
  }
  // The runtime detected-trap overlay table (scr_runtime.h declares it,
  // the library trap funnel consults it): flat code/teaching/remediation
  // triples, one per runtime trap code (SC4013–SC4019) the profile
  // declares text for. The funnel assembles the structured sink message.
  // The empty table still defines the symbols the funnel links against.
  const ovlCells: string[] = [];
  lib.trapOverlays.forEach((o, i) => {
    const cell = (name: string, text: string | undefined): void => {
      if (text === undefined) {
        ovlCells.push("ptr null");
        return;
      }
      const sym = `@sc_lib_ovl_${i}_${name}`;
      out.push(
        `${sym} = internal constant [${Buffer.byteLength(text, "utf8") + 1} x i8] c"${llStrBytes(text)}"`,
      );
      ovlCells.push(`ptr ${sym}`);
    };
    cell("code", o.code);
    cell("teach", o.teaching);
    cell("rem", o.remediation);
  });
  out.push(
    ovlCells.length === 0
      ? `@scr_library_trap_overlays = constant [1 x ptr] zeroinitializer`
      : `@scr_library_trap_overlays = constant [${ovlCells.length} x ptr] [${ovlCells.join(", ")}]`,
    `@scr_library_trap_overlays_len = constant ${emitter.sizeType} ${lib.trapOverlays.length}`,
    ``,
  );
  // The init entry: full deterministic reset-and-reevaluate. Program
  // globals release and zero first (run-once guards included), then the
  // runtime session reset, the error-vt interval stamps verbatim from
  // the executable main, %main itself, and the escaped-exception check.
  const zeroStores = globals.map((g) => {
    const ty = emitter.llType(g.type);
    const zero = ty === "double" ? f64Lit(0) : ty === "ptr" ? "null" : ty === "i64" ? "0" : "false";
    return `  store ${ty} ${zero}, ptr @${mangleGlobal(g.id)} ; ${llvmCommentText(g.name)}`;
  });
  const hostLoop = lib.hostLoop;
  // With a host-loop profile the reset/eval body becomes an internal
  // function the pump's init entry drives; the profile's abi.init_symbol
  // keeps its void signature and delegates (trapping on misuse), so an
  // embedder that calls it instead of the pump entry behaves identically.
  const initBodyName = hostLoop === undefined ? lib.initSymbol : "sc_lib_module_init";
  const libClassKeyCalls = classTypeKeyRegistrationLines(emitter);
  if (libClassKeyCalls.length > 0)
    out.push(`declare void @scr_dyn_typed_class_set_key(ptr, ptr)`, ``);
  out.push(
    `define void @${initBodyName}() ${FN_ATTRS} {`,
    `entry:`,
    // A host-loop library's functions check the native stack guard, and the
    // host thread that calls this init is its own stack: install that
    // thread's guard here, ahead of every checked function.
    ...(emitter.stackChecks?.size ? [`  call void @scr_stack_guard_init()`] : []),
    `  call void @scr_library_entry(i1 zeroext true, ptr ${symConst(lib.initSymbol)}) ; init always resets the result arena`,
    ...globalReleaseLines("ci"),
    ...zeroStores,
    `  call void @scr_library_reset()`,
    ...stamps,
    ...(emitter.runtimeFeatures.rejectionEvents === true ||
    emitter.runtimeFeatures.processEvents === true ||
    emitter.runtimeFeatures.nodeIsland === true
      ? [`  call void @scr_rjh_owed_install()`]
      : []),
    ...(libUsesDynConstructors ? [`  call void @scr_dyn_global_constructor_install()`] : []),
    ...(libUsesDynCtorDate ? [`  call void @scr_dyn_ctor_date_install()`] : []),
    ...(libUsesDynCtorCollections ? [`  call void @scr_dyn_ctor_collections_install()`] : []),
    // A library constructs a proxy through its exports and, with no @main,
    // has no other place to install the table the object model reaches the
    // proxy descriptor and set paths through (scr_dyn_proxy_ops.h), so its
    // initializer installs it before the program runs, as the executable
    // entry does.
    ...(emitter.runtimeFeatures.proxy === true ? [`  call void @scr_dyn_proxy_install()`] : []),
    ...(emitter.runtimeFeatures.assertIfErrorDyn === true
      ? [`  call void @scr_inspect_install()`]
      : []),
    ...libClassKeyCalls,
    `  call void @${mangleFunction(emitter.mod.entry)}()`,
    `  call void @scr_library_check_exc()`,
    `  ret void`,
    `}`,
    ``,
  );
  if (hostLoop !== undefined) {
    // The host-loop pump entries. Every one is a thin wrapper over the
    // runtime state machine (scr_host_loop.c); the profile names them, so
    // the archive's external surface is exactly the declared set.
    // The extern block flushed before this section runs, so these
    // declarations are emitted here, ahead of their first use.
    out.push(
      `declare i32 @scr_host_loop_init(ptr, ptr)`,
      `declare void @scr_host_loop_init_abi(ptr, ptr)`,
      `declare i32 @scr_host_loop_step(ptr, double)`,
      `declare i32 @scr_host_loop_next_deadline(ptr, ptr)`,
      `declare i32 @scr_host_loop_poll_fds(ptr, ${emitter.sizeType}, ptr)`,
      `declare i32 @scr_host_loop_wait_handles(ptr, ${emitter.sizeType}, ptr)`,
      `declare i32 @scr_host_loop_shutdown(ptr)`,
      `declare i32 @scr_host_loop_op_resolve(i64, ptr, ${emitter.sizeType})`,
      `declare i32 @scr_host_loop_op_reject(i64, ptr, ${emitter.sizeType})`,
      `declare i32 @scr_host_loop_op_cancel(i64)`,
      `declare void @scr_host_loop_export_checkpoint()`,
      `declare void @scr_host_loop_entry_begin()`,
      `declare void @scr_host_loop_entry_end()`,
      ...(emitter.decls.has(`declare void @scr_promise_release(ptr)`)
        ? []
        : [`declare void @scr_promise_release(ptr)`]),
      ``,
    );
    out.push(
      `define void @${lib.initSymbol}() ${FN_ATTRS} {`,
      `entry:`,
      `  call void @scr_host_loop_init_abi(ptr @sc_lib_module_init, ptr ${symConst(lib.initSymbol)}) ; the void ABI init delegates to the pump's lifecycle`,
      `  ret void`,
      `}`,
      ``,
      `define i32 @${hostLoop.initSymbol}() ${FN_ATTRS} {`,
      `entry:`,
      `  %st = call i32 @scr_host_loop_init(ptr @sc_lib_module_init, ptr ${symConst(hostLoop.initSymbol)})`,
      `  ret i32 %st`,
      `}`,
      ``,
      `define i32 @${hostLoop.stepSymbol}(double %budget) ${FN_ATTRS} {`,
      `entry:`,
      `  %st = call i32 @scr_host_loop_step(ptr ${symConst(hostLoop.stepSymbol)}, double %budget)`,
      `  ret i32 %st`,
      `}`,
      ``,
      `define i32 @${hostLoop.nextDeadlineSymbol}(ptr %out) ${FN_ATTRS} {`,
      `entry:`,
      `  %st = call i32 @scr_host_loop_next_deadline(ptr ${symConst(hostLoop.nextDeadlineSymbol)}, ptr %out)`,
      `  ret i32 %st`,
      `}`,
      ``,
      `define i32 @${hostLoop.pollFdsSymbol}(ptr %fds, ${emitter.sizeType} %cap, ptr %out_count) ${FN_ATTRS} {`,
      `entry:`,
      `  %st = call i32 @scr_host_loop_poll_fds(ptr %fds, ${emitter.sizeType} %cap, ptr %out_count)`,
      `  ret i32 %st`,
      `}`,
      ``,
      ...(hostLoop.waitHandlesSymbol !== undefined
        ? [
            `define i32 @${hostLoop.waitHandlesSymbol}(ptr %handles, ${emitter.sizeType} %cap, ptr %out_count) ${FN_ATTRS} {`,
            `entry:`,
            `  %st = call i32 @scr_host_loop_wait_handles(ptr %handles, ${emitter.sizeType} %cap, ptr %out_count)`,
            `  ret i32 %st`,
            `}`,
            ``,
          ]
        : []),
      `define i32 @${hostLoop.shutdownSymbol}() ${FN_ATTRS} {`,
      `entry:`,
      `  %st = call i32 @scr_host_loop_shutdown(ptr ${symConst(hostLoop.shutdownSymbol)})`,
      `  ret i32 %st`,
      `}`,
      ``,
      ...(hostLoop.opResolveSymbol !== undefined
        ? [
            `define i32 @${hostLoop.opResolveSymbol}(i64 %handle, ptr %data, ${emitter.sizeType} %len) ${FN_ATTRS} {`,
            `entry:`,
            `  %st = call i32 @scr_host_loop_op_resolve(i64 %handle, ptr %data, ${emitter.sizeType} %len)`,
            `  ret i32 %st`,
            `}`,
            ``,
            `define i32 @${hostLoop.opRejectSymbol}(i64 %handle, ptr %data, ${emitter.sizeType} %len) ${FN_ATTRS} {`,
            `entry:`,
            `  %st = call i32 @scr_host_loop_op_reject(i64 %handle, ptr %data, ${emitter.sizeType} %len)`,
            `  ret i32 %st`,
            `}`,
            ``,
            `define i32 @${hostLoop.opCancelSymbol}(i64 %handle) ${FN_ATTRS} {`,
            `entry:`,
            `  %st = call i32 @scr_host_loop_op_cancel(i64 %handle)`,
            `  ret i32 %st`,
            `}`,
            ``,
          ]
        : []),
    );
  }
  out.push(
    `define void @${lib.sinkRegisterSymbol}(ptr %fn, ptr %ctx) ${FN_ATTRS} {`,
    `entry:`,
    `  call void @scr_library_callback_entry_guard(ptr ${symConst(lib.sinkRegisterSymbol)})`,
    `  call void @scr_library_set_sink(ptr %fn, ptr %ctx)`,
    `  ret void`,
    `}`,
    ``,
  );
  const libCallbacks = lib.callbacks ?? [];
  const libHostOps = lib.hostOperations ?? [];
  if (
    lib.callbackRegisterSymbol !== undefined &&
    (libCallbacks.length > 0 || libHostOps.length > 0)
  ) {
    // Host-callback channels and host-operation dispatch share one
    // registration symbol. Callback channels store into the library's
    // channel slots; operation names store the dispatch function the pump
    // calls when compiled code starts a hostOperation. Registration is a
    // pure store (legal before init) whose first operation rejects
    // callback-time re-entry; an unknown or NULL name is -1.
    for (const cb of libCallbacks) {
      out.push(
        `@sc_lib_cb_name_${cb.slot} = internal constant [${Buffer.byteLength(cb.name, "utf8") + 1} x i8] c"${llStrBytes(cb.name)}"`,
        `@sc_lib_cb_trap_${cb.slot} = internal constant [${Buffer.byteLength(cb.unregisteredTrap, "utf8") + 1} x i8] c"${llStrBytes(cb.unregisteredTrap)}"`,
      );
    }
    libHostOps.forEach((name, slot) => {
      out.push(
        `@sc_lib_op_name_${slot} = internal constant [${Buffer.byteLength(name, "utf8") + 1} x i8] c"${llStrBytes(name)}"`,
      );
    });
    if (libHostOps.length > 0) {
      out.push(`declare i32 @scr_host_loop_register_op(i32, ptr, ptr)`);
    }
    out.push(
      ``,
      ...(emitter.decls.has(`declare i32 @strcmp(ptr, ptr)`)
        ? []
        : [`declare i32 @strcmp(ptr, ptr)`]),
      `define i32 @${lib.callbackRegisterSymbol}(ptr %name, ptr %fn, ptr %ctx) ${FN_ATTRS} {`,
      `entry:`,
      `  call void @scr_library_callback_entry_guard(ptr ${symConst(lib.callbackRegisterSymbol)})`,
      `  %isnull = icmp eq ptr %name, null`,
      `  br i1 %isnull, label %miss, label %try0`,
    );
    const total = libCallbacks.length + libHostOps.length;
    let arm = 0;
    for (const cb of libCallbacks) {
      const next = arm + 1 < total ? `try${arm + 1}` : "miss";
      out.push(
        `try${arm}: ; channel '${llvmCommentText(cb.name)}'`,
        `  %cmp${arm} = call i32 @strcmp(ptr %name, ptr @sc_lib_cb_name_${cb.slot})`,
        `  %eq${arm} = icmp eq i32 %cmp${arm}, 0`,
        `  br i1 %eq${arm}, label %set${arm}, label %${next}`,
        `set${arm}:`,
        `  call void @scr_library_cb_set(${emitter.sizeType} ${cb.slot}, ptr %fn, ptr %ctx)`,
        `  ret i32 0`,
      );
      arm++;
    }
    libHostOps.forEach((name, slot) => {
      const next = arm + 1 < total ? `try${arm + 1}` : "miss";
      out.push(
        `try${arm}: ; host operation '${llvmCommentText(name)}'`,
        `  %cmp${arm} = call i32 @strcmp(ptr %name, ptr @sc_lib_op_name_${slot})`,
        `  %eq${arm} = icmp eq i32 %cmp${arm}, 0`,
        `  br i1 %eq${arm}, label %set${arm}, label %${next}`,
        `set${arm}:`,
        `  %ok${slot} = call i32 @scr_host_loop_register_op(i32 ${slot}, ptr %fn, ptr %ctx)`,
        `  ret i32 %ok${slot}`,
      );
      arm++;
    });
    out.push(`miss:`, `  ret i32 -1`, `}`, ``);
  }
  if (lib.identity !== undefined && emitter.emitLibraryIdentity) {
    // Profile-declared identity getters (the ask-2 sidecar's boot-time
    // pairing fence): pure data returns with NO entry prologue — exempt
    // from the poisoned guard and every runtime touch (ratified), so a
    // host can read them before init and after a trap. The u64 rides
    // i64 two's-complement (LLVM integer constants are signed).
    for (const line of emitLibraryIdentityLines(lib.identity, FN_ATTRS)) out.push(line);
  }
  if (lib.resultResetSymbol !== null) {
    out.push(
      `define void @${lib.resultResetSymbol}() ${FN_ATTRS} {`,
      `entry:`,
      `  call void @scr_library_entry(i1 zeroext false, ptr ${symConst(lib.resultResetSymbol)})`,
      `  call void @scr_library_arena_reset()`,
      `  ret void`,
      `}`,
      ``,
    );
  }
  if (lib.collectSymbol !== null) {
    out.push(
      `define void @${lib.collectSymbol}() ${FN_ATTRS} {`,
      `entry:`,
      `  call void @scr_library_entry(i1 zeroext false, ptr ${symConst(lib.collectSymbol)})`,
      `  call void @scr_library_collect() ; arena reset + a full cycle collection`,
      `  ret void`,
      `}`,
      ``,
    );
  }
  for (const e of lib.exports) {
    const params: string[] = [];
    const body: string[] = [
      `  call void @scr_library_entry(i1 zeroext ${autoReset ? "true" : "false"}, ptr ${symConst(e.symbol)})`,
      ...(hostLoop !== undefined ? [`  call void @scr_host_loop_entry_begin()`] : []),
    ];
    const args: string[] = [];
    if (e.inboundBytesTrap !== undefined) {
      // The bytes-in helper's trap message: the compiler-assembled
      // structured trap-teaching form (0x01 text 0x1F SC4012 0x1F symbol
      // [0x1F remediation]) consumed by the runtime sink.
      const trapBytes = Buffer.byteLength(e.inboundBytesTrap, "utf8");
      out.push(
        `@sc_lib_bytes_trap_${e.symbol} = internal constant [${trapBytes + 1} x i8] c"${llStrBytes(e.inboundBytesTrap)}"`,
        ``,
      );
    }
    if (e.inboundIntTrap !== undefined) {
      // The i64/u64-in helpers' host-contract trap message (ask 4): an
      // inbound integer past ±(2^53−1) cannot ride f64 exactly. Same
      // assembled structured form, same SC4012 code, same
      // emission-invariance argument as the bytes trap.
      const trapBytes = Buffer.byteLength(e.inboundIntTrap, "utf8");
      out.push(
        `@sc_lib_int_trap_${e.symbol} = internal constant [${trapBytes + 1} x i8] c"${llStrBytes(e.inboundIntTrap)}"`,
        ``,
      );
    }
    if (e.inboundCstringTrap !== undefined) {
      // The cstring-in helper's host-contract trap message (a NULL
      // `const char *`): same assembled structured form and SC4012 code.
      const trapBytes = Buffer.byteLength(e.inboundCstringTrap, "utf8");
      out.push(
        `@sc_lib_cstr_trap_${e.symbol} = internal constant [${trapBytes + 1} x i8] c"${llStrBytes(e.inboundCstringTrap)}"`,
        ``,
      );
    }
    e.params.forEach((cls, i) => {
      switch (cls) {
        case "f64":
          params.push(`double %a${i}`);
          args.push(`double %a${i}`);
          break;
        case "bool":
          params.push(`i8 %a${i}`);
          body.push(`  %c${i} = icmp ne i8 %a${i}, 0`);
          args.push(`i1 %c${i}`);
          break;
        case "u8":
          params.push(`i8 %a${i}`);
          body.push(`  %c${i} = uitofp i8 %a${i} to double`);
          args.push(`double %c${i}`);
          break;
        case "u32":
          params.push(`i32 %a${i}`);
          body.push(`  %c${i} = uitofp i32 %a${i} to double`);
          args.push(`double %c${i}`);
          break;
        case "i32":
          params.push(`i32 %a${i}`);
          body.push(`  %c${i} = sitofp i32 %a${i} to double`);
          args.push(`double %c${i}`);
          break;
        case "i64":
          // Inbound declared-integer edge (ask 4): the helper converts
          // exactly or delivers the host-contract trap (past ±(2^53−1)
          // the value cannot ride f64 without rounding).
          params.push(`i64 %a${i}`);
          body.push(
            `  %c${i} = call double @scr_library_i64_in(i64 %a${i}, ptr @sc_lib_int_trap_${e.symbol})`,
          );
          args.push(`double %c${i}`);
          break;
        case "u64":
          params.push(`i64 %a${i}`);
          body.push(
            `  %c${i} = call double @scr_library_u64_in(i64 %a${i}, ptr @sc_lib_int_trap_${e.symbol})`,
          );
          args.push(`double %c${i}`);
          break;
        case "string":
          params.push(`ptr %a${i}_ptr`, `${emitter.sizeType} %a${i}_len`);
          body.push(
            `  %c${i} = call ptr @scr_library_str_in(ptr %a${i}_ptr, ${emitter.sizeType} %a${i}_len)`,
          );
          args.push(`ptr %c${i}`);
          break;
        case "bytes":
          params.push(`ptr %a${i}_ptr`, `${emitter.sizeType} %a${i}_len`);
          body.push(
            `  %c${i} = call ptr @scr_library_bytes_in(ptr %a${i}_ptr, ${emitter.sizeType} %a${i}_len, ptr @sc_lib_bytes_trap_${e.symbol})`,
          );
          args.push(`ptr %c${i}`);
          break;
        case "cstring":
          params.push(`ptr %a${i}`);
          body.push(
            `  %c${i} = call ptr @scr_library_cstr_in(ptr %a${i}, ptr @sc_lib_cstr_trap_${e.symbol})`,
          );
          args.push(`ptr %c${i}`);
          break;
      }
    });
    if (e.returns === "string" || e.returns === "bytes") {
      params.push(`ptr %out`, `ptr %out_len`);
    }
    const exitLines =
      hostLoop !== undefined
        ? [
            `  call void @scr_host_loop_export_checkpoint()`,
            `  call void @scr_host_loop_entry_end()`,
          ]
        : [];
    if (e.async === true) {
      // Host-loop async export: the spawn entry runs the synchronous
      // prefix eagerly and returns a +1 ScrPromise. The caller's reference
      // is released after the export-return checkpoint; a pending body
      // stays alive through its own references and resumes under the pump.
      const spawn = `@${mangleAsyncSpawn(e.fnName)}`;
      body.push(
        `  %p = call ptr ${spawn}(${args.join(", ")})`,
        `  call void @scr_library_check_exc()`,
        ...exitLines,
        `  call void @scr_promise_release(ptr %p)`,
        `  ret void`,
      );
      out.push(
        `define void @${e.symbol}(${params.join(", ")}) ${FN_ATTRS} { ; library export ${llvmCommentText(e.fnName)} (async)`,
        `entry:`,
        ...body,
        `}`,
        ``,
      );
      continue;
    }
    const target = `@${mangleFunction(e.fnName)}`;
    const callArgs = args.join(", ");
    let retType = "void";
    switch (e.returns) {
      case "void":
        body.push(
          `  call void ${target}(${callArgs})`,
          `  call void @scr_library_check_exc()`,
          ...exitLines,
          `  ret void`,
        );
        break;
      case "f64":
        retType = "double";
        body.push(
          `  %r = call double ${target}(${callArgs})`,
          `  call void @scr_library_check_exc()`,
          ...exitLines,
          `  ret double %r`,
        );
        break;
      case "i64":
      case "u64":
        // The outbound declared-integer edge (ask 4): every value
        // reaching this return was PROVEN whole and inside the class's
        // range at compile time, so the fp-to-int conversion is exact
        // by construction — the crossing carries the mathematically
        // exact integer the f64 held.
        retType = "i64";
        body.push(
          `  %r = call double ${target}(${callArgs})`,
          `  call void @scr_library_check_exc()`,
          `  %z = ${e.returns === "i64" ? "fptosi" : "fptoui"} double %r to i64`,
          ...exitLines,
          `  ret i64 %z`,
        );
        break;
      case "bool":
        retType = "i8";
        body.push(
          `  %r = call i1 ${target}(${callArgs})`,
          `  call void @scr_library_check_exc()`,
          `  %z = zext i1 %r to i8`,
          ...exitLines,
          `  ret i8 %z`,
        );
        break;
      case "string":
        body.push(
          `  %r = call ptr ${target}(${callArgs})`,
          `  call void @scr_library_check_exc()`,
          `  call void @scr_library_str_out(ptr %r, ptr %out, ptr %out_len)`,
          ...exitLines,
          `  ret void`,
        );
        break;
      case "bytes":
        if (hostLoop !== undefined) {
          // The return checkpoint can run queued work that transfers or
          // resizes the returned view's ArrayBuffer. Snapshot the bytes
          // into plain runtime storage before the checkpoint, then
          // publish that snapshot after it; the host pointer cannot be
          // moved or freed by checkpoint work.
          body.push(
            `  %r = call ptr ${target}(${callArgs})`,
            `  call void @scr_library_check_exc()`,
            `  %snap = call ptr @scr_library_bytes_snapshot(ptr %r)`,
            `  call void @scr_host_loop_export_checkpoint()`,
            `  call void @scr_library_bytes_out(ptr %snap, ptr %out, ptr %out_len)`,
            `  call void @scr_host_loop_entry_end()`,
            `  call void @scr_bytes_release(ptr %r)`,
            `  ret void`,
          );
        } else {
          body.push(
            `  %r = call ptr ${target}(${callArgs})`,
            `  call void @scr_library_check_exc()`,
            `  call void @scr_library_bytes_out(ptr %r, ptr %out, ptr %out_len)`,
            ...exitLines,
            `  ret void`,
          );
        }
        break;
      case "cstring":
        // The result's arena copy, returned as `const char *`.
        retType = "ptr";
        body.push(
          `  %r = call ptr ${target}(${callArgs})`,
          `  call void @scr_library_check_exc()`,
          `  %z = call ptr @scr_library_cstr_out(ptr %r)`,
          ...exitLines,
          `  ret ptr %z`,
        );
        break;
    }
    out.push(
      `define ${retType} @${e.symbol}(${params.join(", ")}) ${FN_ATTRS} { ; library export ${llvmCommentText(e.fnName)}`,
      `entry:`,
      ...body,
      `}`,
      ``,
    );
  }
  return out;
}

/** C-callable scalar callback trampolines. A callback with an explicit
 * context entry receives the closure at that exact ABI position. A raw
 * callback loads it from a call-scoped TLS slot installed around the
 * outer native call. */
export function emitFfiCallbackDefs(emitter: LlEmitter): { globals: string[]; defs: string[] } {
  const globals: string[] = [];
  const defs: string[] = [];
  if (emitter.ffiCallbackAdapters.size === 0) return { globals, defs };
  emitter.declare(`declare void @scr_trap(ptr)`);
  const expired = emitter.cstr(
    "scriptc: native callback invoked outside its call-scoped lifetime\n",
  );
  const released = emitter.cstr("scriptc: native callback invoked outside its retained lifetime\n");
  for (const adapter of emitter.ffiCallbackAdapters.values()) {
    const cb = adapter.callback;
    if (adapter.tls !== null)
      globals.push(`@${adapter.tls} = internal thread_local global ptr null`);
    if (adapter.global !== null)
      globals.push(`@${adapter.global} = internal thread_local global ptr null`);
    if (adapter.table !== null) {
      globals.push(
        `@${adapter.table} = internal ${emitter.threadLocalCode ? "thread_local " : ""}global %ScrFfiTable zeroinitializer`,
      );
    }
    const params = cb.params.flatMap((param, i): string[] => {
      if (isFfiContextParam(param)) return [`ptr %ctx`];
      if (param === "string" || param === "bytes") {
        return [`ptr %a${i}`, `${emitter.sizeType} %a${i}_len`];
      }
      return [`${ffiNativeParamLl(param, emitter.ffiExtendNarrowIntegers)} %a${i}`];
    });
    if (cb.invoke === "foreign") {
      if (
        adapter.table === null ||
        !cb.params.some(isFfiContextParam) ||
        cb.returns !== "void" ||
        cb.params.some((param) => param === "i64" || param === "u64" || param === "pointer")
      ) {
        throw new InternalCompilerError(
          "llvm emitter bug: invalid foreign FFI callback descriptor",
        );
      }
      const dispatch = `${adapter.symbol}_dispatch`;
      const scriptArgs: string[] = [];
      const dispatchBody: string[] = [
        `define internal void @${dispatch}(ptr %cb, ptr %call) ${FN_ATTRS} {`,
        `entry:`,
        `  %fnp = getelementptr inbounds %ScrClosure, ptr %cb, i64 0, i32 1`,
        `  %fn = load ptr, ptr %fnp`,
      ];
      for (let i = 0; i < cb.params.length; i++) {
        const param = cb.params[i]!;
        if (isFfiContextParam(param)) continue;
        switch (param) {
          case "f64":
          case "f32":
          case "i8":
          case "u16":
          case "i16":
            emitter.declare(`declare double @scr_ffi_call_get_f64(ptr, ${emitter.sizeType})`);
            dispatchBody.push(
              `  %s${i} = call double @scr_ffi_call_get_f64(ptr %call, ${emitter.sizeType} ${i})`,
            );
            scriptArgs.push(`double %s${i}`);
            break;
          case "bool":
            emitter.declare(`declare zeroext i1 @scr_ffi_call_get_bool(ptr, ${emitter.sizeType})`);
            dispatchBody.push(
              `  %s${i} = call zeroext i1 @scr_ffi_call_get_bool(ptr %call, ${emitter.sizeType} ${i})`,
            );
            scriptArgs.push(`i1 %s${i}`);
            break;
          case "u8":
          case "u32":
          case "i32":
            emitter.declare(`declare double @scr_ffi_call_get_${param}(ptr, ${emitter.sizeType})`);
            dispatchBody.push(
              `  %s${i} = call double @scr_ffi_call_get_${param}(ptr %call, ${emitter.sizeType} ${i})`,
            );
            scriptArgs.push(`double %s${i}`);
            break;
          case "cstring":
          case "string":
          case "bytes": {
            emitter.declare(`declare ptr @scr_ffi_call_get_data(ptr, ${emitter.sizeType})`);
            emitter.declare(
              `declare ${emitter.sizeType} @scr_ffi_call_get_len(ptr, ${emitter.sizeType})`,
            );
            dispatchBody.push(
              `  %data${i} = call ptr @scr_ffi_call_get_data(ptr %call, ${emitter.sizeType} ${i})`,
              `  %len${i} = call ${emitter.sizeType} @scr_ffi_call_get_len(ptr %call, ${emitter.sizeType} ${i})`,
            );
            if (param === "bytes") {
              emitter.declare(`declare ptr @scr_bytes_from_data(ptr, ${emitter.sizeType})`);
              dispatchBody.push(
                `  %s${i} = call ptr @scr_bytes_from_data(ptr %data${i}, ${emitter.sizeType} %len${i})`,
              );
            } else {
              emitter.declare(`declare ptr @scr_str_from_utf8_lossy(ptr, ${emitter.sizeType})`);
              dispatchBody.push(
                `  %s${i} = call ptr @scr_str_from_utf8_lossy(ptr %data${i}, ${emitter.sizeType} %len${i})`,
              );
            }
            scriptArgs.push(`ptr %s${i}`);
            break;
          }
        }
      }
      // The dispatch is the staged callback's own boundary: native code
      // queues the call and the runtime runs it as a loop job, so a throw
      // here has no compiled frame above it (the loop settles it too; this
      // keeps the callback boundary itself complete).
      emitter.declare(`declare zeroext i1 @scr_ffi_callback_settle()`);
      dispatchBody.push(
        `  call void %fn(${[`ptr %cb`, ...scriptArgs].join(", ")})`,
        `  call zeroext i1 @scr_ffi_callback_settle()`,
        `  ret void`,
        `}`,
        ``,
      );
      for (const line of dispatchBody) defs.push(line);

      emitter.declare(`declare ptr @scr_ffi_call_new(ptr, ptr, ptr, ${emitter.sizeType})`);
      emitter.declare(`declare void @scr_ffi_post(ptr)`);
      defs.push(
        `define internal void @${adapter.symbol}(${params.join(", ")}) ${FN_ATTRS} {`,
        `entry:`,
        `  %cb = getelementptr inbounds i8, ptr %ctx, i64 0`,
        `  %call = call ptr @scr_ffi_call_new(ptr @${adapter.table}, ptr %cb, ptr @${dispatch}, ${emitter.sizeType} ${cb.params.length})`,
      );
      for (let i = 0; i < cb.params.length; i++) {
        const param = cb.params[i]!;
        if (isFfiContextParam(param)) continue;
        if (param === "cstring") {
          emitter.declare(`declare void @scr_ffi_call_copy_cstring(ptr, ${emitter.sizeType}, ptr)`);
          defs.push(
            `  call void @scr_ffi_call_copy_cstring(ptr %call, ${emitter.sizeType} ${i}, ptr %a${i})`,
          );
        } else if (param === "string" || param === "bytes") {
          emitter.declare(
            `declare void @scr_ffi_call_copy_${param}(ptr, ${emitter.sizeType}, ptr, ${emitter.sizeType})`,
          );
          defs.push(
            `  call void @scr_ffi_call_copy_${param}(ptr %call, ${emitter.sizeType} ${i}, ptr %a${i}, ${emitter.sizeType} %a${i}_len)`,
          );
        } else if (param === "f32" || param === "i8" || param === "u16" || param === "i16") {
          const nativeTy = ffiNativeTypeLl(param);
          const op = param === "f32" ? "fpext" : param === "u16" ? "uitofp" : "sitofp";
          emitter.declare(`declare void @scr_ffi_call_set_f64(ptr, ${emitter.sizeType}, double)`);
          defs.push(
            `  %wide${i} = ${op} ${nativeTy} %a${i} to double`,
            `  call void @scr_ffi_call_set_f64(ptr %call, ${emitter.sizeType} ${i}, double %wide${i})`,
          );
        } else {
          const nativeTy = ffiNativeTypeLl(param);
          emitter.declare(
            `declare void @scr_ffi_call_set_${param}(ptr, ${emitter.sizeType}, ${nativeTy})`,
          );
          defs.push(
            `  call void @scr_ffi_call_set_${param}(ptr %call, ${emitter.sizeType} ${i}, ${nativeTy} %a${i})`,
          );
        }
      }
      defs.push(`  call void @scr_ffi_post(ptr %call)`, `  ret void`, `}`, ``);
      continue;
    }
    defs.push(
      `define internal ${ffiNativeReturnLl(cb.returns, emitter.ffiExtendNarrowIntegers)} @${adapter.symbol}(${params.join(", ")}) ${FN_ATTRS} {`,
      `entry:`,
      adapter.tls !== null
        ? `  %cb = load ptr, ptr @${adapter.tls}`
        : adapter.global !== null
          ? `  %cb = load ptr, ptr @${adapter.global}`
          : `  %cb = getelementptr inbounds i8, ptr %ctx, i64 0`,
      `  %missing = icmp eq ptr %cb, null`,
      `  br i1 %missing, label %expired, label %ready`,
      `expired:`,
      `  call void @scr_trap(ptr ${adapter.callback.lifetime === "call" ? expired : released})`,
      `  unreachable`,
      `ready:`,
      ...emitter.pendingTestLines("%pending"),
      `  br i1 %pending, label %skip, label %invoke`,
      `skip:`,
      `  ret ${ffiCallbackDummyLl(cb)}`,
      `invoke:`,
    );
    // Validate every native pointer before allocating any copy-in value.
    // A later bad slot therefore cannot leak an earlier materialization.
    for (let i = 0; i < cb.params.length; i++) {
      const param = cb.params[i]!;
      if (param !== "cstring" && param !== "string" && param !== "bytes") continue;
      const invalid = `%invalid${i}`;
      defs.push(`  %null${i} = icmp eq ptr %a${i}, null`);
      if (param === "cstring") {
        defs.push(`  ${invalid} = or i1 %null${i}, false`);
      } else {
        defs.push(
          `  %nonempty${i} = icmp ne ${emitter.sizeType} %a${i}_len, 0`,
          `  ${invalid} = and i1 %null${i}, %nonempty${i}`,
        );
      }
      const message =
        param === "cstring"
          ? "scriptc: native callback passed a NULL cstring\n"
          : `scriptc: native callback passed a NULL ${param} span with nonzero length\n`;
      defs.push(
        `  br i1 ${invalid}, label %invalid_param${i}, label %param_ok${i}`,
        `invalid_param${i}:`,
        `  call void @scr_trap(ptr ${emitter.cstr(message)})`,
        `  unreachable`,
        `param_ok${i}:`,
      );
    }
    defs.push(
      `  %fnp = getelementptr inbounds %ScrClosure, ptr %cb, i64 0, i32 1`,
      `  %fn = load ptr, ptr %fnp`,
    );
    const scriptArgs: string[] = [];
    for (let i = 0; i < cb.params.length; i++) {
      const param = cb.params[i]!;
      if (isFfiContextParam(param)) continue;
      switch (param) {
        case "i64":
        case "u64":
        case "pointer": {
          const ty = ffiNativeTypeLl(param);
          emitter.declare(`declare ptr @scr_bigint_from_${param}(${ty})`);
          defs.push(`  %s${i} = call ptr @scr_bigint_from_${param}(${ty} %a${i})`);
          scriptArgs.push(`ptr %s${i}`);
          break;
        }
        case "f64":
          scriptArgs.push(`double %a${i}`);
          break;
        case "f32":
        case "i8":
        case "u16":
        case "i16": {
          const nativeTy = ffiNativeTypeLl(param);
          const op = param === "f32" ? "fpext" : param === "u16" ? "uitofp" : "sitofp";
          defs.push(`  %s${i} = ${op} ${nativeTy} %a${i} to double`);
          scriptArgs.push(`double %s${i}`);
          break;
        }
        case "bool":
          defs.push(`  %s${i} = icmp ne i8 %a${i}, 0`);
          scriptArgs.push(`i1 %s${i}`);
          break;
        case "u8":
          defs.push(`  %s${i} = uitofp i8 %a${i} to double`);
          scriptArgs.push(`double %s${i}`);
          break;
        case "u32":
          defs.push(`  %s${i} = uitofp i32 %a${i} to double`);
          scriptArgs.push(`double %s${i}`);
          break;
        case "i32":
          defs.push(`  %s${i} = sitofp i32 %a${i} to double`);
          scriptArgs.push(`double %s${i}`);
          break;
        case "cstring":
          emitter.declare(`declare ${emitter.sizeType} @strlen(ptr)`);
          emitter.declare(`declare ptr @scr_str_from_utf8_lossy(ptr, ${emitter.sizeType})`);
          defs.push(
            `  %len${i} = call ${emitter.sizeType} @strlen(ptr %a${i})`,
            `  %s${i} = call ptr @scr_str_from_utf8_lossy(ptr %a${i}, ${emitter.sizeType} %len${i})`,
          );
          scriptArgs.push(`ptr %s${i}`);
          break;
        case "string":
          emitter.declare(`declare ptr @scr_str_from_utf8_lossy(ptr, ${emitter.sizeType})`);
          defs.push(
            `  %s${i} = call ptr @scr_str_from_utf8_lossy(ptr %a${i}, ${emitter.sizeType} %a${i}_len)`,
          );
          scriptArgs.push(`ptr %s${i}`);
          break;
        case "bytes":
          emitter.declare(`declare ptr @scr_bytes_from_data(ptr, ${emitter.sizeType})`);
          defs.push(
            `  %s${i} = call ptr @scr_bytes_from_data(ptr %a${i}, ${emitter.sizeType} %a${i}_len)`,
          );
          scriptArgs.push(`ptr %s${i}`);
          break;
      }
    }
    const ft = ffiCallbackType(cb);
    const internalRet = emitter.llType(ft.ret);
    const callArgs = [`ptr %cb`, ...scriptArgs].join(", ");
    if (cb.lifetime === "retained") {
      emitter.declare(`declare ptr @scr_closure_retain_v(ptr)`);
      emitter.declare(`declare void @scr_closure_release_v(ptr)`);
      defs.push(`  %invoke_pin = call ptr @scr_closure_retain_v(ptr %cb)`);
    }
    // What the compiled callback left pending when it returned to native
    // code: inside a script-initiated FFI call this is the import site's to
    // raise (the pending check after that call), and scr_ffi_callback_settle
    // leaves it; at a host-invoked callback no compiled frame is left, so it
    // settles the exception as uncaught (report and exit, or the library's
    // trap sink) and the adapter gives native code its own dummy instead of
    // the callback's (null) result. See scr_ffi_queue.c.
    emitter.declare(`declare zeroext i1 @scr_ffi_callback_settle()`);
    const settle = `  %escaped = call zeroext i1 @scr_ffi_callback_settle()`;
    if (cb.returns === "void") {
      defs.push(
        `  call void %fn(${callArgs})`,
        ...(cb.lifetime === "retained"
          ? [`  call void @scr_closure_release_v(ptr %invoke_pin)`]
          : []),
        settle,
        `  ret void`,
        `}`,
        ``,
      );
      continue;
    }
    defs.push(`  %result = call ${internalRet} %fn(${callArgs})`);
    if (cb.lifetime === "retained") {
      defs.push(`  call void @scr_closure_release_v(ptr %invoke_pin)`);
    }
    // The callback returned a dummy of the script ABI when it threw; that
    // value is not the native result any conversion below could read, so a
    // settled exception takes the native dummy instead.
    defs.push(
      settle,
      `  br i1 %escaped, label %escaped_cb, label %sane_cb`,
      `escaped_cb:`,
      `  ret ${ffiCallbackDummyLl(cb)}`,
      `sane_cb:`,
    );
    switch (cb.returns) {
      case "i64":
      case "u64":
      case "pointer": {
        const ty = ffiNativeTypeLl(cb.returns);
        emitter.declare(`declare ${ty} @scr_bigint_to_${cb.returns}(ptr)`);
        emitter.declare(`declare void @scr_bigint_release(ptr)`);
        defs.push(
          `  %out = call ${ty} @scr_bigint_to_${cb.returns}(ptr %result)`,
          `  call void @scr_bigint_release(ptr %result)`,
          `  ret ${ty} %out`,
        );
        break;
      }
      case "f64":
        defs.push(`  ret double %result`);
        break;
      case "f32":
        defs.push(`  %out = fptrunc double %result to float`, `  ret float %out`);
        break;
      case "bool":
        defs.push(`  %out = zext i1 %result to i8`, `  ret i8 %out`);
        break;
      case "u8":
      case "i8":
      case "u16":
      case "i16":
      case "u32":
        emitter.declare(`declare double @scr_bit_ushr(double, double)`);
        defs.push(
          `  %coerced = call double @scr_bit_ushr(double %result, double ${f64Lit(0)})`,
          `  %wide = fptoui double %coerced to i32`,
        );
        if (cb.returns !== "u32") {
          const nativeTy = ffiNativeTypeLl(cb.returns);
          defs.push(`  %out = trunc i32 %wide to ${nativeTy}`, `  ret ${nativeTy} %out`);
        } else {
          defs.push(`  ret i32 %wide`);
        }
        break;
      case "i32":
        emitter.declare(`declare double @scr_bit_or(double, double)`);
        defs.push(
          `  %coerced = call double @scr_bit_or(double %result, double ${f64Lit(0)})`,
          `  %out = fptosi double %coerced to i32`,
          `  ret i32 %out`,
        );
        break;
    }
    defs.push(`}`, ``);
  }
  return { globals, defs };
}

export function emitParts(emitter: LlEmitter): TextPart[] {
  const parts: TextPart[] = [
    ...limitInlineReleases(
      emitter.targetOptions.noBodyFold
        ? emitter.emitModuleParts()
        : foldIdenticalBodies(emitter.emitModuleParts()),
      emitter.shapeHost.rcMode,
    ),
    ...emitter.disposeObserverGates(),
  ];
  if (!emitter.executableTls) return parts;
  // A worker executable's thread-locals all live in the executable's own
  // TLS block: the program's internal ones, and the runtime's external
  // ones, because the runtime is always linked statically into the
  // executable. So on ELF they can all use the local-exec model: LLVM's
  // default general-dynamic sequence (relaxed by the linker to `mov %fs:0`
  // plus an add), and even initial-exec (relaxed to `mov $offset` plus an
  // indexed access), become one %fs-relative operand LLVM can fold into
  // loads and compares. Darwin's thread-local variables have one model.
  const localexec = (text: string): string =>
    text
      .replace(
        /^(@[-$._A-Za-z0-9]+ = internal )thread_local global /gm,
        "$1thread_local(localexec) global ",
      )
      .replace(
        /^(@[-$._A-Za-z0-9]+ = external )thread_local global /gm,
        "$1thread_local(localexec) global ",
      );
  return parts.map((part) =>
    typeof part === "string" ? localexec(part) : bytesOfText(localexec(textOfPart(part))),
  );
}
