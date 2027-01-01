/* The loop optimizations' per-function state: counted loops, dense array
 * loops, byte windows and typed-array loop versioning, and the unaliased
 * local arrays they rely on. */
import { findUnaliasedLocalArrays } from "../../ir/array-length-stability.js";
import type { IrFunction, IrStmt } from "../../ir/ir.js";
import { everyStmtList } from "../../ir/traverse.js";
import { findInitializedByteLoopBindings } from "./byte-windows.js";
import type { DenseArrayLoop } from "./dense-array-loops.js";
import type { LlEmitter } from "./emitter.js";
import { defineModuleState } from "./emitter-state.js";
import type { ByteScanPlan } from "./byte-scan-loops.js";

/** The most IR nodes a function may have for its in-loop number-key
 * lookups to inline the hashed probe (emitNumberMapEntry). Each inlined
 * probe adds code to its function, and LLVM's passes over a large function
 * take longer for it; a small function's loop of lookups, such as a k-mer
 * count, gains the most from it. */
const MAX_INLINED_LOOKUP_NODES = 200;

/** Sets the loop state for `fn` at the start of its emission; `numericFn`
 * is `fn` with its initializer bindings (emitFunction). */
export function beginFunctionLoops(
  emitter: LlEmitter,
  fn: IrFunction,
  numericFn: IrFunction,
): void {
  const loops = LOOPS.of(emitter);
  loops.unaliasedArrays = findUnaliasedLocalArrays(fn);
  loops.countedLoopsEnabled = emitter.debug === null && !fn.async && !fn.generator;
  // A buffer can shrink while a loop runs in a program that resizes, grows
  // or detaches one (IrModule.bytesHeadersMutable): a window's or a
  // version's guard, read before the loop, would not bound its body.
  const mutableHeaders = emitter.mod.bytesHeadersMutable === true;
  loops.byteWindowsEnabled = loops.countedLoopsEnabled && !mutableHeaders;
  loops.plainLoops = fn.plainLoops === true;
  loops.bytesLoopVersionsEnabled =
    loops.countedLoopsEnabled && !loops.plainLoops && !mutableHeaders;
  loops.bytesLoopEntries = null;
  loops.bytesLoopFunction = fn;
  loops.denseLoopsEnabled = loops.countedLoopsEnabled && !loops.plainLoops;
  loops.denseLoop = null;
  loops.denseLoopEntries =
    loops.denseLoopsEnabled &&
    numericFn.locals.some(
      (l) => l.type.kind === "array" || l.type.kind === "record" || l.type.kind === "object",
    )
      ? findInitializedByteLoopBindings(fn)
      : new Map();
  loops.byteWindowEntries =
    loops.byteWindowsEnabled && numericFn.locals.some((l) => l.type.kind === "bytes")
      ? findInitializedByteLoopBindings(fn)
      : new Map();
  loops.inlinedLookups = fewNodes(fn.body, MAX_INLINED_LOOKUP_NODES);
}

/** Whether `body` has at most `max` statements and expressions. */
function fewNodes(body: IrStmt[], max: number): boolean {
  let count = 0;
  const visit = (): boolean => ++count <= max;
  everyStmtList(body, { expr: visit, stmt: visit });
  return count <= max;
}

/** The state LOOPS holds on each emitter. */
export interface LoopState {
  /** Local arrays of the current function that no other binding can hold
   * (ir/array-length-stability.ts). */
  unaliasedArrays: ReadonlySet<string>;
  /** Dense array loops (dense-array-loops.ts) run in this function. */
  denseLoopsEnabled: boolean;
  denseLoopEntries: ReturnType<typeof findInitializedByteLoopBindings>;
  /** The fast copy of a dense array loop being emitted. */
  denseLoop: DenseArrayLoop | null;
  countedLoopsEnabled: boolean;
  byteWindowsEnabled: boolean;
  byteWindowEntries: ReturnType<typeof findInitializedByteLoopBindings>;
  /** Typed-array loop versioning (bytes-loop-versions.ts) for the current
   * function: off in debug and suspending functions, in a function that
   * emits each loop once and inside a copy. */
  bytesLoopVersionsEnabled: boolean;
  /** The current function emits each loop once (IrFunction.plainLoops). */
  plainLoops: boolean;
  /** Loops being versioned around the statement being emitted: a loop is
   * never versioned inside its own copies, and versions nest boundedly. */
  readonly bytesLoopVersioning: Set<IrStmt>;
  bytesLoopEntries: ReturnType<typeof findInitializedByteLoopBindings> | null;
  bytesLoopFunction: IrFunction | null;
  /** Counted loops whose integer-form safety test an enclosing version
   * guard already passed. */
  readonly provenCountedGuards: Set<IrStmt>;
  /** Number-key lookups in this function's loops inline the hashed probe:
   * the function has at most MAX_INLINED_LOOKUP_NODES nodes. */
  inlinedLookups: boolean;
  /** The byte scan a versioned copy emits before its scalar loop
   * (byte-scan-loops.ts): the plan, the loop it belongs to, the UTF-16
   * units pointer a units copy reads (null in the inline-bytes copy), and
   * the receiver's element count, which caps the vector chunks. */
  byteScan: {
    loop: IrStmt;
    plan: ByteScanPlan;
    units: string | null;
    bound: string | null;
  } | null;
}

export const LOOPS = defineModuleState<LoopState>(() => ({
  unaliasedArrays: new Set(),
  denseLoopsEnabled: false,
  denseLoopEntries: new Map(),
  denseLoop: null,
  countedLoopsEnabled: false,
  byteWindowsEnabled: true,
  byteWindowEntries: new Map(),
  bytesLoopVersionsEnabled: false,
  plainLoops: false,
  bytesLoopVersioning: new Set<IrStmt>(),
  bytesLoopEntries: null,
  bytesLoopFunction: null,
  provenCountedGuards: new Set<IrStmt>(),
  inlinedLookups: false,
  byteScan: null,
}));
