/* The node:events EventEmitter lowering (the spoke-module pattern, like
 * lower-server.ts): every EMITTER_API_MEMBERS method call on a receiver
 * whose class roots at %EventEmitter lands here, from
 * lowerObjectMethodCall.
 *
 * THE TYPING STANCE. Node types EventEmitter untyped — `emit(name,
 * ...args: any[])`, listeners `(...args: any[]) => void` — which has no
 * static lowering. Literal names use per-event monomorphization: each
 * name gets ONE argument tuple, unified across the whole program (a
 * pre-pass scans every emit site's argument types
 * and every registered listener's annotated parameter types). Emit sites
 * must supply exactly the tuple; listeners may declare any PREFIX of it
 * (Node calls listeners with all arguments; extra parameters would read
 * undefined and have no honest type). The table is program-global, not
 * per-class: every emitter class shares the %EventEmitter root and
 * upcasts alias freely, so per-class tables would be unsound. The JS
 * lane's unannotated listeners (checker `any` — dyn) do not fence: they
 * register through the checked-dynamic boundary (lowerDynListenerCall —
 * emit arguments box to dyn, JS-exact arity, the original kept as the
 * registry entry's identity). Computed string names with a provable
 * constant prefix or suffix use a checked-dynamic callback and exact-arity
 * argument vector instead. The pattern must exclude internal error, meta,
 * and stream events; literal names it may reach take the same path. The
 * same vector handles varying or inference-unknown JavaScript emit tuples
 * when every known listener accepts checked-dynamic parameters or no
 * parameters. Typed listener constraints keep the fixed-tuple refusal.
 * Unrestricted names on plain emitters take the checked-dynamic receiver's
 * bridge. The remaining cases are fenced:
 * unrestricted names on streams, symbol names, conflicting literal tuples,
 * the meta-events' listener-function argument for typed listeners (meta
 * listeners take at most the event name; a listener registered through a
 * checked-dynamic value receives both the affected name — the symbol
 * itself for a symbol-keyed event — and the listener value, as Node passes
 * them), and
 * listeners()/rawListeners() of an event with any dynamic
 * registration, or, once the program registers a listener under an
 * unrestricted name, of an event that literal names register with typed
 * listeners (the bucket has no one honest element type).
 *
 * Two special names: 'error' is forced to the one-%Error tuple (emit
 * routes through emitter.emitError — no listener means the payload
 * THROWS, Node's contract — and subclass payloads upcast to the root);
 * 'newListener'/'removeListener' are forced to the one-string tuple (the
 * runtime emits them internally with the affected event's name).
 *
 * One member is overridable: `emit`, in the forwarding shape — see the
 * emit-overrides block at the bottom of this file (per-event
 * monomorphization of the override body, dispatch on the dynamic class,
 * super.emit as the prototype chain). */
import { keyedHelperName } from "./stable-names.js";
import { checkKeypressListener } from "./builtins/readline.js";
import * as ts from "../ts7/adapter.js";
import { withoutParenthesesTypeWrappers } from "../outer-expressions.js";
import type { Lowerer } from "./lowerer.js";
import { dynFallbackType, newFnCtx } from "./lowerer.js";
import {
  findMethodOn,
  isSubclassOf,
  pendingLocalOnOverrideBelow,
  type ClassInfo,
} from "./lower-classes.js";
import { isJsSourceFile, locOf } from "../program.js";
import { bodyReadsArguments } from "../arguments-usage.js";
import { nullishExprUnitOf } from "./binding-analysis.js";
import { isPureReference } from "./effect-free.js";
import { functionUsesThis } from "./cjs-exports-object.js";
import { isThisParameter } from "./call-signatures.js";
import {
  arrayOf,
  BOOL,
  canBoxFuncIntoDyn,
  canConvertToDyn,
  canDynCheckTo,
  isDynTypedRefType,
  DYN,
  F64,
  type IrExpr,
  type IrFunction,
  type IrLocal,
  type IrParam,
  type IrStmt,
  type IrType,
  isUnitType,
  NULL_T,
  STRING,
  SYMBOL_T,
  type SrcLoc,
  UNDEFINED_T,
  typeEquals,
  typeKey,
  VOID,
} from "../../ir/ir.js";
import { STREAM_FORCED_EVENT_NAMES, streamForcedTuple, streamSidesOf } from "./lower-stream.js";
import { boolLit, dynUndefinedExpr, numLit, strLit, varRef } from "../../ir/build.js";
import { tryLowerExpression } from "./expressions/try-lower-expression.js";
import { lowerAddAbortListener } from "./builtin-calls.js";
import { requestGeneralStreamSurface } from "./general-streams.js";
import { nodeStreamInterfaceSide } from "./dyn-streams.js";

/** True when the class descends from (or is) the runtime emitter. */
export function emitterRooted(lowerer: Lowerer, info: ClassInfo | undefined | null): boolean {
  for (let c: ClassInfo | null = info ?? null; c; c = c.base) {
    if (c.builtinEmitter) return true;
  }
  return false;
}

const REGISTER_MEMBERS: ReadonlySet<string> = new Set([
  "on",
  "addListener",
  "once",
  "prependListener",
  "prependOnceListener",
]);

const META_EVENTS: ReadonlySet<string> = new Set(["newListener", "removeListener"]);

export interface EventSig {
  /** The unified argument tuple, positions in emit order. */
  tuple: IrType[];
  /** True once ANY emit site pinned the arity/types (listeners may then
   * only prefix it; without one, the longest listener defines the tuple). */
  fromEmit: boolean;
  /** A human-readable conflict, reported at every touching site. */
  conflict: string | null;
  /** True when ANY registration site's listener is dyn-flavored (a
   * checked-dynamic value, or a function whose parameters include dyn —
   * the JS lane's unannotated listeners). Such listeners register through
   * a dyn-converting adapter; they impose no tuple constraint (a dyn
   * parameter takes anything, including undefined beyond the tuple), and
   * the event's runtime bucket may hold originals of MIXED signatures —
   * so listeners()/rawListeners() have no one honest element type. */
  dynListener: boolean;
  /** At least one literal-name registration exists for this event. */
  hasListener: boolean;
  /** JS emits may have varying arity/types or inference-only payloads. */
  jsEmit?: true;
  unmappedEmit?: true;
  /** A listener with any concrete parameter still needs the fixed ABI. */
  typedListener?: true;
  /** listeners(), rawListeners() or events.getEventListeners() reads the
   * event's listener array. With a dyn-flavored listener present, every
   * registration of the event goes through the dyn adapter, so the array
   * holds checked-dynamic function values (listenerArrayIsDyn). */
  listenersRead?: true;
  /** ('error' only) An emit passes a payload that is not statically an
   * Error, which typed listeners of 'error' and errorMonitor receive as a
   * checked-dynamic value. */
  valueEmit?: true;
}

/** Whether `t` is an instance type of the Error hierarchy. */
function rootsAtError(lowerer: Lowerer, t: IrType | null): boolean {
  if (t?.kind !== "object") return false;
  for (let c: ClassInfo | null = lowerer.classes.get(t.className) ?? null; c; c = c.base) {
    if (c.def.name === "%Error") return true;
  }
  return false;
}

/** Whether the scan recorded a dyn-flavored 'newListener' or 'removeListener'
 * listener. Then every listener registers through the adapter, typed meta
 * listeners included, so each entry has a function value to pass. */
function hasDynMetaListener(table: Map<string, EventSig>): boolean {
  return [...META_EVENTS].some((meta) => table.get(meta)?.dynListener === true);
}

/** Whether a typed listener of `name` registers through the dyn adapter, so
 * its entry holds a checked-dynamic function value: a dyn-flavored
 * 'newListener' or 'removeListener' listener receives every added or
 * removed listener as one, and a read listener array beside dyn-flavored
 * listeners holds them. Listeners of 'error' and errorMonitor do when an
 * emit passes a payload that is not an Error: the adapter's checked
 * conversion admits it or throws a TypeError. */
function registersAsDyn(lowerer: Lowerer, name: string, streamForced: boolean): boolean {
  const table = emitterEvents(lowerer);
  if (hasDynMetaListener(table)) return true;
  if ((name === "error" || name === ERROR_MONITOR_EVENT) && table.get("error")?.valueEmit === true)
    return true;
  const sig = streamForced ? undefined : table.get(name);
  return sig?.dynListener === true && sig.listenersRead === true;
}

/** Whether the event's listener array is read as checked-dynamic values:
 * its registrations all hold a checked-dynamic function value (flexible
 * and computed-name events, or a dyn-flavored listener beside a read of
 * the array). */
function listenerArrayIsDyn(lowerer: Lowerer, name: string, sig: EventSig | undefined): boolean {
  return (
    (sig?.dynListener === true && sig.listenersRead === true) ||
    flexibleJsEvent(name, sig) ||
    computedPatterns(lowerer).some(
      (pattern) => pattern.listener && patternMatchesName(pattern, name),
    )
  );
}

function flexibleJsEvent(name: string, sig: EventSig | undefined): boolean {
  // A stream may be upcast to EventEmitter. Its runtime-emitted payloads
  // keep their fixed ABI even when the static receiver looks ordinary.
  return (
    !STREAM_FORCED_EVENT_NAMES.has(name) &&
    sig?.jsEmit === true &&
    sig.typedListener !== true &&
    (sig.unmappedEmit === true || sig.conflict !== null)
  );
}

/** A readable stream's chunk event: the stream emits it through its own
 * three-slot payload path (bytes, string, or an object-mode value), which
 * has no checked-dynamic form for a typed listener but boxes the chunk
 * itself for a listener registered through a value. 'keypress' is not one:
 * it is emitted as two checked-dynamic values, so its forced tuple boxes. */
function streamChunkEvent(sides: "r" | "w" | "rw" | null, event: string): boolean {
  return (sides === "r" || sides === "rw") && event === "data";
}

export interface ComputedEventPattern {
  prefix: string;
  suffix: string;
  listener: boolean;
}

function scannedEmitterInfo(lowerer: Lowerer, receiver: IrType | null): ClassInfo | null {
  if (!receiver) return null;
  let className: string;
  if (receiver.kind === "object") {
    className = receiver.className;
  } else if (receiver.kind === "union") {
    const arms = lowerer.unions.get(receiver.unionId)?.arms ?? [];
    const objects = arms.filter((arm): boolean => arm.kind === "object");
    const object = objects[0];
    if (
      objects.length !== 1 ||
      object?.kind !== "object" ||
      !arms.every((arm) => arm.kind === "object" || isUnitType(arm))
    )
      return null;
    className = object.className;
  } else {
    return null;
  }
  const info = lowerer.classes.get(className) ?? null;
  return emitterRooted(lowerer, info) ? info : null;
}

function computedPatternOverlapsReserved(pattern: ComputedEventPattern): boolean {
  return (
    ["error", "newListener", "removeListener"].some((name) => patternMatchesName(pattern, name)) ||
    [...STREAM_FORCED_EVENT_NAMES].some((name) => patternMatchesName(pattern, name))
  );
}

/** The program-wide event-signature table, built lazily on the first
 * emitter lowering (class shapes are collected before any body lowers, so
 * receiver classes resolve). The scan is DIAGNOSTIC-FREE: unmappable
 * types and non-literal names are simply not candidates — the touching
 * sites speak for themselves when they lower. */
function emitterEvents(lowerer: Lowerer): Map<string, EventSig> {
  if (lowerer.emitterEventTable) return lowerer.emitterEventTable;
  const table = new Map<string, EventSig>();
  const computedPatterns: ComputedEventPattern[] = [];
  let anyNameListener = false;
  const sigOf = (name: string): EventSig => {
    let sig = table.get(name);
    if (!sig)
      table.set(
        name,
        (sig = {
          tuple: [],
          fromEmit: false,
          conflict: null,
          dynListener: false,
          hasListener: false,
        }),
      );
    return sig;
  };
  // The forced tuples (see the header comment); errorMonitor listeners
  // receive the 'error' payload.
  for (const name of ["error", ERROR_MONITOR_EVENT]) {
    table.set(name, {
      tuple: [{ kind: "object", className: "%Error" }],
      fromEmit: true,
      conflict: null,
      dynListener: false,
      hasListener: false,
    });
  }
  table.set("newListener", {
    tuple: [STRING],
    fromEmit: true,
    conflict: null,
    dynListener: false,
    hasListener: false,
  });
  table.set("removeListener", {
    tuple: [STRING],
    fromEmit: true,
    conflict: null,
    dynListener: false,
    hasListener: false,
  });

  const fmt = (t: IrType): string => lowerer.fmt(t);
  const mergeEmit = (name: string, args: (IrType | null)[], js: boolean): void => {
    const sig = sigOf(name);
    if (js) sig.jsEmit = true;
    if (args.some((a) => a === null)) {
      sig.unmappedEmit = true;
      return; // a flexible site's lowered values must still convert to dyn
    }
    const tuple = args as IrType[];
    if (sig.conflict) return;
    if (!sig.fromEmit) {
      // Listener prefixes seen so far must fit under this tuple.
      if (sig.tuple.length > tuple.length) {
        sig.conflict = `a listener declares ${sig.tuple.length} parameters but an emit supplies ${tuple.length} arguments`;
        return;
      }
      for (let i = 0; i < sig.tuple.length; i++) {
        if (!typeEquals(sig.tuple[i]!, tuple[i]!)) {
          sig.conflict = `position ${i} is '${fmt(sig.tuple[i]!)}' at one site and '${fmt(tuple[i]!)}' at another`;
          return;
        }
      }
      sig.tuple = tuple;
      sig.fromEmit = true;
      return;
    }
    if (sig.tuple.length !== tuple.length) {
      sig.conflict = `emit sites supply ${sig.tuple.length} and ${tuple.length} arguments`;
      return;
    }
    for (let i = 0; i < tuple.length; i++) {
      if (!typeEquals(sig.tuple[i]!, tuple[i]!)) {
        sig.conflict = `position ${i} is '${fmt(sig.tuple[i]!)}' at one site and '${fmt(tuple[i]!)}' at another`;
        return;
      }
    }
  };
  const mergeListener = (name: string, params: (IrType | null)[]): void => {
    if (params.some((p) => p === null)) return;
    const prefix = params as IrType[];
    const sig = sigOf(name);
    sig.hasListener = true;
    if (sig.conflict) return;
    if (sig.fromEmit) {
      if (prefix.length > sig.tuple.length) {
        sig.conflict = `a listener declares ${prefix.length} parameters but emits supply ${sig.tuple.length} arguments`;
        return;
      }
    } else if (prefix.length > sig.tuple.length) {
      // The longest listener extends the provisional tuple.
      for (let i = 0; i < sig.tuple.length; i++) {
        if (!typeEquals(sig.tuple[i]!, prefix[i]!)) {
          sig.conflict = `position ${i} is '${fmt(sig.tuple[i]!)}' at one site and '${fmt(prefix[i]!)}' at another`;
          return;
        }
      }
      sig.tuple = prefix;
      return;
    }
    for (let i = 0; i < prefix.length; i++) {
      if (!typeEquals(sig.tuple[i]!, prefix[i]!)) {
        sig.conflict = `position ${i} is '${fmt(sig.tuple[i]!)}' at one site and '${fmt(prefix[i]!)}' at another`;
        return;
      }
    }
  };

  // Events whose listener array is read; applied to the table after the
  // walk, so a read alone adds no entry.
  const listenersRead = new Set<string>();
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    const walk = (node: ts.Node): void => {
      ts.forEachChild(node, walk);
      if (!ts.isCallExpression(node)) return;
      const callee = node.expression;
      if (
        (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) &&
        (ts.isIdentifier(callee) ? callee : callee.name).text === "getEventListeners" &&
        node.arguments.nodes.length === 2
      ) {
        const key = scannedEventKey(lowerer, node.arguments.nodes[1]!);
        if (key !== null && key !== ERROR_MONITOR_EVENT) listenersRead.add(key);
        return;
      }
      // events.once(emitter, name) and events.on(emitter, name) register a
      // listener under the name they receive, whichever import binding names
      // them (the builtin provenance resolves an alias). A literal name joins
      // the table like any other registration; a computed name's pattern is
      // what lets a literal or patterned emit of a name it admits lower
      // through the checked-dynamic argument vector; an unrestricted name
      // may register for any string event, exactly as emitter.on under one
      // does.
      if (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) {
        if (node.arguments.nodes.length >= 2) {
          try {
            // A property access names its member outright; an identifier may
            // be an alias of any exported member, so only its provenance says
            // which one it is.
            const builtin = !ts.isIdentifier(callee)
              ? callee.name.text === "once" || callee.name.text === "on"
                ? lowerer.builtinMemberOf(callee)
                : null
              : lowerer.builtinImportOf(callee);
            if (
              builtin?.module === "events" &&
              (builtin.member === "once" || builtin.member === "on")
            ) {
              const [recvNode, nameNode] = node.arguments.nodes;
              const info = scannedEmitterInfo(
                lowerer,
                lowerer.mapTypeOf(lowerer.typeOf(recvNode!)),
              );
              if (info && streamSidesOf(lowerer, info) === null) {
                const literal = scannedEventKey(lowerer, nameNode!);
                if (literal !== null) {
                  sigOf(literal).hasListener = true;
                } else {
                  const pattern = computedEventPatternOf(lowerer, nameNode!);
                  if (pattern) {
                    if (!computedPatternOverlapsReserved(pattern))
                      computedPatterns.push({ ...pattern, listener: true });
                  } else {
                    anyNameListener = true;
                  }
                }
              }
              return;
            }
          } catch {
            /* checker trouble is the lowering's business, not the scan's */
          }
        }
      }
      if (!ts.isPropertyAccessExpression(callee)) return;
      let member = callee.name.text;
      let recvNode = callee.expression;
      let callArgs = node.arguments.nodes;
      // `R.<method>.call(thisArg, ...args)` runs the method on thisArg
      // (lowerEmitterMethodValueCall in lower-calls.ts).
      if (
        member === "call" &&
        ts.isPropertyAccessExpression(callee.expression) &&
        callArgs.length > 0
      ) {
        member = callee.expression.name.text;
        recvNode = callArgs[0]!;
        callArgs = callArgs.slice(1);
      }
      if (member === "listeners" || member === "rawListeners") {
        const arg = callArgs[0];
        try {
          if (!arg || !scannedEmitterInfo(lowerer, lowerer.mapTypeOf(lowerer.typeOf(recvNode))))
            return;
        } catch {
          return;
        }
        const key = scannedEventKey(lowerer, arg);
        if (key !== null && key !== ERROR_MONITOR_EVENT) listenersRead.add(key);
        return;
      }
      const isEmit = member === "emit";
      if (!isEmit && !REGISTER_MEMBERS.has(member)) return;
      const arg0 = callArgs[0];
      if (!arg0) return;
      let recvT: IrType | null = null;
      try {
        recvT = lowerer.mapTypeOf(lowerer.typeOf(recvNode));
      } catch {
        return; // checker trouble is the lowering's business, not the scan's
      }
      const info = scannedEmitterInfo(lowerer, recvT);
      if (!info) return;
      const literal = scannedEventKey(lowerer, arg0);
      if (literal === null) {
        const pattern = computedEventPatternOf(lowerer, arg0);
        if (
          pattern &&
          streamSidesOf(lowerer, info) === null &&
          !computedPatternOverlapsReserved(pattern)
        ) {
          computedPatterns.push({ ...pattern, listener: !isEmit });
        }
        // A listener under an unrestricted name may receive any event
        // (lowerFlexListenerCall's any-name path).
        if (!pattern && !isEmit && streamSidesOf(lowerer, info) === null) anyNameListener = true;
        return;
      }
      const name = literal;
      if (META_EVENTS.has(name) && !isEmit && callArgs[1]) {
        // A dyn-flavored meta listener receives each added or removed
        // listener as a checked-dynamic function value. The scan cannot
        // lower the listener as dynListenerFlavor does, so it counts every
        // listener that is not statically a typed function: a factory's
        // result (a wrapper whose runtime value is checked-dynamic), a
        // JavaScript function without parameters, and the dyn-flavored
        // forms. Counting one too many only routes more registrations
        // through the adapter.
        const cbNode = callArgs[1];
        let typed = false;
        try {
          const cbCt = lowerer.typeOf(cbNode);
          const cbT = lowerer.mapTypeOf(cbCt) ?? dynFallbackType(lowerer, cbNode, cbCt);
          typed =
            cbT?.kind === "func" &&
            !ts.isCallExpression(withoutParenthesesTypeWrappers(cbNode)) &&
            !(cbT.params.length === 0 && isJsSourceFile(sf)) &&
            !cbT.params.some((p) => p.kind === "dyn") &&
            !takesEveryArgument(cbT) &&
            !readsArgumentsPack(lowerer, cbNode);
        } catch {
          typed = false;
        }
        if (!typed) table.get(name)!.dynListener = true;
        return;
      }
      if (isEmit && name === "error") {
        try {
          const payload = callArgs.slice(1);
          if (
            payload.length !== 1 ||
            !rootsAtError(lowerer, lowerer.mapTypeOf(lowerer.typeOf(payload[0]!)))
          ) {
            table.get("error")!.valueEmit = true;
          }
        } catch {
          table.get("error")!.valueEmit = true;
        }
        return;
      }
      if (META_EVENTS.has(name) || name === "error" || name === ERROR_MONITOR_EVENT) return; // forced tuples
      // Stream receivers' runtime-emitted events carry PER-BASE forced
      // tuples (lower-stream.ts) — their sites never join the program-
      // global table, so a stream's 'data' cannot collide with a user
      // event named 'data' on a plain emitter.
      if (streamForcedTuple(lowerer, info, name) !== null) return;
      try {
        if (isEmit) {
          mergeEmit(
            name,
            callArgs.slice(1).map((a) => lowerer.mapTypeOf(lowerer.typeOf(a))),
            isJsSourceFile(sf),
          );
        } else if (callArgs[1]) {
          const cbCt = lowerer.typeOf(callArgs[1]);
          const cbT = lowerer.mapTypeOf(cbCt) ?? dynFallbackType(lowerer, callArgs[1], cbCt);
          const pack = readsArgumentsPack(lowerer, callArgs[1]);
          // A TypeScript listener with no parameters is typed too: it
          // registers without the adapter, so an untyped emit reaches it
          // only through the event's fixed ABI. A JavaScript function
          // without parameters can still read `arguments`.
          // A variadic function (a rest parameter, `arguments`) takes
          // every argument the event carries, however many it names: it is
          // called through the adapter with the event's whole tuple.
          const variadic = cbT?.kind === "func" && takesEveryArgument(cbT);
          if (
            !pack &&
            !variadic &&
            cbT?.kind !== "dyn" &&
            (cbT?.kind !== "func" ||
              (cbT.params.length === 0 && !isJsSourceFile(sf)) ||
              cbT.params.some((p) => p.kind !== "dyn"))
          ) {
            sigOf(name).typedListener = true;
          }
          // Dyn-flavored listeners (a checked-dynamic value, or a func
          // with dyn parameters — the JS lane) register through the
          // adapter and constrain nothing: a dyn parameter accepts any
          // tuple position, and positions past the tuple read the boxed
          // undefined (exactly JS's extra-parameter semantics).
          if (
            cbT?.kind === "dyn" ||
            (cbT?.kind === "func" && cbT.params.some((p) => p.kind === "dyn")) ||
            variadic ||
            pack
          ) {
            const sig = sigOf(name);
            sig.hasListener = true;
            sig.dynListener = true;
          } else if (cbT?.kind === "func") {
            mergeListener(name, cbT.params);
          }
        }
      } catch {
        /* not a candidate */
      }
    };
    walk(sf);
  }
  for (const name of listenersRead) {
    const sig = table.get(name);
    if (sig) sig.listenersRead = true;
  }
  lowerer.emitterEventTable = table;
  lowerer.emitterComputedPatterns = computedPatterns;
  lowerer.emitterAnyNameListener = anyNameListener;
  return table;
}

function computedPatterns(lowerer: Lowerer): ComputedEventPattern[] {
  emitterEvents(lowerer);
  return lowerer.emitterComputedPatterns;
}

function computedPatternsOverlap(left: ComputedEventPattern, right: ComputedEventPattern): boolean {
  return (
    (left.prefix.startsWith(right.prefix) || right.prefix.startsWith(left.prefix)) &&
    (left.suffix.endsWith(right.suffix) || right.suffix.endsWith(left.suffix))
  );
}

/** The compile-time key of `events.errorMonitor`. Node keys it by a
 * symbol, so no string event name may share it: literal names are keyed
 * through literalEventKey, which never yields this key, and the runtime
 * receives the emitter.errorMonitor key object (matched by identity)
 * instead of any string. */
export const ERROR_MONITOR_EVENT = "\u0000events.errorMonitor";

/** A string event name's compile-time key: the name itself, with one more
 * leading NUL when it already starts with one, so a key of one NUL and
 * then a non-NUL (ERROR_MONITOR_EVENT) belongs to no string. */
function literalEventKey(name: string): string {
  return name.startsWith("\u0000") ? `\u0000${name}` : name;
}

/** The event name's own VALUE for the leak warning, when it is not the
 * registry key: Node keys the listener table with `String(name)` but the
 * warning carries the argument as given, so `on(null)` warns with
 * `type: null` and `on(5)` with `type: 5`. A literal's static type holds
 * the value, so no expression runs twice, and a string name needs nothing
 * (the key is the name) and keeps the plain registration. */
function literalNameValue(lowerer: Lowerer, arg: ts.Expression, loc: SrcLoc): IrExpr | null {
  const unit = nullishExprUnitOf(lowerer, arg);
  if (unit !== null) {
    const value: IrExpr = {
      kind: "unitLit",
      unit,
      type: unit === "null" ? NULL_T : UNDEFINED_T,
      loc,
    };
    return lowerer.coerceToExpected(value, DYN);
  }
  const expression = withoutParenthesesTypeWrappers(arg);
  if (
    expression.kind === ts.SyntaxKind.TrueKeyword ||
    expression.kind === ts.SyntaxKind.FalseKeyword
  ) {
    const value = boolLit(expression.kind === ts.SyntaxKind.TrueKeyword, loc);
    return lowerer.coerceToExpected(value, DYN);
  }
  const t = lowerer.typeOf(arg);
  if (t.isNumberLiteralType()) return lowerer.coerceToExpected(numLit(t.value, loc), DYN);
  return null;
}

/** The string name of a key that is not ERROR_MONITOR_EVENT. */
function eventKeyName(key: string): string {
  return key.startsWith("\u0000") ? key.slice(1) : key;
}

/** The runtime event-name argument for a compile-time key. */
function eventNameExpr(key: string, loc: SrcLoc): IrExpr {
  if (key === ERROR_MONITOR_EVENT) {
    return { kind: "libCall", fn: "emitter.errorMonitor", args: [], type: STRING, loc };
  }
  return strLit(eventKeyName(key), loc);
}

/** `EventEmitter.captureRejectionSymbol` / `events.captureRejectionSymbol`:
 * Node's `Symbol.for('nodejs.rejection')`, the key of an emitter's
 * rejection handler. The registry interns it per key, so every read is the
 * same symbol, as Node's module property is. */
export function captureRejectionSymbolValue(loc: SrcLoc): IrExpr {
  return {
    kind: "libCall",
    fn: "sym.for",
    args: [strLit("nodejs.rejection", loc)],
    type: SYMBOL_T,
    loc,
  };
}

/** `errorMonitor` / `EventEmitter.errorMonitor` / `events.errorMonitor`:
 * the events module's unique symbol, by declaration provenance. */
function isErrorMonitorRef(lowerer: Lowerer, arg: ts.Expression): boolean {
  const isMonitorType = (t: ts.Type): boolean => {
    if (!(t.flags & ts.TypeFlags.UniqueESSymbol)) return false;
    const symbol = t.getSymbol();
    return (
      symbol !== undefined &&
      ts.symbolName(symbol) === "errorMonitor" &&
      lowerer.isStdlibSymbol(symbol)
    );
  };
  // The unique symbol TYPE names its declaration through any alias.
  if (isMonitorType(lowerer.typeOf(arg))) return true;
  // A const destructuring (`const { errorMonitor } = events`) widens the
  // binding's type in JavaScript; its source property still names it.
  if (!ts.isIdentifier(arg)) return false;
  const symbol = lowerer.resolveValueSymbol(arg);
  const declaration = symbol ? symbol.valueDeclaration : undefined;
  if (!declaration || !ts.isBindingElement(declaration)) return false;
  const pattern = declaration.parent;
  const variable = pattern?.parent;
  if (
    !pattern ||
    !variable ||
    !ts.isObjectBindingPattern(pattern) ||
    !ts.isVariableDeclaration(variable) ||
    !variable.initializer ||
    !(ts.getCombinedNodeFlags(variable) & ts.NodeFlags.Const)
  )
    return false;
  const key = declaration.propertyName ?? declaration.name;
  if (!ts.isIdentifier(key)) return false;
  const property = lowerer.checker.getPropertyOfType(
    lowerer.typeOf(variable.initializer),
    key.text,
  );
  return property !== undefined && isMonitorType(lowerer.checker.getTypeOfSymbol(property));
}

/** A name expression whose evaluation has no effects: a string or number
 * literal, a `null`, `true` or `false` keyword, a binding read, or a stored
 * field or record entry read. A call or an accessor lowers as a run-time
 * name so its effects still run. */
function staticNameExpr(lowerer: Lowerer, arg: ts.Expression): boolean {
  const expression = withoutParenthesesTypeWrappers(arg);
  if (
    ts.isStringLiteral(expression) ||
    ts.isNoSubstitutionTemplateLiteral(expression) ||
    ts.isNumericLiteral(expression) ||
    expression.kind === ts.SyntaxKind.NullKeyword ||
    expression.kind === ts.SyntaxKind.TrueKeyword ||
    expression.kind === ts.SyntaxKind.FalseKeyword
  ) {
    return true;
  }
  return isPureReference(lowerer, expression) || staticStdlibRead(lowerer, expression);
}

/** A read of a standard library field (`events.errorMonitor`,
 * `EventEmitter.errorMonitor`): a plain member of the standard library's
 * declaration, so it runs no program code. */
function staticStdlibRead(lowerer: Lowerer, node: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return false;
  if (!isPureReference(lowerer, node.expression)) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(node.name);
  return (
    symbol !== undefined &&
    lowerer.isStdlibSymbol(symbol) &&
    (symbol.flags &
      (ts.SymbolFlags.GetAccessor | ts.SymbolFlags.SetAccessor | ts.SymbolFlags.Method)) ===
      0
  );
}

/** A compile-time event key (literalEventKey): a string-literal TYPE
 * (const bindings and literal unions of one member count — the
 * staticHeaderKeyOf stance) or the errorMonitor symbol, read without
 * effects. A number-literal type read without effects and a `null`,
 * `undefined`, `true` or `false` literal name the string Node's listener
 * table keys them by, the property key `String(name)`: `on(123, fn)`
 * registers under '123'. */
function literalEventName(lowerer: Lowerer, arg: ts.Expression): string | null {
  const staticName = staticNameExpr(lowerer, arg);
  if (staticName && isErrorMonitorRef(lowerer, arg)) return ERROR_MONITOR_EVENT;
  if (staticName) {
    const t = lowerer.typeOf(arg);
    if (t.isStringLiteralType()) return literalEventKey(t.value);
    if (t.isNumberLiteralType()) return literalEventKey(String(t.value));
  }
  const unit = nullishExprUnitOf(lowerer, arg);
  if (unit !== null) return unit;
  let expression = arg;
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  if (expression.kind === ts.SyntaxKind.TrueKeyword) return "true";
  if (expression.kind === ts.SyntaxKind.FalseKeyword) return "false";
  return null;
}

/** A symbol event name as its registry key: Node's listener table is keyed
 * by property keys, so the symbol itself is the key and matches by
 * identity. */
function symbolNameExpr(value: IrExpr): IrExpr {
  return { kind: "libCall", fn: "emitter.symName", args: [value], type: STRING, loc: value.loc };
}

/** An untyped event name as its registry key: a symbol keeps its identity,
 * every other value is the property key `String(name)` gives it. */
function dynNameExpr(value: IrExpr): IrExpr {
  return { kind: "libCall", fn: "emitter.nameDyn", args: [value], type: STRING, loc: value.loc };
}

/** An event-name argument as the key Node's listener table uses: a
 * compile-time key, a string, or a symbol converted by identity (Node keys
 * the table by the symbol itself). A number, boolean or null/undefined
 * value (or a union of those with strings) converts as a property key
 * (`String(name)`); an untyped value converts through the checked-dynamic
 * name, which is the same two rules at run time. Other names are refused at
 * the argument. */
function eventNameArg(lowerer: Lowerer, member: string, arg: ts.Expression): IrExpr {
  const key = literalEventName(lowerer, arg);
  if (key !== null) return eventNameExpr(key, locOf(arg));
  const value = lowerer.lowerExpr(arg);
  if (value.type.kind === "string") return value;
  if (value.type.kind === "symbol") return symbolNameExpr(value);
  if (value.type.kind === "dyn") return dynNameExpr(value);
  const converts = (t: IrType): boolean =>
    t.kind === "string" || t.kind === "f64" || t.kind === "bool" || isUnitType(t);
  const union = value.type.kind === "union" ? lowerer.unions.get(value.type.unionId) : undefined;
  if (
    value.type.kind === "f64" ||
    value.type.kind === "bool" ||
    (union !== undefined && union.arms.every(converts))
  ) {
    return { kind: "toString", operand: value, type: STRING, loc: value.loc };
  }
  // A union with a symbol arm keeps symbols by identity and stringifies
  // the other arms: the checked-dynamic conversion does both.
  if (union !== undefined && union.arms.some((arm) => arm.kind === "symbol")) {
    const getRecord = (id: string) => lowerer.shapes.get(id);
    const getUnion = (id: string) => lowerer.unions.get(id);
    if (canConvertToDyn(value.type, getRecord, getUnion)) {
      return dynNameExpr(lowerer.coerceToExpected(value, DYN));
    }
  }
  lowerer.noLowering(
    `${member} with a '${lowerer.fmt(value.type)}' event name`,
    arg,
    "event names lower as strings, numbers, booleans, symbols and checked-dynamic values",
  );
}

/** Whether a lowered event name can be a symbol's registry key at run time:
 * `emitter.symName` converts a symbol by identity and `emitter.nameDyn` an
 * untyped value that may be one, while every other form is real string
 * storage. The key a symbol converts to is a pointer-backed sentinel only
 * the native registry operations understand: string operations read its
 * pointer bytes and its SIZE_MAX length, so it cannot cross a boundary
 * typed as a string. `emitter.errorMonitor` is string storage, but it
 * stands for Node's errorMonitor symbol: a string-typed slot would see
 * the key's printable text where Node passes the symbol. */
function symbolCapableNameKey(name: IrExpr): boolean {
  return (
    name.kind === "libCall" &&
    (name.fn === "emitter.symName" ||
      name.fn === "emitter.nameDyn" ||
      name.fn === "emitter.errorMonitor")
  );
}

/** Whether a name that is neither a compile-time key nor a computed name
 * with a constant prefix or suffix reaches the emitter through the bridge
 * typed code uses for untyped receivers (lowerDynamicEmitterOn and
 * lowerDynamicEmitterEmit): the runtime matches the name against the
 * events typed code fixes, and keeps Node's 'error' and meta-event behavior
 * for any other name. Streams keep their fixed internal events. */
function bridgesUnrestrictedName(lowerer: Lowerer, info: ClassInfo, arg: ts.Expression): boolean {
  return computedEventPatternOf(lowerer, arg) === null && streamSidesOf(lowerer, info) === null;
}

/** literalEventName for the event table's scan, which leaves checker
 * trouble to the lowering: null when the name's type cannot be read. */
function scannedEventKey(lowerer: Lowerer, arg: ts.Expression): string | null {
  try {
    return literalEventName(lowerer, arg);
  } catch {
    return null;
  }
}

/** The compile-time key for a literal-only operation, or a pointed fence. */
function eventNameOf(lowerer: Lowerer, member: string, arg: ts.Expression): string {
  const name = literalEventName(lowerer, arg);
  if (name !== null) return name;
  lowerer.noLowering(
    `${member} with a non-literal event name`,
    arg,
    "this operation needs a compile-time string literal",
  );
}

function staticStringPrefixOf(
  lowerer: Lowerer,
  node: ts.Expression,
  seen = new Set<ts.Symbol>(),
): string | null {
  let expression = node;
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  if (ts.isStringLiteralLike(expression)) return expression.text;
  if (ts.isTemplateExpression(expression)) return expression.head.text;
  if (ts.isIdentifier(expression)) {
    const symbol = lowerer.resolveValueSymbol(expression);
    if (!symbol || seen.has(symbol)) return null;
    seen.add(symbol);
    const declaration = symbol.valueDeclaration;
    if (
      declaration &&
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer &&
      (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) !== 0
    ) {
      return staticStringPrefixOf(lowerer, declaration.initializer, seen);
    }
    return null;
  }
  if (
    ts.isBinaryExpression(expression) &&
    expression.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    return staticStringPrefixOf(lowerer, expression.left, seen);
  }
  return null;
}

function staticStringSuffixOf(
  lowerer: Lowerer,
  node: ts.Expression,
  seen = new Set<ts.Symbol>(),
): string | null {
  let expression = node;
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  if (ts.isStringLiteralLike(expression)) return expression.text;
  if (ts.isTemplateExpression(expression))
    return expression.templateSpans.nodes.at(-1)?.literal.text ?? "";
  if (ts.isIdentifier(expression)) {
    const symbol = lowerer.resolveValueSymbol(expression);
    if (!symbol || seen.has(symbol)) return null;
    seen.add(symbol);
    const declaration = symbol.valueDeclaration;
    if (
      declaration &&
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer &&
      (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) !== 0
    )
      return staticStringSuffixOf(lowerer, declaration.initializer, seen);
    return null;
  }
  if (
    ts.isBinaryExpression(expression) &&
    expression.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    return staticStringSuffixOf(lowerer, expression.right, seen);
  }
  return null;
}

function computedEventPatternOf(
  lowerer: Lowerer,
  node: ts.Expression,
): ComputedEventPattern | null {
  const prefix = staticStringPrefixOf(lowerer, node) ?? "";
  const suffix = staticStringSuffixOf(lowerer, node) ?? "";
  return prefix || suffix ? { prefix, suffix, listener: false } : null;
}

/** Whether a computed name could equal the event keyed `key` (never the
 * errorMonitor key: computed names are strings). */
function patternMatchesName(pattern: ComputedEventPattern, key: string): boolean {
  if (key === ERROR_MONITOR_EVENT) return false;
  const name = eventKeyName(key);
  return name.startsWith(pattern.prefix) && name.endsWith(pattern.suffix);
}

/** Whether a listener registered under a computed name may sit in the
 * bucket of the event keyed `key`: a pattern registration that matches it,
 * or any registration under an unrestricted name (a string, so never the
 * errorMonitor key). Such a listener crossed
 * the checked-dynamic boundary, so the bucket has no one static signature. */
function computedListenerMayHold(lowerer: Lowerer, key: string): boolean {
  emitterEvents(lowerer);
  return (
    (lowerer.emitterAnyNameListener && key !== ERROR_MONITOR_EVENT) ||
    computedPatterns(lowerer).some(
      (pattern) => pattern.listener && patternMatchesName(pattern, key),
    )
  );
}

/** A computed event can use the variable-arity dyn path only when its
 * syntax proves a nonempty prefix or suffix excluding internal events. */
function computedEventPattern(
  lowerer: Lowerer,
  info: ClassInfo,
  member: string,
  arg: ts.Expression,
): ComputedEventPattern {
  const pattern = computedEventPatternOf(lowerer, arg);
  if (!pattern) {
    lowerer.noLowering(
      `${member} with an unrestricted computed event name`,
      arg,
      "computed event names need a nonempty constant prefix or suffix so they cannot collide with internal events",
    );
  }
  if (streamSidesOf(lowerer, info) !== null || computedPatternOverlapsReserved(pattern)) {
    lowerer.noLowering(
      `${member} with a computed event name overlapping an internal event`,
      arg,
      "computed-name listeners use an exact-arity dynamic argument vector; internal error, meta, and stream events retain their fixed representations",
    );
  }
  return pattern;
}

/** Register/remove a computed-name listener. The callback crosses the
 * checked-dynamic function boundary, which validates typed parameters.
 * The runtime retains the original closure and its checked-dynamic thunk,
 * supplying the exact emit argc without a fixed-tuple or varargs ABI. */
function lowerFlexListenerCall(
  lowerer: Lowerer,
  member: string,
  name: IrExpr,
  receiver: IrExpr,
  cbNode: ts.Expression,
  registering: boolean,
  once: boolean,
  prepend: boolean,
  loc: SrcLoc,
  onFn: "emitter.onFlex" | "emitter.onAny" = "emitter.onFlex",
  bridge = false,
): IrExpr {
  if (receiver.type.kind !== "object") {
    lowerer.noLowering(
      `${member} with a nullable or non-emitter receiver`,
      cbNode,
      "narrow the receiver to an EventEmitter instance before registering or removing a computed-name listener",
    );
  }
  const cb = lowerer.lowerExpr(cbNode);
  const getRecord = (id: string) => lowerer.shapes.get(id);
  const getUnion = (id: string) => lowerer.unions.get(id);
  let boxed: IrExpr;
  if (cb.type.kind === "dyn") {
    boxed = cb;
  } else if (cb.type.kind === "func") {
    if (!canBoxFuncIntoDyn(cb.type, getRecord, getUnion)) {
      lowerer.noLowering(
        `${member} with a computed-name listener that cannot cross the checked-dynamic boundary`,
        cbNode,
        "the listener's parameters and return value must have checked-dynamic conversions",
      );
    }
    boxed = { kind: "dynFrom", value: cb, type: DYN, loc };
  } else if (cb.kind === "unitLit" || canConvertToDyn(cb.type, getRecord, getUnion)) {
    boxed = { kind: "dynFrom", value: cb, type: DYN, loc };
  } else {
    lowerer.noLowering(`${member} with a non-function computed-name listener`, cbNode);
  }
  const recvT = receiver.type;
  // An UNRESTRICTED name (`bridge`) may be any event, including 'error',
  // the meta events, and the literal events typed code fixes a tuple for:
  // register through the checked-dynamic receiver's bridge (typed adapters
  // for those events, the thunk alone otherwise), which keeps Node's
  // contract for each.
  if (bridge && registering) {
    const bridged = lowerDynamicEmitterOn(lowerer, receiver, name, boxed, once, prepend, loc);
    if (bridged) return bridged;
  }
  const key = `${registering ? onFn : "emitter.offDyn"}:${typeKey(recvT)}`;
  let helper = lowerer.arrHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, `%${registering ? onFn : "emitter.offFlex"}`, key);
    lowerer.arrHofHelpers.set(key, helper);
    const params: IrParam[] = [
      { localId: "r.0", name: "r", type: recvT },
      { localId: "n.0", name: "n", type: STRING },
      { localId: "cb.0", name: "cb", type: DYN },
      ...(registering
        ? [
            { localId: "o.0", name: "o", type: BOOL },
            { localId: "p.0", name: "p", type: BOOL },
          ]
        : []),
    ];
    const locals = params.map((p) => ({
      id: p.localId,
      name: p.name,
      type: p.type,
      mutable: false,
    }));
    const body: IrStmt[] = [
      {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "emitter.checkListener",
          args: [varRef("cb.0", DYN, loc)],
          type: VOID,
          loc,
        },
        loc,
      },
      {
        kind: "return",
        value: {
          kind: "libCall",
          fn: registering ? onFn : "emitter.offDyn",
          args: [
            varRef("r.0", recvT, loc),
            varRef("n.0", STRING, loc),
            varRef("cb.0", DYN, loc),
            ...(registering ? [varRef("o.0", BOOL, loc), varRef("p.0", BOOL, loc)] : []),
          ],
          type: recvT,
          loc,
        },
        loc,
      },
    ];
    lowerer.liftedFns.push({ name: helper, params, returnType: recvT, locals, body, loc });
  }
  return {
    kind: "call",
    callee: helper,
    args: [
      receiver,
      name,
      boxed,
      ...(registering ? [boolLit(once, loc), boolLit(prepend, loc)] : []),
    ],
    type: recvT,
    loc,
  };
}
/** A lowered value as a checked-dynamic payload: boxed as any untyped
 * value is (records and arrays keep their identity), otherwise a refusal
 * at the argument. */
function boxedPayload(lowerer: Lowerer, value: IrExpr, node: ts.Expression): IrExpr {
  if (value.type.kind === "dyn") return value;
  if (
    value.kind === "unitLit" ||
    canConvertToDyn(
      value.type,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  ) {
    return lowerer.coerceToExpected(value, DYN);
  }
  lowerer.noLowering(
    `emit('error') with a '${lowerer.fmt(value.type)}' payload`,
    node,
    "the payload cannot box into a dynamic value",
  );
}

/** The listener array of an event whose registrations all hold a checked-
 * dynamic function value (listenerArrayIsDyn), each comparing equal to the
 * function that was registered. JavaScript sources read the untyped array,
 * whose functions take every argument a call passes. TypeScript sources
 * read the element type the typed path declares, the event's tuple: a
 * listener of exactly that signature unwraps to the original closure. An
 * event no literal emit or listener gives a tuple (one registered only under
 * computed names) reads the untyped array in both. */
function dynListenerArray(
  lowerer: Lowerer,
  table: Map<string, EventSig>,
  receiver: IrExpr,
  name: string,
  call: ts.CallExpression,
  loc: SrcLoc,
  raw: boolean,
): IrExpr {
  const array: IrExpr = {
    kind: "libCall",
    fn: raw ? "emitter.rawListenersDyn" : "emitter.listenersDyn",
    args: [receiver, eventNameExpr(name, loc)],
    type: DYN,
    loc,
  };
  // Node types rawListeners as Function[]: its elements are the once
  // wrappers, called through the untyped lane, so no tuple applies.
  if (raw) return array;
  if (isJsSourceFile(ts.getSourceFileOfNode(call)) || !table.has(name)) return array;
  // A dyn-flavored registration means the bucket holds functions of more
  // than one shape: checking the array to the event's tuple would call a
  // listener with arguments its parameters do not declare.
  if (table.get(name)?.dynListener === true || computedListenerMayHold(lowerer, name)) return array;
  const tuple = tupleOf(lowerer, table, name, call);
  return {
    kind: "dynCheck",
    value: array,
    type: arrayOf({ kind: "func", params: tuple, ret: { kind: "void" } }),
    loc,
  };
}

/** The event's unified tuple, with conflicts reported at this site. */
function tupleOf(
  lowerer: Lowerer,
  table: Map<string, EventSig>,
  name: string,
  blame: ts.Node,
): IrType[] {
  const sig = table.get(name);
  if (!sig) return [];
  if (sig.conflict) {
    lowerer.noLowering(
      `the event '${name}' with conflicting argument types`,
      blame,
      `every emit site and listener of one event name must agree on one argument tuple — ${sig.conflict}`,
    );
  }
  return sig.tuple;
}

/** True when the listener is a function whose body reads `arguments`: it
 * lowers with an arguments-pack ABI and takes every emitted argument,
 * which the typed path's call with a prefix of the event's tuple would not
 * pass, so it registers as a checked-dynamic listener. */
function readsArgumentsPack(lowerer: Lowerer, node: ts.Expression): boolean {
  let declaration: ts.Node | undefined;
  try {
    declaration = lowerer.checker.getCallSignatures(lowerer.typeOf(node))[0]?.declaration;
  } catch {
    return false;
  }
  return (
    declaration !== undefined &&
    ts.isFunctionLike(declaration) &&
    !ts.isArrowFunction(declaration) &&
    isJsSourceFile(ts.getSourceFileOfNode(declaration)) &&
    bodyReadsArguments(declaration)
  );
}

/** Whether a function type takes its arguments through the hidden argument
 * array (a rest parameter of untyped values, or `arguments`): a listener of
 * such a type observes every argument the event carries, so it registers
 * through the adapter that passes the whole tuple, never as a typed
 * listener of the parameters it names. */
function takesEveryArgument(type: IrType & { kind: "func" }): boolean {
  return type.rest === true && type.restAbi === undefined;
}

/** How a listener argument is dyn-flavored: "dyn" for a checked-dynamic
 * VALUE (a mustCall wrapper, a listener that rode an untyped binding),
 * "func" for a function whose parameters include dyn (the JS lane's
 * unannotated listeners — their checker type is any) and for a variadic
 * function (takesEveryArgument). Null for everything
 * else (the static path, with its own diagnostics). */
function dynListenerFlavor(lowerer: Lowerer, node: ts.Expression): "dyn" | "func" | null {
  let t: IrType | null;
  try {
    const ct = lowerer.typeOf(node);
    // The JS declaration fallback is what the EXPRESSION lowering applies
    // to inference residue (an inline `(a) => {}` maps null as a checker
    // type but lowers as a dyn-parameter function) — classify by the same
    // rule, so the flavor always matches what lowerExpr will produce.
    t = lowerer.mapTypeOf(ct) ?? dynFallbackType(lowerer, node, ct);
  } catch {
    return null;
  }
  if (t?.kind === "dyn") return "dyn";
  if (t?.kind === "func") {
    if (t.params.some((p) => p.kind === "dyn")) return "func";
    if (takesEveryArgument(t)) return "func";
    if (readsArgumentsPack(lowerer, node)) return "func";
    // The inferred signature of a wrapper can omit its runtime arguments
    // pack. Register the checked callable produced by the factory itself.
    return tryLowerExpression(lowerer, node)?.type.kind === "dyn" ? "dyn" : null;
  }
  // A statically-known NON-function listener (a literal number, a record,
  // null): route it through the dyn path too — the registration helper's
  // checkListener throws Node's exact ERR_INVALID_ARG_TYPE TypeError
  // (the TS lane never reaches this: tsc rejects the argument first).
  if (
    t &&
    (isUnitType(t) ||
      canConvertToDyn(
        t,
        (id) => lowerer.shapes.get(id),
        (id) => lowerer.unions.get(id),
      ))
  ) {
    return "dyn";
  }
  return null;
}

/** A dyn-flavored listener registration/removal (the JS lane's unannotated
 * listeners, and mustCall-style wrapped ones): the listener registers as a
 * checked-dynamic value through an interned helper —
 *
 *   %emitter.onDyn.<n>(recv, name, cb, once, prepend) {
 *     emitter.checkListener(cb);          // Node's ERR_INVALID_ARG_TYPE
 *     const a: (tuple) => void = cb;      // dynCheck: the boxing adapter
 *     return emitter.onDyn(recv, name, cb, a, once, prepend);
 *   }
 *
 * The dynCheck adapter boxes each emitted tuple argument to dyn and calls
 * the original through the checked-dynamic call machinery — JS-exact
 * arity (parameters past the tuple read undefined, extra arguments are
 * ignored). The runtime entry registers the ADAPTER for dispatch but
 * keeps the ORIGINAL (the dyn box's underlying closure) as the entry's
 * identity, so off/removeListener and listenerCount(name, fn) match it.
 * The helper shape exists because cb must evaluate ONCE and feed both
 * roles. Fenced honestly: tuple positions that cannot box to dyn (class
 * payloads — 'error' events). A meta event takes the route below: the
 * runtime passes the affected name and the listener value as checked-
 * dynamic arguments, as Node passes them. */
function lowerDynListenerCall(
  lowerer: Lowerer,
  member: string,
  name: string,
  tuple: IrType[],
  receiver: IrExpr,
  cbNode: ts.Expression,
  flavor: "dyn" | "func",
  registering: boolean,
  once: boolean,
  prepend: boolean,
  loc: SrcLoc,
  /** Stream 'data': the adapter registers through emitter.onDataDyn so
   * the backend emits the two-slot DATA thunk (box by runtime tag); the
   * tuple is [DYN] — the adapter passes the boxed chunk through. */
  streamData: boolean,
): IrExpr {
  if (META_EVENTS.has(name)) {
    // The registration installs the registry's dynamic half: the listener
    // receives the event name and the added or removed listener's
    // checked-dynamic function value, as in Node. Every other listener
    // then registers through the adapter (registersAsDyn), which the event
    // table's scan arranges when it records a dyn-flavored listener of
    // either meta event; a typed listener of the other one arrives here too.
    if (registering && !hasDynMetaListener(emitterEvents(lowerer))) {
      lowerer.noLowering(
        `'${member}' of '${name}' with a checked-dynamic listener the event table did not record`,
        cbNode,
        "register the listener directly at this call",
      );
    }
    return lowerFlexListenerCall(
      lowerer,
      member,
      eventNameExpr(name, loc),
      receiver,
      cbNode,
      registering,
      once,
      prepend,
      loc,
      "emitter.onAny",
    );
  }
  const getRecord = (id: string) => lowerer.shapes.get(id);
  const getUnion = (id: string) => lowerer.unions.get(id);
  for (let i = 0; i < tuple.length; i++) {
    const p = tuple[i]!;
    if (p.kind !== "dyn" && !canConvertToDyn(p, getRecord, getUnion)) {
      lowerer.noLowering(
        `'${member}' of '${name}' with a checked-dynamic listener`,
        cbNode,
        `the event's argument ${i} is '${lowerer.fmt(p)}', which cannot box into a dynamic value — annotate the listener's parameters with the emitted types`,
      );
    }
  }
  let cbDyn: IrExpr;
  if (flavor === "dyn") {
    const v = lowerer.lowerExpr(cbNode);
    if (v.type.kind === "dyn") {
      cbDyn = v;
    } else if (v.kind === "unitLit" || canConvertToDyn(v.type, getRecord, getUnion)) {
      // A non-dyn residue the classification saw as dynamic (a literal
      // null/undefined listener, a convertible scalar): box it — the
      // checkListener call answers with Node's exact TypeError.
      cbDyn = { kind: "dynFrom", value: v, type: DYN, loc };
    } else {
      lowerer.noLowering(`'${member}' with a non-function listener`, cbNode);
    }
  } else {
    const cb = lowerer.lowerExpr(cbNode);
    // A wrapper can return a boxed closure even when the checker retains
    // its callable signature. The registration helper validates that value.
    if (cb.type.kind === "dyn") {
      cbDyn = cb;
    } else if (cb.type.kind === "func" && canBoxFuncIntoDyn(cb.type, getRecord, getUnion)) {
      cbDyn = { kind: "dynFrom", value: cb, type: DYN, loc };
    } else {
      lowerer.noLowering(
        `'${member}' with a listener of this signature`,
        cbNode,
        "a checked-dynamic listener's own parameters and return must box across the dynamic boundary",
      );
    }
  }
  const recvT = receiver.type;
  const adapterT: IrType = { kind: "func", params: tuple, ret: VOID };
  const onFn = streamData ? ("emitter.onDataDyn" as const) : ("emitter.onDyn" as const);
  const key = registering
    ? `${onFn}:${typeKey(recvT)}:${typeKey(adapterT)}`
    : `emitter.offDyn:${typeKey(recvT)}`;
  const existing = lowerer.arrHofHelpers.get(key);
  let helper = existing;
  if (!helper) {
    helper = keyedHelperName(lowerer, `%emitter.${registering ? "onDyn" : "offDyn"}`, key);
    lowerer.arrHofHelpers.set(key, helper);
    const check: IrStmt = {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "emitter.checkListener",
        args: [varRef("cb.0", DYN, loc)],
        type: VOID,
        loc,
      },
      loc,
    };
    const params = [
      { localId: "r.0", name: "r", type: recvT },
      { localId: "n.0", name: "n", type: STRING },
      { localId: "cb.0", name: "cb", type: DYN },
      ...(registering
        ? [
            { localId: "o.0", name: "o", type: BOOL },
            { localId: "p.0", name: "p", type: BOOL },
          ]
        : []),
    ];
    const locals = params.map((p) => ({
      id: p.localId,
      name: p.name,
      type: p.type,
      mutable: false,
    }));
    let body: IrStmt[];
    if (registering) {
      locals.push({ id: "a.0", name: "a", type: adapterT, mutable: false });
      body = [
        check,
        {
          kind: "varDecl",
          localId: "a.0",
          init: { kind: "dynCheck", value: varRef("cb.0", DYN, loc), type: adapterT, loc },
          loc,
        },
        {
          kind: "return",
          value: {
            kind: "libCall",
            fn: onFn,
            args: [
              varRef("r.0", recvT, loc),
              varRef("n.0", STRING, loc),
              varRef("cb.0", DYN, loc),
              varRef("a.0", adapterT, loc),
              varRef("o.0", BOOL, loc),
              varRef("p.0", BOOL, loc),
            ],
            type: recvT,
            loc,
          },
          loc,
        },
      ];
    } else {
      body = [
        check,
        {
          kind: "return",
          value: {
            kind: "libCall",
            fn: "emitter.offDyn",
            args: [varRef("r.0", recvT, loc), varRef("n.0", STRING, loc), varRef("cb.0", DYN, loc)],
            type: recvT,
            loc,
          },
          loc,
        },
      ];
    }
    lowerer.liftedFns.push({ name: helper, params, returnType: recvT, locals, body, loc });
  }
  return {
    kind: "call",
    callee: helper,
    args: registering
      ? [receiver, eventNameExpr(name, loc), cbDyn, boolLit(once, loc), boolLit(prepend, loc)]
      : [receiver, eventNameExpr(name, loc), cbDyn],
    type: recvT,
    loc,
  };
}

/** The literal events typed code dispatches with a fixed tuple — it emits
 * them or listens with typed parameters — whose names an untyped receiver
 * may also use. 'error' and the meta events are excluded: the runtime fixes
 * their tuples itself (scr_emitter_on_flex / scr_emitter_emit_flex). */
function bridgedEvents(lowerer: Lowerer): { name: string; tuple: IrType[] }[] {
  const table = emitterEvents(lowerer);
  const events: { name: string; tuple: IrType[] }[] = [];
  for (const [key, sig] of table) {
    if (key === "error" || key === ERROR_MONITOR_EVENT || META_EVENTS.has(key)) continue;
    if (sig.conflict !== null || (!sig.fromEmit && sig.typedListener !== true)) continue;
    if (flexibleJsEvent(key, sig)) continue;
    if (computedPatterns(lowerer).some((pattern) => patternMatchesName(pattern, key))) continue;
    events.push({ name: eventKeyName(key), tuple: sig.tuple });
  }
  return events;
}

/** `emit(name, ...args)` through an untyped value on a (non-stream)
 * emitter-rooted receiver, when typed code fixes the tuple of some event.
 * Listeners registered as checked-dynamic functions receive the arguments
 * as given; when the name is such an event and a listener with typed
 * parameters is registered, the arguments also convert to the event's tuple
 * (a mismatch throws the checked conversion's TypeError). Null when no event
 * needs this, so the caller keeps the plain untyped emit. */
export function lowerDynamicEmitterEmit(
  lowerer: Lowerer,
  receiver: IrExpr,
  name: IrExpr,
  payload: IrExpr[],
  loc: SrcLoc,
): IrExpr | null {
  const recvT = receiver.type;
  if (recvT.kind !== "object") return null;
  const k = payload.length;
  const getRecord = (id: string) => lowerer.shapes.get(id);
  const getUnion = (id: string) => lowerer.unions.get(id);
  const checkable = (t: IrType): boolean =>
    t.kind === "dyn" ||
    isDynTypedRefType(t) ||
    isUnitType(t) ||
    (t.kind === "union"
      ? (getUnion(t.unionId)?.arms.every(checkable) ?? false)
      : canDynCheckTo(t, getRecord, getUnion));
  const converted = (tuple: IrType[]): IrExpr[] | null => {
    if (!tuple.every(checkable)) return null;
    const out: IrExpr[] = [];
    for (let i = 0; i < tuple.length; i++) {
      const arg = i < k ? varRef(`a.${i}`, DYN, loc) : dynUndefinedExpr(loc);
      const value = lowerer.coerceToExpected(arg, tuple[i]!);
      if (!typeEquals(value.type, tuple[i]!)) return null;
      out.push(value);
    }
    return out;
  };
  const events = bridgedEvents(lowerer)
    .map((event) => ({ ...event, args: converted(event.tuple) }))
    .filter((event) => event.args !== null);
  if (events.length === 0) return null;
  const key = `emitter.dynEmit:${typeKey(recvT)}:${k}`;
  let helper = lowerer.arrHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%emitter.dynEmit", key);
    lowerer.arrHofHelpers.set(key, helper);
    const params: IrParam[] = [
      { localId: "r.0", name: "r", type: recvT },
      { localId: "n.0", name: "n", type: STRING },
      ...payload.map((_, i) => ({ localId: `a.${i}`, name: `a${i}`, type: DYN })),
    ];
    const r = varRef("r.0", recvT, loc);
    const n = varRef("n.0", STRING, loc);
    const dynArgs = payload.map((_, i) => varRef(`a.${i}`, DYN, loc));
    const body: IrStmt[] = events.map((event): IrStmt => ({
      kind: "if",
      cond: {
        kind: "strEq",
        negated: false,
        left: n,
        right: strLit(event.name, loc),
        type: BOOL,
        loc,
      },
      then: [
        {
          kind: "if",
          cond: { kind: "libCall", fn: "emitter.hasTyped", args: [r, n], type: BOOL, loc },
          then: [
            {
              kind: "return",
              value: {
                kind: "libCall",
                fn: "emitter.emitMixed",
                args: [
                  r,
                  n,
                  { kind: "numLit", value: k, type: F64, loc },
                  ...dynArgs,
                  ...event.args!,
                ],
                type: BOOL,
                loc,
              },
              loc,
            },
          ],
          else_: null,
          loc,
        },
      ],
      else_: null,
      loc,
    }));
    body.push({
      kind: "return",
      value: { kind: "libCall", fn: "emitter.emitAny", args: [r, n, ...dynArgs], type: BOOL, loc },
      loc,
    });
    lowerer.liftedFns.push({
      name: helper,
      params,
      returnType: BOOL,
      locals: params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
      body,
      loc,
    });
  }
  return { kind: "call", callee: helper, args: [receiver, name, ...payload], type: BOOL, loc };
}

/** on/once/prepend*(name, fn) through an untyped value on a (non-stream)
 * emitter-rooted receiver, when typed code fixes the tuple of some event.
 * Under such an event's name the function registers with a typed adapter
 * for typed emits as well as its checked-dynamic thunk for untyped ones;
 * other names register the thunk alone. Null when no event needs this. */
export function lowerDynamicEmitterOn(
  lowerer: Lowerer,
  receiver: IrExpr,
  name: IrExpr,
  cb: IrExpr,
  once: boolean,
  prepend: boolean,
  loc: SrcLoc,
): IrExpr | null {
  const recvT = receiver.type;
  if (recvT.kind !== "object") return null;
  const getRecord = (id: string) => lowerer.shapes.get(id);
  const getUnion = (id: string) => lowerer.unions.get(id);
  const events = bridgedEvents(lowerer).filter((event) =>
    event.tuple.every((t) => t.kind === "dyn" || canConvertToDyn(t, getRecord, getUnion)),
  );
  if (events.length === 0) return null;
  const key = `emitter.dynOn:${typeKey(recvT)}`;
  let helper = lowerer.arrHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%emitter.dynOn", key);
    lowerer.arrHofHelpers.set(key, helper);
    const params: IrParam[] = [
      { localId: "r.0", name: "r", type: recvT },
      { localId: "n.0", name: "n", type: STRING },
      { localId: "cb.0", name: "cb", type: DYN },
      { localId: "o.0", name: "o", type: BOOL },
      { localId: "p.0", name: "p", type: BOOL },
    ];
    const locals: IrLocal[] = params.map((p) => ({
      id: p.localId,
      name: p.name,
      type: p.type,
      mutable: false,
    }));
    const r = varRef("r.0", recvT, loc);
    const n = varRef("n.0", STRING, loc);
    const fn = varRef("cb.0", DYN, loc);
    const o = varRef("o.0", BOOL, loc);
    const p = varRef("p.0", BOOL, loc);
    const body: IrStmt[] = [
      {
        kind: "exprStmt",
        expr: { kind: "libCall", fn: "emitter.checkListener", args: [fn], type: VOID, loc },
        loc,
      },
    ];
    events.forEach((event, i) => {
      const adapterT: IrType = { kind: "func", params: event.tuple, ret: VOID };
      const adapter = `a.${i}`;
      locals.push({ id: adapter, name: "a", type: adapterT, mutable: false });
      body.push({
        kind: "if",
        cond: {
          kind: "strEq",
          negated: false,
          left: n,
          right: strLit(event.name, loc),
          type: BOOL,
          loc,
        },
        then: [
          {
            kind: "varDecl",
            localId: adapter,
            init: { kind: "dynCheck", value: fn, type: adapterT, loc },
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn: "emitter.onDyn",
              args: [r, n, fn, varRef(adapter, adapterT, loc), o, p],
              type: recvT,
              loc,
            },
            loc,
          },
        ],
        else_: null,
        loc,
      });
    });
    body.push({
      kind: "return",
      value: { kind: "libCall", fn: "emitter.onAny", args: [r, n, fn, o, p], type: recvT, loc },
      loc,
    });
    lowerer.liftedFns.push({ name: helper, params, returnType: recvT, locals, body, loc });
  }
  return {
    kind: "call",
    callee: helper,
    args: [receiver, name, cb, boolLit(once, loc), boolLit(prepend, loc)],
    type: recvT,
    loc,
  };
}

/** A listener argument: lowered, checked void-returning, and its
 * parameters checked as a typeEquals PREFIX of the event tuple. */
function lowerListenerArg(
  lowerer: Lowerer,
  member: string,
  name: string,
  node: ts.Expression,
  tuple: IrType[],
): IrExpr {
  // Unannotated non-empty parameter lists have no static types (checker
  // `any`; dyn in JS sources) — say so before the blanket type fence speaks.
  if (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    node.parameters.nodes.length > 0
  ) {
    for (const p of node.parameters.nodes) {
      if (p.type === undefined && ts.isIdentifier(p.name)) {
        const mapped = (() => {
          try {
            return lowerer.mapTypeOf(lowerer.typeOf(p.name));
          } catch {
            return null;
          }
        })();
        if (mapped === null || mapped.kind === "dyn") {
          lowerer.noLowering(
            `'${member}' listeners with unannotated parameters`,
            p,
            "EventEmitter's declared listener type is (...args: any[]) — annotate each parameter with the emitted argument's type",
          );
        }
      }
    }
  }
  const cb = lowerer.lowerExpr(node);
  if (cb.type.kind !== "func") {
    lowerer.noLowering(`'${member}' with a non-function listener`, node);
  }
  const cbT = cb.type as IrType & { kind: "func" };
  // A typed listener is called with the parameters its type names, of the
  // arguments the event carries.
  lowerer.noteLongerCall(node, cbT, `'${member}'`, tuple.length);
  // The emitter is passed as `this` only to a listener whose own type
  // shows that it reads it.
  if (!listenerReadsThis(lowerer, node)) lowerer.noteReceiverCall(node, `'${member}'`);
  // Node ignores listener return values, so value-returning listeners
  // (expression-body arrows, mustCall wrappers) register fine — the
  // emitted invoke adapter calls through the listener's true signature
  // and discards (releasing refcounted results). An async listener's
  // promise is abandoned unobserved (SEMANTICS.md).
  if (META_EVENTS.has(name) && cbT.params.length > 1) {
    lowerer.noLowering(
      `'${name}' listeners taking the listener-function argument`,
      node,
      "meta-event listeners take at most the event name (the listener argument has no unified static type)",
    );
  }
  if (cbT.params.length > tuple.length) {
    lowerer.noLowering(
      `a '${name}' listener declaring ${cbT.params.length} parameters where the event's tuple has ${tuple.length}`,
      node,
      "listeners may declare a prefix of the event's emitted arguments",
    );
  }
  for (let i = 0; i < cbT.params.length; i++) {
    if (!typeEquals(cbT.params[i]!, tuple[i]!)) {
      lowerer.noLowering(
        `a '${name}' listener whose parameter ${i} is '${lowerer.fmt(cbT.params[i]!)}' where the event's tuple has '${lowerer.fmt(tuple[i]!)}'`,
        node,
        "every emit site and listener of one event name must agree on one argument tuple",
      );
    }
  }
  return cb;
}

/** `recv.<member>(...)` over an emitter-rooted receiver — the whole
 * EventEmitter method surface. Returns null only for members this spoke
 * does not own (the caller falls through to its own fences).
 *
 * `superRecv` is the `super.<member>(...)` spelling (lowerSuperMethodCall
 * routes here): the receiver is the current method's `this`, and emit
 * NEVER dispatches through an override at-or-below the lexical class —
 * JS's static super dispatch (the nearest override STRICTLY ABOVE the
 * lexical class still answers, exactly like a prototype-chain walk).
 * `argsOverride` replaces the call's arguments (`method.call(thisArg,
 * ...args)` passes the ones after thisArg). */
export function lowerEmitterMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  info: ClassInfo,
  superRecv?: { thisRef: IrExpr; cls: ClassInfo; baseOn?: boolean },
  argsOverride?: readonly ts.Expression[],
  memberName?: string,
): IrExpr | null {
  const member = memberName ?? (ts.isPropertyAccessExpression(access) ? access.name.text : "");
  const loc = locOf(call);
  const args = argsOverride ?? call.arguments.nodes;
  const lowerReceiver = (): IrExpr => {
    if (superRecv) return superRecv.thisRef;
    const receiver = lowerer.lowerExpr(access.expression);
    if (receiver.type.kind === "union") {
      const target: IrType = { kind: "object", className: info.def.name };
      const helper = lowerer.narrowedArmHelper(
        receiver.type.unionId,
        target,
        locOf(access.expression),
      );
      if (helper !== null) {
        return {
          kind: "call",
          callee: helper,
          args: [receiver],
          type: target,
          loc: locOf(access.expression),
        };
      }
    }
    return receiver;
  };
  const lowerFlexEmit = (name: IrExpr, kind = "computed-name", anyName = false): IrExpr => {
    const below: ClassInfo[] = [];
    collectEmitOverridesBelow(info, below);
    if (emitOverrideAtOrAbove(info) || below.length > 0) {
      lowerer.noLowering(
        `${kind} emit through an EventEmitter subclass overriding emit`,
        call,
        "the override specialization needs a literal event name and fixed argument tuple",
      );
    }
    const receiver = lowerReceiver();
    if (receiver.type.kind !== "object") {
      lowerer.noLowering(
        `${kind} emit on a nullable or non-emitter receiver`,
        access.expression,
        "narrow the receiver to an EventEmitter instance before emitting",
      );
    }
    const payload = args.slice(1).map((arg) => lowerer.lowerExprExpecting(arg, DYN));
    if (anyName) {
      // Any event name: the checked-dynamic receiver's emit, which keeps
      // 'error' and the meta events' contracts and converts the arguments
      // for listeners registered with a typed tuple.
      return (
        lowerDynamicEmitterEmit(lowerer, receiver, name, payload, loc) ?? {
          kind: "libCall",
          fn: "emitter.emitAny",
          args: [receiver, name, ...payload],
          type: BOOL,
          loc,
        }
      );
    }
    return {
      kind: "libCall",
      fn: "emitter.emitFlex",
      args: [receiver, name, ...payload],
      type: BOOL,
      loc,
    };
  };
  // The class VALUE, not an instance (`EventEmitter.setMaxListeners(n)` —
  // the receiver's checker type carries construct signatures; mapType
  // answers the instance object for every EventEmitter-symbol type, so the
  // instance dispatch conflated the two and handed the instance libCalls a
  // receiver that lowers to the class value, the setMax ICE). The statics
  // are a DIFFERENT surface: setMaxListeners(n) writes the process-wide
  // defaultMaxListeners (validated at runtime — Node's ERR_OUT_OF_RANGE);
  // everything else fences by its static name.
  if (
    superRecv === undefined &&
    lowerer.checker.getConstructSignatures(lowerer.typeOf(access.expression)).length > 0
  ) {
    if (member === "addAbortListener") return lowerAddAbortListener(lowerer, call, loc);
    // The events module's functions are EventEmitter's statics too.
    if (member === "once") return lowerEventsOnce(lowerer, call, loc);
    if (member === "on") return lowerEventsOn(lowerer, call, loc);
    if (member === "setMaxListeners" && args.length === 1)
      return lowerDefaultMaxListenersSet(lowerer, args[0]!, loc);
    if (
      member === "listenerCount" ||
      member === "getMaxListeners" ||
      member === "getEventListeners" ||
      (member === "setMaxListeners" &&
        args.length > 1 &&
        args.slice(1).every((arg) => lowerer.mapTypeOf(lowerer.typeOf(arg))?.kind === "object"))
    ) {
      return lowerEventsEmitterHelper(lowerer, call, member, loc)!;
    }
    if (member === "setMaxListeners") {
      // The per-target form with a target that is provably NOT an
      // emitter/EventTarget (the invalid-input probes): Node validates n
      // first, then throws ERR_INVALID_ARG_TYPE on the target. Claimed
      // when n is a pure read (identifier/literal — nothing to evaluate)
      // and the target crosses into the checked-dynamic tree for the Received tail.
      if (args.length === 2 && !args.some(ts.isSpreadElement)) {
        const nT = lowerer.mapTypeOf(lowerer.typeOf(args[0]!));
        const tT = lowerer.mapTypeOf(lowerer.typeOf(args[1]!));
        const nPure = ts.isIdentifier(args[0]!) || ts.isLiteralExpression(args[0]!);
        const targetNotEmitter = tT !== null && tT.kind !== "dyn" && !(tT.kind === "object");
        if (nT?.kind === "f64" && nPure && targetNotEmitter) {
          const raw = lowerer.lowerExpr(args[1]!);
          if (
            raw.type.kind === "dyn" ||
            raw.kind === "unitLit" ||
            lowerer.dynConvertible(raw.type)
          ) {
            const got: IrExpr =
              raw.type.kind === "dyn" ? raw : { kind: "dynFrom", value: raw, type: DYN, loc };
            return {
              kind: "libCall",
              fn: "error.argTypeThrow",
              args: [
                { kind: "strLit", value: "eventTargets", type: STRING, loc },
                {
                  kind: "strLit",
                  value: "an instance of EventEmitter or EventTarget",
                  type: STRING,
                  loc,
                },
                got,
              ],
              type: VOID,
              loc,
            };
          }
        }
      }
      lowerer.noLowering(
        `EventEmitter.setMaxListeners with ${args.length} arguments`,
        call,
        "the lowered static form is EventEmitter.setMaxListeners(n) — per-target application (…, ...eventTargets) has no lowering; call target.setMaxListeners(n) instead",
      );
    }
    lowerer.noLowering(
      `the static EventEmitter.${member} form`,
      call,
      "instance emitters lower this member; the class-value statics have no lowering yet",
    );
  }
  const table = emitterEvents(lowerer);

  if (REGISTER_MEMBERS.has(member) || member === "off" || member === "removeListener") {
    // Node's (type, listener) signature IGNORES extra arguments — admit
    // pure-read extras (literals/identifiers: nothing to evaluate) and
    // drop them; anything with effects keeps the fence.
    const extrasPure = args.slice(2).every((a) => ts.isIdentifier(a) || ts.isLiteralExpression(a));
    if (args.length < 2 || !extrasPure) {
      lowerer.noLowering(
        `${member} with ${args.length} arguments`,
        call,
        "the supported form is (eventName, listener)",
      );
    }
    const registering = REGISTER_MEMBERS.has(member);
    // Node's `once` registers through `this.on`, so a comparable `on`
    // override would have to receive the runtime's one-shot wrapper, which
    // the compiled form cannot hand it; the call is rejected at lowering.
    // (`prependOnceListener` goes through the base `prependListener`
    // instead, so it keeps the runtime path, exactly as in Node.)
    if (registering && member === "once") {
      const ov = onOverrideComparable(info);
      if (ov) {
        lowerer.noLowering(
          `'once' while '${ov.def.jsName || ov.def.name}' overrides on`,
          call,
          "Node's once registers through this.on, so the override would have to receive the runtime's one-shot wrapper; register with on() in the override or from a class that does not override on",
        );
      }
      // A function-local class's `on` override is in no class table until its
      // own body lowers, and Node's once registers through `this.on`, so a
      // site typed above the class that lowers first would register past the
      // override — silently, where Node runs it — and nothing revisits a
      // lowered site. The site is refused by name, as the `on` registration
      // fence is.
      const local = pendingLocalOnOverrideBelow(lowerer, info);
      if (local !== null) {
        const localName = local.name?.text ?? "a function-local class";
        lowerer.unsupported(
          "SC1090",
          call,
          `registering 'once' through a receiver typed '${info.def.jsName || info.def.name.replace(/^%/, "")}' while the function-local class '${localName}' below it overrides 'on' (Node's once registers through this.on, and the class's own body has not lowered yet, so this registration would register past the override)`,
          "declare the class at module scope, or register the listener on the local class's own value",
        );
      }
    }
    // A function-local class's `on` override is in no class table until its
    // own body lowers. A registration site typed above the class that lowers
    // first would register past the override — silently, where Node runs it —
    // and nothing revisits a lowered site, so the site is refused by name.
    if (registering && member === "on" && superRecv === undefined) {
      const local = pendingLocalOnOverrideBelow(lowerer, info);
      if (local !== null) {
        const localName = local.name?.text ?? "a function-local class";
        lowerer.unsupported(
          "SC1090",
          call,
          `registering 'on' through a receiver typed '${info.def.jsName || info.def.name.replace(/^%/, "")}' while the function-local class '${localName}' below it overrides 'on' (the class's own body has not lowered yet, so this registration would register past the override)`,
          "declare the class at module scope, or register the listener on the local class's own value",
        );
      }
    }
    if (registering && member === "on" && onRegistrationApplies(info, superRecv)) {
      return onRegistrationDispatch(lowerer, {
        info,
        superRecv,
        args,
        loc,
        receiver: lowerReceiver(),
        call,
      });
    }

    if (literalEventName(lowerer, args[0]!) === null) {
      // An unrestricted name on a plain emitter takes the any-name path;
      // streams keep the fence (their runtime events carry fixed ABIs).
      const anyName = bridgesUnrestrictedName(lowerer, info, args[0]!);
      if (!anyName) computedEventPattern(lowerer, info, member, args[0]!);
      // The name may be a meta event, which the runtime fires internally.
      const ov = anyName && registering ? emitOverrideComparable(info) : null;
      if (ov) {
        lowerer.noLowering(
          `'${member}' with a runtime event name while '${ov.def.jsName || ov.def.name}' overrides emit`,
          call,
          "the runtime fires meta events internally, which cannot route through an emit override",
        );
      }
      const receiver = lowerReceiver();
      // Both paths key the registry the same way (Node's property-key
      // rules); they differ in the runtime entry point below.
      const name = eventNameArg(lowerer, member, args[0]!);
      return lowerFlexListenerCall(
        lowerer,
        member,
        name,
        receiver,
        args[1]!,
        registering,
        member === "once" || member === "prependOnceListener",
        member === "prependListener" || member === "prependOnceListener",
        loc,
        anyName ? "emitter.onAny" : "emitter.onFlex",
        anyName,
      );
    }
    const name = eventNameOf(lowerer, member, args[0]!);
    if (
      !META_EVENTS.has(name) &&
      name !== "error" &&
      streamForcedTuple(lowerer, info, name) === null &&
      (flexibleJsEvent(name, table.get(name)) ||
        computedPatterns(lowerer).some((pattern) => patternMatchesName(pattern, name)))
    ) {
      return lowerFlexListenerCall(
        lowerer,
        member,
        eventNameExpr(name, loc),
        lowerReceiver(),
        args[1]!,
        registering,
        member === "once" || member === "prependOnceListener",
        member === "prependListener" || member === "prependOnceListener",
        loc,
      );
    }
    // The runtime fires the meta events INTERNALLY (scr_ee_emit_meta —
    // Node calls this.emit, which would dispatch through an emit
    // override): with an override anywhere the receiver's instances could
    // be, a registered meta listener is the one observer of that
    // divergence, so registering one is rejected at lowering.
    if (registering && META_EVENTS.has(name)) {
      const ov = emitOverrideComparable(info);
      if (ov) {
        lowerer.noLowering(
          `'${member}' of '${name}' while '${ov.def.jsName || ov.def.name}' overrides emit`,
          call,
          "the runtime fires meta events internally, which cannot route through an emit override",
        );
      }
    }
    const receiver = lowerReceiver();
    const once = member === "once" || member === "prependOnceListener";
    const prepend = member === "prependListener" || member === "prependOnceListener";
    // Stream 'data' rides its own three-slot payload ABI (bytes, string —
    // encoded streams deliver strings — and an object-mode value;
    // scr_stream_emit_data): listeners on readable-sided receivers
    // register through DATA thunks that unwrap the declared side, convert
    // to the declared type, or take the value (dyn).
    const sides = streamSidesOf(lowerer, info);
    if (name === "data" && (sides === "r" || sides === "rw")) {
      const dynFlavor =
        dynListenerFlavor(lowerer, args[1]!) ??
        (registersAsDyn(lowerer, name, true) ? "func" : null);
      if (dynFlavor !== null) {
        return lowerDynListenerCall(
          lowerer,
          member,
          name,
          [DYN],
          receiver,
          args[1]!,
          dynFlavor,
          registering,
          once,
          prepend,
          loc,
          true,
        );
      }
      const cb = lowerer.lowerExpr(args[1]!);
      if (cb.type.kind !== "func") {
        lowerer.noLowering(`'${member}' with a non-function listener`, args[1]!);
      }
      const cbT = cb.type as IrType & { kind: "func" };
      if (cbT.params.length > 1) {
        lowerer.noLowering(
          `a 'data' listener declaring ${cbT.params.length} parameters where the event carries one chunk`,
          args[1]!,
        );
      }
      const p = cbT.params[0];
      // A `Buffer | string` chunk (NodeJS.ReadableStream's listener
      // shape) takes whichever side the stream delivers.
      const chunkUnion =
        p?.kind === "union" &&
        (lowerer.unions.get(p.unionId)?.arms ?? []).every(
          (arm) => (arm.kind === "bytes" && arm.elem === "u8") || arm.kind === "string",
        );
      // Any other chunk type converts from the chunk's value (an
      // object-mode stream's value, or the Buffer or string) when the
      // listener runs, or throws a TypeError there.
      if (
        p !== undefined &&
        !(p.kind === "bytes" && p.elem === "u8") &&
        p.kind !== "string" &&
        !chunkUnion &&
        (p.kind === "func" ||
          !canConvertToDyn(
            p,
            (id) => lowerer.shapes.get(id),
            (id) => lowerer.unions.get(id),
          ))
      ) {
        lowerer.noLowering(
          `a 'data' listener whose chunk parameter is '${lowerer.fmt(p)}'`,
          args[1]!,
          "declare the chunk as a type that converts from a checked-dynamic value",
        );
      }
      if (!registering) {
        return {
          kind: "libCall",
          fn: "emitter.off",
          args: [receiver, eventNameExpr(name, loc), cb],
          type: receiver.type,
          loc,
        };
      }
      return {
        kind: "libCall",
        fn: "emitter.onData",
        args: [receiver, eventNameExpr(name, loc), cb, boolLit(once, loc), boolLit(prepend, loc)],
        type: receiver.type,
        loc,
        ...(listenerReadsThis(lowerer, args[1]!) ? { bindsThis: true as const } : {}),
      };
    }
    // Stream-rooted receivers consult the per-base FORCED tuples first
    // (runtime-emitted 'end'/'pipe'/... payloads); the dyn-listener check
    // below then sees the forced tuple exactly like a table one.
    const tuple = streamForcedTuple(lowerer, info, name) ?? tupleOf(lowerer, table, name, call);
    // readline's 'keypress' (str, key) arrives as checked-dynamic values:
    // a typed listener is called through the dyn machinery too
    const keypress = name === "keypress" && streamForcedTuple(lowerer, info, name) !== null;
    if (keypress) {
      const probe = tryLowerExpression(lowerer, args[1]!);
      if (probe) checkKeypressListener(lowerer, args[1]!, probe);
    }
    const dynFlavor =
      dynListenerFlavor(lowerer, args[1]!) ??
      (keypress || registersAsDyn(lowerer, name, streamForcedTuple(lowerer, info, name) !== null)
        ? "func"
        : null);
    if (dynFlavor !== null) {
      return lowerDynListenerCall(
        lowerer,
        member,
        name,
        tuple,
        receiver,
        args[1]!,
        dynFlavor,
        registering,
        once,
        prepend,
        loc,
        false,
      );
    }
    const cb = lowerListenerArg(lowerer, member, name, args[1]!, tuple);
    const nameValue = registering ? literalNameValue(lowerer, args[0]!, loc) : null;
    const nameKey = eventNameExpr(name, loc);
    return {
      kind: "libCall",
      fn: registering ? (nameValue ? "emitter.onNamed" : "emitter.on") : "emitter.off",
      args: registering
        ? nameValue
          ? [receiver, nameKey, nameValue, cb, boolLit(once, loc), boolLit(prepend, loc)]
          : [receiver, nameKey, cb, boolLit(once, loc), boolLit(prepend, loc)]
        : [receiver, nameKey, cb],
      type: receiver.type,
      loc,
      ...(registering && listenerReadsThis(lowerer, args[1]!) ? { bindsThis: true as const } : {}),
    };
  }

  if (member === "emit") {
    if (args.length === 0) {
      lowerer.noLowering("emit without an event name", call);
    }
    if (literalEventName(lowerer, args[0]!) === null) {
      const pattern = computedEventPatternOf(lowerer, args[0]!);
      const mayBeObserved =
        pattern === null ||
        lowerer.emitterAnyNameListener ||
        computedPatternOverlapsReserved(pattern) ||
        [...table].some(
          ([candidate, sig]) =>
            (candidate === "error" || sig.hasListener) && patternMatchesName(pattern, candidate),
        ) ||
        computedPatterns(lowerer).some(
          (registered) => registered.listener && computedPatternsOverlap(pattern, registered),
        );
      if (!mayBeObserved) {
        const receiver = lowerReceiver();
        const dynamicName = eventNameArg(lowerer, member, args[0]!);
        const payload = args.slice(1).map((arg) => lowerer.lowerExpr(arg));
        return {
          kind: "seqExpr",
          stmts: [receiver, dynamicName, ...payload].map((expr) => ({
            kind: "exprStmt" as const,
            expr,
            loc: expr.loc,
          })),
          result: boolLit(false, loc),
          type: BOOL,
          loc,
        };
      }
      if (bridgesUnrestrictedName(lowerer, info, args[0]!)) {
        const name = eventNameArg(lowerer, member, args[0]!);
        return lowerFlexEmit(name, "computed-name", true);
      }
      computedEventPattern(lowerer, info, member, args[0]!);
      const name = eventNameArg(lowerer, member, args[0]!);
      return lowerFlexEmit(name);
    }
    const name = eventNameOf(lowerer, member, args[0]!);
    if (
      name !== "error" &&
      !META_EVENTS.has(name) &&
      streamForcedTuple(lowerer, info, name) === null &&
      (flexibleJsEvent(name, table.get(name)) ||
        computedPatterns(lowerer).some((pattern) => patternMatchesName(pattern, name)))
    )
      return lowerFlexEmit(
        eventNameExpr(name, loc),
        flexibleJsEvent(name, table.get(name)) ? "variable-arity" : "computed-name",
      );
    const receiver = lowerReceiver();
    if (name === "error") {
      // The special event: one %Error-rooted payload; no listener means the
      // runtime THROWS it (emitter.emitError, may-throw).
      const err = args.length === 2 ? lowerer.lowerExpr(args[1]!) : null;
      if (err === null || !rootsAtError(lowerer, err.type)) {
        // Any other payload, or another argument count: the arguments box
        // to dyn. With no 'error' listener the runtime throws Node's
        // ERR_UNHANDLED_ERROR (the payload's util.inspect in the message,
        // the payload as `context`); listeners receive the arguments as
        // given.
        if (emitOverrideAtOrAbove(info) || superRecv !== undefined) {
          lowerer.noLowering(
            `emit('error') with a non-Error payload through an emit override`,
            call,
            "the override specialization takes the event's one Error payload",
          );
        }
        const payload = args
          .slice(1)
          .map((arg, i) =>
            i === 0 && err !== null
              ? boxedPayload(lowerer, err, arg)
              : lowerer.lowerExprExpecting(arg, DYN),
          );
        return {
          kind: "libCall",
          fn: "emitter.emitErrorValue",
          args: [receiver, ...payload],
          type: BOOL,
          loc,
        };
      }
      return emitDispatchExpr(
        lowerer,
        info,
        name,
        [{ kind: "object", className: "%Error" }],
        receiver,
        [lowerer.upcastTo(err, "%Error")],
        superRecv?.cls,
        loc,
      );
    }
    // Stream 'data' rides the three-slot payload ABI: a user emit fills
    // the chunk's slot (bytes or string) and NULLs the others; any other
    // value is emitted as a checked-dynamic value, filling the slots by
    // its tag.
    const emitSides = streamSidesOf(lowerer, info);
    if (name === "data" && (emitSides === "r" || emitSides === "rw")) {
      if (args.length !== 2) {
        lowerer.noLowering(
          `emit('data') with ${args.length - 1} payload arguments`,
          call,
          "the event carries one chunk (a Buffer or string)",
        );
      }
      let chunk = lowerer.lowerExpr(args[1]!);
      if (
        !(chunk.type.kind === "bytes" && chunk.type.elem === "u8") &&
        chunk.type.kind !== "string"
      ) {
        if (
          chunk.type.kind === "func" ||
          (chunk.type.kind !== "dyn" &&
            !canConvertToDyn(
              chunk.type,
              (id) => lowerer.shapes.get(id),
              (id) => lowerer.unions.get(id),
            ))
        ) {
          lowerer.noLowering(
            `emit('data') with a '${lowerer.fmt(chunk.type)}' chunk`,
            args[1]!,
            "the chunk is a value that converts to a checked-dynamic value",
          );
        }
        chunk = lowerer.coerceToExpected(chunk, DYN);
      }
      return {
        kind: "libCall",
        fn: "emitter.emitData",
        args: [receiver, eventNameExpr(name, loc), chunk],
        type: BOOL,
        loc,
      };
    }
    const tuple = streamForcedTuple(lowerer, info, name) ?? tupleOf(lowerer, table, name, call);
    if (args.length - 1 !== tuple.length) {
      lowerer.noLowering(
        `emit('${name}') with ${args.length - 1} arguments where the event's tuple has ${tuple.length}`,
        call,
        "every emit site of one event name must supply the same argument tuple (listeners may declare a prefix)",
      );
    }
    const payload = args.slice(1).map((a, i) => lowerer.lowerExprExpecting(a, tuple[i]));
    return emitDispatchExpr(lowerer, info, name, tuple, receiver, payload, superRecv?.cls, loc);
  }

  // The pure-introspection members take ANY string-typed name — no tuple
  // is involved, so the literal rule has nothing to protect (a meta
  // listener naturally passes its name parameter along).
  if (member === "removeAllListeners") {
    if (args.length > 1) {
      lowerer.noLowering(`removeAllListeners with ${args.length} arguments`, call);
    }
    const all = args.length === 0;
    const receiver = lowerReceiver();
    const name = all ? strLit("", loc) : eventNameArg(lowerer, member, args[0]!);
    return {
      kind: "libCall",
      fn: "emitter.removeAll",
      args: [receiver, name, boolLit(all, loc)],
      type: receiver.type,
      loc,
    };
  }

  if (member === "listenerCount") {
    if (args.length !== 1 && args.length !== 2) {
      lowerer.noLowering(`listenerCount with ${args.length} arguments`, call);
    }
    const receiver = lowerReceiver();
    const name = eventNameArg(lowerer, member, args[0]!);
    if (args.length === 2) {
      // The fn filter matches by identity — the listener's own type is
      // its word; no tuple check is needed to count.
      const cb = lowerer.lowerExpr(args[1]!);
      if (cb.type.kind === "dyn") {
        return {
          kind: "libCall",
          fn: "emitter.countDyn",
          args: [receiver, name, cb],
          type: F64,
          loc,
        };
      }
      if (cb.type.kind !== "func") {
        lowerer.noLowering(`listenerCount with a non-function filter`, args[1]!);
      }
      return { kind: "libCall", fn: "emitter.countFn", args: [receiver, name, cb], type: F64, loc };
    }
    return { kind: "libCall", fn: "emitter.count", args: [receiver, name], type: F64, loc };
  }

  if (member === "listeners" || member === "rawListeners") {
    // listeners(): a fresh +1 closure array of the event's listeners in list
    // order, element-typed by the event's unified tuple: every registered
    // listener declared a typeEquals PREFIX of it, and calling one through
    // the full-tuple signature delivers exactly what emit would (extra
    // trailing arguments are ignored — JS's semantics, and the C calling
    // convention's). The event NAME must be a compile-time literal — the
    // element type depends on it. (rawListeners returns above with Node's
    // checked-dynamic Function[] list, where a once() registration answers
    // its wrapper.)
    if (args.length !== 1) {
      lowerer.noLowering(
        `${member} with ${args.length} arguments`,
        call,
        "the supported form is (eventName)",
      );
    }
    if (member === "rawListeners") {
      // Node types rawListeners as Function[] and its elements are the once
      // wrappers: the checked-dynamic array, where a wrapper answers Node's
      // name, .listener and direct-call semantics, is the honest form in
      // every lane.
      const receiver = lowerReceiver();
      return {
        kind: "libCall",
        fn: "emitter.rawListenersDyn",
        args: [receiver, eventNameArg(lowerer, member, args[0]!)],
        type: DYN,
        loc,
      };
    }
    if (
      literalEventName(lowerer, args[0]!) === null &&
      bridgesUnrestrictedName(lowerer, info, args[0]!)
    ) {
      // A runtime name: the untyped array, as through an untyped receiver.
      const receiver = lowerReceiver();
      return {
        kind: "libCall",
        fn: "emitter.listenersDyn",
        args: [receiver, eventNameArg(lowerer, member, args[0]!)],
        type: DYN,
        loc,
      };
    }
    const name = eventNameOf(lowerer, member, args[0]!);
    const sig = table.get(name);
    if (listenerArrayIsDyn(lowerer, name, sig)) {
      return dynListenerArray(lowerer, table, lowerReceiver(), name, call, loc, false);
    }
    if (sig?.dynListener || computedListenerMayHold(lowerer, name)) {
      // A dyn-adapted registration (or one under an unrestricted name) means
      // the runtime bucket holds functions of mixed shapes: the array is the
      // checked-dynamic one Node's untyped program sees, and its elements
      // are read and called through that lane.
      return {
        kind: "libCall",
        fn: "emitter.listenersDyn",
        args: [lowerReceiver(), eventNameExpr(name, loc)],
        type: DYN,
        loc,
      };
    }
    const tuple = tupleOf(lowerer, table, name, call);
    const receiver = lowerReceiver();
    return {
      kind: "libCall",
      fn: "emitter.listeners",
      args: [receiver, eventNameExpr(name, loc)],
      type: arrayOf({ kind: "func", params: tuple, ret: { kind: "void" } }),
      loc,
    };
  }

  if (member === "eventNames") {
    if (args.length !== 0) lowerer.noLowering(`eventNames with ${args.length} arguments`, call);
    const receiver = lowerReceiver();
    /* The registered keys: Node answers `(string | symbol)[]`, and a symbol
     * cannot ride a string array — the checked-dynamic array carries both. */
    return { kind: "libCall", fn: "emitter.names", args: [receiver], type: DYN, loc };
  }

  if (member === "setMaxListeners") {
    if (args.length !== 1)
      lowerer.noLowering(`setMaxListeners with ${args.length} arguments`, call);
    const receiver = lowerReceiver();
    if (lowerer.mapTypeOf(lowerer.typeOf(args[0]!))?.kind !== "f64") {
      // The invalid-input probes (string n, dyn helpers): Node's ladder
      // runs at runtime — ERR_INVALID_ARG_TYPE for non-numbers,
      // ERR_OUT_OF_RANGE below zero, and a well-typed dyn still applies.
      const raw = lowerer.lowerExpr(args[0]!);
      if (raw.type.kind === "dyn" || raw.kind === "unitLit" || lowerer.dynConvertible(raw.type)) {
        const n: IrExpr =
          raw.type.kind === "dyn" ? raw : { kind: "dynFrom", value: raw, type: DYN, loc };
        return {
          kind: "libCall",
          fn: "emitter.setMaxChk",
          args: [receiver, n],
          type: receiver.type,
          loc,
        };
      }
    }
    const n = lowerer.lowerExprExpecting(args[0]!, F64);
    return { kind: "libCall", fn: "emitter.setMax", args: [receiver, n], type: receiver.type, loc };
  }

  if (member === "getMaxListeners") {
    if (args.length !== 0)
      lowerer.noLowering(`getMaxListeners with ${args.length} arguments`, call);
    const receiver = lowerReceiver();
    return { kind: "libCall", fn: "emitter.getMax", args: [receiver], type: F64, loc };
  }

  return null;
}

/* ── emit overrides (`class Logged extends EventEmitter { emit(...) }`) ──
 * The one EventEmitter member a subclass may re-declare, in the FORWARDING
 * SHAPE: `emit(event: string, ...args: unknown[]): boolean` whose rest
 * parameter appears only as `super.emit(event, ...args)` in the method's
 * own body (`event` reads freely; writes to it would un-pin the forward's
 * name). The static story is per-event monomorphization, riding the same
 * program-global tuple table as every emit site: each event name that can
 * dispatch through the override gets one specialization method `emit:<e>`
 * — a REAL hierarchy method (vtable participation, override-exact ABI
 * `(this, ...tuple) => bool`), whose body is the user body with `event`
 * bound to the name and the super-forward lowered to the runtime emit (or
 * to the nearest override ancestor's specialization — JS's super chain).
 * Dispatch at emit sites is then the ordinary whole-program rule: a
 * receiver at-or-below an override class calls the specialization directly
 * (virtually when a deeper override exists); a receiver ABOVE every
 * override (a plain EventEmitter binding) routes through an interned
 * helper that tests the dynamic class per topmost override subtree
 * (preorder-interval instanceOf) and falls through to the runtime emit.
 * What stays out: the runtime's INTERNAL meta-event emission cannot route
 * through an override, so registering 'newListener'/'removeListener'
 * listeners fences while a comparable override exists (the registration
 * is the one observer); every other member keeps the override fence. */

export interface EmitOverrideRec {
  decl: ts.MethodDeclaration;
  eventSym: ts.Symbol;
  restSym: ts.Symbol;
}

/** The lowering context of one specialization body (lowerEmitOverrideSpec
 * sets it; lowerSuperMethodCall's forward interception reads it). */
export interface EmitSpecCtx {
  info: ClassInfo;
  event: string;
  tuple: IrType[];
  eventSym: ts.Symbol;
  restSym: ts.Symbol;
  tupleParams: IrLocal[];
}

/** One queued specialization: `%<class>.emit:<event>`, lowered in the
 * drive loop's fixpoint (its body can queue further specializations —
 * the super-forward chain — and generic instances). */
export interface EmitSpecRequest {
  info: ClassInfo;
  event: string;
  tuple: IrType[];
  /** Per-class body ordinal: bodies past the first suppress coverage
   * stats (one source method, many monomorphized copies). */
  ordinal: number;
}

/** Why a subclass `emit` declaration is NOT the forwarding shape, or null
 * when it conforms. Checked at class collection; the recorded override
 * then lowers per event with no further shape questions. */
export function emitOverrideShapeReason(
  lowerer: Lowerer,
  member: ts.MethodDeclaration,
): string | null {
  if (!member.body) return "the declaration has no body";
  if (member.asteriskToken !== undefined) return "generator methods cannot answer emit's boolean";
  if ((member as { questionToken?: ts.Node }).questionToken !== undefined)
    return "optional method declarations have no lowering";
  if (member.typeParameters !== undefined) return "the compiled shape declares no type parameters";
  for (const m of member.modifiers?.nodes ?? []) {
    if (m.kind === ts.SyntaxKind.AsyncKeyword)
      return "async methods answer a Promise, not emit's boolean";
    if (m.kind === ts.SyntaxKind.AbstractKeyword)
      return "abstract declarations have no body to lower";
    if (m.kind === ts.SyntaxKind.Decorator) return "decorated methods have no lowering";
  }
  if (member.parameters.nodes.length !== 2) return "it must declare exactly (event, ...args)";
  const p0 = member.parameters.nodes[0]!;
  const p1 = member.parameters.nodes[1]!;
  if (
    !ts.isIdentifier(p0.name) ||
    p0.dotDotDotToken !== undefined ||
    p0.questionToken !== undefined ||
    p0.initializer !== undefined ||
    (p0.modifiers?.nodes.length ?? 0) > 0
  ) {
    return "the event parameter must be a plain identifier";
  }
  if (
    !p1.dotDotDotToken ||
    !ts.isIdentifier(p1.name) ||
    p1.initializer !== undefined ||
    (p1.modifiers?.nodes.length ?? 0) > 0
  ) {
    return "the second parameter must be a plain rest parameter (...args)";
  }
  try {
    // TS: the event parameter must be annotated `string` (bivariance
    // admits it under the `string | symbol` base — symbols have no
    // lowering anyway). JS: unannotated is the only spelling (checker
    // `any`); the specialization binds it as the string it always is —
    // event names are compile-time literals program-wide.
    const p0T = lowerer.mapTypeOf(lowerer.typeOf(p0.name));
    const jsUnannotated =
      p0.type === undefined &&
      isJsSourceFile(ts.getSourceFileOfNode(member)) &&
      (p0T === null || p0T.kind === "dyn");
    if (p0T?.kind !== "string" && !jsUnannotated) {
      return "the event parameter must be typed 'string' (symbol event names have no lowering)";
    }
    const sig = lowerer.checker.getSignatureFromDeclaration(member);
    const ret = sig ? lowerer.mapTypeOf(lowerer.checker.getReturnTypeOfSignature(sig)) : null;
    if (ret?.kind !== "bool") {
      return "every code path must return a boolean (emit's contract)";
    }
  } catch {
    return "its signature does not resolve statically";
  }
  const eventSym = lowerer.checker.getSymbolAtLocation(p0.name);
  const restSym = lowerer.checker.getSymbolAtLocation(p1.name);
  if (!eventSym || !restSym) return "its parameters do not resolve statically";
  let reason: string | null = null;
  const visit = (n: ts.Node): void => {
    if (reason !== null) return;
    if (ts.isIdentifier(n)) {
      let s: ts.Symbol | undefined;
      try {
        s = lowerer.checker.getSymbolAtLocation(n) ?? undefined;
      } catch {
        s = undefined;
      }
      if (s === restSym && !isEmitForwardSpread(lowerer, member, n, eventSym)) {
        reason =
          "the rest parameter may only forward through super.emit(event, ...args) in the method's own body";
      } else if (s === eventSym && n !== p0.name && isWriteTarget(n)) {
        reason =
          "the event parameter cannot be reassigned (the forward's event name must stay pinned)";
      }
    }
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(member.body, visit);
  return reason;
}

/** True when this rest-parameter reference is exactly the forward spread:
 * `super.emit(<event param>, ...<this identifier>)`, two arguments, sitting
 * in the override method's OWN body (a nested function could not reach the
 * specialization's tuple parameters). */
function isEmitForwardSpread(
  lowerer: Lowerer,
  method: ts.MethodDeclaration,
  id: ts.Identifier,
  eventSym: ts.Symbol,
): boolean {
  const sp = id.parent;
  if (!ts.isSpreadElement(sp) || sp.expression !== id) return false;
  const call = sp.parent;
  if (
    !ts.isCallExpression(call) ||
    call.arguments.nodes.length !== 2 ||
    call.arguments.nodes[1] !== sp
  )
    return false;
  const callee = call.expression;
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.expression.kind !== ts.SyntaxKind.SuperKeyword ||
    callee.name.text !== "emit"
  ) {
    return false;
  }
  const a0 = call.arguments.nodes[0]!;
  if (!ts.isIdentifier(a0)) return false;
  try {
    if (lowerer.checker.getSymbolAtLocation(a0) !== eventSym) return false;
  } catch {
    return false;
  }
  for (let p: ts.Node | undefined = call.parent; p; p = p.parent) {
    if (p === method) return true;
    if (
      ts.isArrowFunction(p) ||
      ts.isFunctionExpression(p) ||
      ts.isFunctionDeclaration(p) ||
      ts.isMethodDeclaration(p) ||
      ts.isConstructorDeclaration(p) ||
      ts.isGetAccessor(p) ||
      ts.isSetAccessor(p) ||
      ts.isClassDeclaration(p) ||
      ts.isClassExpression(p)
    ) {
      return false;
    }
  }
  return false;
}

/** True when the identifier sits in a WRITE position: assignment target
 * (destructuring patterns included — the climb crosses array/object
 * literal layers), ++/--, or a for-in/of initializer. */
function isWriteTarget(id: ts.Identifier): boolean {
  let n: ts.Node = id;
  for (;;) {
    const p: ts.Node | undefined = n.parent;
    if (ts.isBinaryExpression(p)) {
      const k = p.operatorToken.kind;
      return (
        p.left === n && k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment
      );
    }
    if (ts.isPostfixUnaryExpression(p) || ts.isPrefixUnaryExpression(p)) {
      return (
        (p.operator === ts.SyntaxKind.PlusPlusToken ||
          p.operator === ts.SyntaxKind.MinusMinusToken) &&
        p.operand === n
      );
    }
    if (ts.isForOfStatement(p) || ts.isForInStatement(p)) return p.initializer === n;
    if (
      ts.isParenthesizedExpression(p) ||
      ts.isArrayLiteralExpression(p) ||
      ts.isSpreadElement(p) ||
      ts.isSpreadAssignment(p) ||
      ts.isShorthandPropertyAssignment(p) ||
      ts.isObjectLiteralExpression(p) ||
      (ts.isPropertyAssignment(p) && p.initializer === n)
    ) {
      n = p;
      continue;
    }
    return false;
  }
}

/** The nearest class at-or-above `info` declaring an emit override. */
export function emitOverrideAtOrAbove(info: ClassInfo | null | undefined): ClassInfo | null {
  for (let c: ClassInfo | null = info ?? null; c; c = c.base) {
    if (c.emitOverride) return c;
  }
  return null;
}

/** Every STRICT descendant of `info` declaring an emit override. */
function collectEmitOverridesBelow(info: ClassInfo, out: ClassInfo[]): void {
  for (const s of info.subclasses) {
    if (s.emitOverride) out.push(s);
    collectEmitOverridesBelow(s, out);
  }
}

/** The topmost override classes strictly below `info` (deeper overrides
 * intercept these through the vtable — one interval test each covers a
 * whole override subtree). */
function topmostEmitOverridesBelow(info: ClassInfo): ClassInfo[] {
  const out: ClassInfo[] = [];
  const walk = (c: ClassInfo): void => {
    for (const s of c.subclasses) {
      if (s.emitOverride) out.push(s);
      else walk(s);
    }
  };
  walk(info);
  return out;
}

/** An emit-override class COMPARABLE to `info` (ancestor-or-self or
 * descendant — a dynamic instance under this static type could dispatch
 * through it), or null. The meta-registration fence's test. */
function emitOverrideComparable(info: ClassInfo): ClassInfo | null {
  const above = emitOverrideAtOrAbove(info);
  if (above) return above;
  const below: ClassInfo[] = [];
  collectEmitOverridesBelow(info, below);
  return below[0] ?? null;
}

/** Interns the specialization `%<class>.emit:<event>`: registers the
 * method on the class (vtable participation — the ABI is `(this, ...tuple)
 * => bool` for every declarer of one event, override-exact by
 * construction) and queues the body for the drive loop's fixpoint. */
function ensureEmitSpec(lowerer: Lowerer, info: ClassInfo, event: string, tuple: IrType[]): void {
  const mName = `emit:${event}`;
  const key = `%${info.def.name}.${mName}`;
  if (lowerer.emitSpecDone.has(key)) return;
  lowerer.emitSpecDone.add(key);
  if (!info.methods.has(mName)) {
    info.methods.set(mName, {
      params: tuple.map((t) => ({ type: t, mode: "required" as const })),
      ret: BOOL,
    });
    // Specializations sit in the method list sorted by event name, so the
    // class table does not depend on which body asked for one first.
    const methods = (info.def.methods ??= []);
    const after = methods.findIndex((m) => m.startsWith("emit:") && m > mName);
    if (after < 0) methods.push(mName);
    else methods.splice(after, 0, mName);
  }
  const ordinal = lowerer.emitSpecQueue.filter((q) => q.info === info).length;
  lowerer.emitSpecQueue.push({ info, event, tuple, ordinal });
}

/** One specialization body: the override method's statements lowered with
 * `event` bound to the name and hidden tuple parameters standing in for
 * the rest parameter (readable ONLY through the super-forward, which the
 * collection shape check guaranteed). */
export function lowerEmitOverrideSpec(lowerer: Lowerer, req: EmitSpecRequest): IrFunction | null {
  const { info, event, tuple, ordinal } = req;
  const ov = info.emitOverride;
  if (!ov?.decl.body) return null;
  const className = info.def.name;
  const thisType: IrType = { kind: "object", className };
  const prevClass = lowerer.currentClass;
  const prevSpec = lowerer.emitSpecCtx;
  const prevSuppress = lowerer.suppressStats;
  lowerer.currentClass = info;
  lowerer.suppressStats = prevSuppress || ordinal > 0;
  lowerer.fnStack.push(newFnCtx(false, null, null, BOOL));
  try {
    const loc = locOf(ov.decl);
    const thisLocal = lowerer.declareThis(thisType);
    const params: IrParam[] = [{ localId: thisLocal.id, name: "this", type: thisType }];
    const tupleParams: IrLocal[] = tuple.map((t, i) => {
      const p = lowerer.declareHiddenLocal(`%ee${i}`, t);
      params.push({ localId: p.id, name: `%ee${i}`, type: t });
      return p;
    });
    const eventDecl = ov.decl.parameters.nodes[0]!;
    const eventLocal = lowerer.declareLocal(
      eventDecl.name,
      ts.isIdentifier(eventDecl.name) ? eventDecl.name.text : "event",
      STRING,
      true,
    );
    const prologue: IrStmt[] = [
      { kind: "varDecl", localId: eventLocal.id, init: eventNameExpr(event, loc), loc },
    ];
    lowerer.emitSpecCtx = {
      info,
      event,
      tuple,
      eventSym: ov.eventSym,
      restSym: ov.restSym,
      tupleParams,
    };
    const body = [...prologue, ...lowerer.lowerStmts(ov.decl.body.statements.nodes)];
    return {
      name: `%${className}.emit:${event}`,
      params,
      returnType: BOOL,
      locals: lowerer.ctx.locals,
      body,
      loc,
    };
  } finally {
    lowerer.emitSpecCtx = prevSpec;
    lowerer.fnStack.pop();
    lowerer.currentClass = prevClass;
    lowerer.suppressStats = prevSuppress;
  }
}

/** The specialization body's `super.emit(event, ...args)` — matched
 * BEFORE the general super lowering (the event name is this
 * specialization's, not a source literal). The target is the nearest
 * override ancestor's specialization (JS's super chain) or the runtime
 * emit. Null when the call is not the forward (a literal-name super.emit
 * rides the general super-emitter route). */
export function emitSpecSuperForward(
  lowerer: Lowerer,
  call: ts.CallExpression,
  memberName: string,
): IrExpr | null {
  const ctx = lowerer.emitSpecCtx;
  if (!ctx || memberName !== "emit" || call.arguments.nodes.length !== 2) return null;
  const a0 = call.arguments.nodes[0]!;
  const a1 = call.arguments.nodes[1]!;
  if (!ts.isIdentifier(a0) || !ts.isSpreadElement(a1) || !ts.isIdentifier(a1.expression))
    return null;
  if (lowerer.checker.getSymbolAtLocation(a0) !== ctx.eventSym) return null;
  if (lowerer.checker.getSymbolAtLocation(a1.expression) !== ctx.restSym) return null;
  const loc = locOf(call);
  const thisLocal = lowerer.resolveThis();
  if (!thisLocal) return null;
  const thisRef: IrExpr = { kind: "varRef", localId: thisLocal.id, type: thisLocal.type, loc };
  const payload: IrExpr[] = ctx.tupleParams.map((p) => ({
    kind: "varRef",
    localId: p.id,
    type: p.type,
    loc,
  }));
  const anc = emitOverrideAtOrAbove(ctx.info.base);
  if (anc) {
    ensureEmitSpec(lowerer, anc, ctx.event, ctx.tuple);
    const callee = `%${anc.def.name}.emit:${ctx.event}`;
    lowerer.noteEdge(callee);
    return {
      kind: "call",
      callee,
      args: [lowerer.upcastTo(thisRef, anc.def.name), ...payload],
      type: BOOL,
      loc,
    };
  }
  if (ctx.event === "error") {
    return {
      kind: "libCall",
      fn: "emitter.emitError",
      args: [thisRef, eventNameExpr(ctx.event, loc), payload[0]!],
      type: BOOL,
      loc,
    };
  }
  return {
    kind: "libCall",
    fn: "emitter.emit",
    args: [thisRef, eventNameExpr(ctx.event, loc), ...payload],
    type: BOOL,
    loc,
  };
}

/** `super.<member>(...)` over an emitter-rooted base — the emitter spoke
 * with the current method's `this` as the receiver and STATIC dispatch
 * (an emit override at-or-below the lexical class never answers a super
 * call — JS's prototype-chain rule). */
export function lowerEmitterSuperCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  cls: ClassInfo,
  memberName?: string,
): IrExpr | null {
  const thisLocal = lowerer.resolveThis();
  if (!thisLocal) return null;
  const loc = locOf(call);
  const thisRef: IrExpr = { kind: "varRef", localId: thisLocal.id, type: thisLocal.type, loc };
  return lowerEmitterMethodCall(
    lowerer,
    call,
    access,
    cls,
    { thisRef, cls },
    undefined,
    memberName,
  );
}

/** A typed emit that may also reach a listener registered through an
 * untyped value with no typed form (an erased registration under a name
 * the event table did not bridge). The dispatch converts the emitted
 * tuple to checked-dynamic arguments ONLY when such a listener is there:
 *
 *   %emitter.typedEmit.<...>(r, a0, ...) {
 *     if (emitter.hasDyn(r, name)) return emitter.emitMixed(r, name, k, <boxed a0...>, a0...);
 *     return emitter.emit(r, name, a0...);
 *   }
 *
 * The receiver and payloads evaluate once, as the helper's arguments; the
 * typed adapter path inside the runtime still runs first for typed
 * listeners. Null when a payload has no checked-dynamic conversion (the
 * emit site keeps the plain typed call, whose listener forms the event
 * table saw are all typed). */
function typedEmitWithDynArgs(
  lowerer: Lowerer,
  receiver: IrExpr,
  name: string,
  args: IrExpr[],
  loc: SrcLoc,
): IrExpr | null {
  const recvT = receiver.type;
  const getRecord = (id: string) => lowerer.shapes.get(id);
  const getUnion = (id: string) => lowerer.unions.get(id);
  if (!args.every((a) => a.type.kind === "dyn" || canConvertToDyn(a.type, getRecord, getUnion)))
    return null;
  const key = `emitter.typedEmit:${typeKey(recvT)}:${name}:${args.map((a) => typeKey(a.type)).join(",")}`;
  let helper = lowerer.arrHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%emitter.typedEmit", key);
    lowerer.arrHofHelpers.set(key, helper);
    const params: IrParam[] = [
      { localId: "r.0", name: "r", type: recvT },
      ...args.map((a, i) => ({ localId: `a${i}.0`, name: `a${i}`, type: a.type })),
    ];
    const locals: IrLocal[] = params.map((p) => ({
      id: p.localId,
      name: p.name,
      type: p.type,
      mutable: false,
    }));
    const r = varRef("r.0", recvT, loc);
    const n = eventNameExpr(name, loc);
    const argRefs = args.map((a, i) => varRef(`a${i}.0`, a.type, loc));
    const boxed = argRefs.map((a) => {
      const value = lowerer.coerceToExpected(a, DYN);
      if (!typeEquals(value.type, DYN)) return null;
      return value;
    });
    if (boxed.every((b) => b !== null)) {
      lowerer.liftedFns.push({
        name: helper,
        params,
        returnType: BOOL,
        locals,
        body: [
          {
            kind: "if",
            cond: { kind: "libCall", fn: "emitter.hasDyn", args: [r, n], type: BOOL, loc },
            then: [
              {
                kind: "return",
                value: {
                  kind: "libCall",
                  fn: "emitter.emitMixed",
                  args: [
                    r,
                    n,
                    { kind: "numLit", value: args.length, type: F64, loc },
                    ...boxed.map((b) => b!),
                    ...argRefs,
                  ],
                  type: BOOL,
                  loc,
                },
                loc,
              },
            ],
            else_: null,
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn: "emitter.emit",
              args: [r, n, ...argRefs],
              type: BOOL,
              loc,
            },
            loc,
          },
        ],
        loc,
      });
    } else {
      // A payload the static→dyn boundary cannot write: leave the site on
      // the plain typed emit rather than building an unreachable helper.
      lowerer.arrHofHelpers.delete(key);
      return null;
    }
  }
  return { kind: "call", callee: helper, args: [receiver, ...args], type: BOOL, loc };
}

/** One emit site's dispatch: the plain runtime libCall when no override
 * is comparable to the receiver's static class; a direct or virtual
 * specialization call when an override sits at-or-above it; an interned
 * instanceOf-branch helper when overrides exist only strictly below
 * (evaluating receiver and payload exactly once as its arguments). */
function emitDispatchExpr(
  lowerer: Lowerer,
  info: ClassInfo,
  name: string,
  tuple: IrType[],
  receiver: IrExpr,
  payload: IrExpr[],
  superOf: ClassInfo | undefined,
  loc: SrcLoc,
): IrExpr {
  const method = `emit:${name}`;
  const runtime = (recv: IrExpr, args: IrExpr[]): IrExpr => {
    if (name === "error") {
      return {
        kind: "libCall",
        fn: "emitter.emitError",
        args: [recv, eventNameExpr(name, loc), args[0]!],
        type: BOOL,
        loc,
      };
    }
    return (
      typedEmitWithDynArgs(lowerer, recv, name, args, loc) ?? {
        kind: "libCall",
        fn: "emitter.emit",
        args: [recv, eventNameExpr(name, loc), ...args],
        type: BOOL,
        loc,
      }
    );
  };
  if (superOf !== undefined) {
    // super.emit: the nearest override STRICTLY ABOVE the lexical class.
    const anc = emitOverrideAtOrAbove(superOf.base);
    if (!anc) return runtime(receiver, payload);
    ensureEmitSpec(lowerer, anc, name, tuple);
    const callee = `%${anc.def.name}.${method}`;
    lowerer.noteEdge(callee);
    return {
      kind: "call",
      callee,
      args: [lowerer.upcastTo(receiver, anc.def.name), ...payload],
      type: BOOL,
      loc,
    };
  }
  const above = emitOverrideAtOrAbove(info);
  const below: ClassInfo[] = [];
  collectEmitOverridesBelow(info, below);
  if (!above && below.length === 0) return runtime(receiver, payload);
  // Every override class an instance at this site could dispatch through
  // gets the event's specialization (descendants intercept via the vtable;
  // the super-forward chain above `above` is ensured as each body lowers).
  if (above) ensureEmitSpec(lowerer, above, name, tuple);
  for (const c of below) ensureEmitSpec(lowerer, c, name, tuple);
  if (above) {
    if (below.length > 0) {
      lowerer.noteVirtualEdge(info, method);
      return {
        kind: "virtualCall",
        className: info.def.name,
        method,
        args: [receiver, ...payload],
        type: BOOL,
        loc,
      };
    }
    const callee = `%${above.def.name}.${method}`;
    lowerer.noteEdge(callee);
    return {
      kind: "call",
      callee,
      args: [lowerer.upcastTo(receiver, above.def.name), ...payload],
      type: BOOL,
      loc,
    };
  }
  // Overrides only strictly below: the interned dispatch helper.
  const recvT = receiver.type;
  const key = `emitter.emitDispatch:${typeKey(recvT)}:${name}`;
  let helper = lowerer.arrHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%emitter.emitDispatch", key);
    lowerer.arrHofHelpers.set(key, helper);
    const params: IrParam[] = [
      { localId: "r.0", name: "r", type: recvT },
      ...tuple.map((t, i) => ({ localId: `a${i}.0`, name: `a${i}`, type: t })),
    ];
    const locals: IrLocal[] = params.map((p) => ({
      id: p.localId,
      name: p.name,
      type: p.type,
      mutable: false,
    }));
    const rRef = (): IrExpr => ({ kind: "varRef", localId: "r.0", type: recvT, loc });
    const argRefs = (): IrExpr[] =>
      tuple.map((t, i) => ({ kind: "varRef", localId: `a${i}.0`, type: t, loc }));
    const body: IrStmt[] = [];
    for (const o of topmostEmitOverridesBelow(info)) {
      const oT: IrType = { kind: "object", className: o.def.name };
      const down: IrExpr = { kind: "downcast", value: rRef(), type: oT, loc };
      const oBelow: ClassInfo[] = [];
      collectEmitOverridesBelow(o, oBelow);
      let target: IrExpr;
      if (oBelow.length > 0) {
        lowerer.noteVirtualEdge(o, method);
        target = {
          kind: "virtualCall",
          className: o.def.name,
          method,
          args: [down, ...argRefs()],
          type: BOOL,
          loc,
        };
      } else {
        const callee = `%${o.def.name}.${method}`;
        lowerer.noteEdge(callee);
        target = { kind: "call", callee, args: [down, ...argRefs()], type: BOOL, loc };
      }
      body.push({
        kind: "if",
        cond: { kind: "instanceOf", value: rRef(), className: o.def.name, type: BOOL, loc },
        then: [{ kind: "return", value: target, loc }],
        else_: null,
        loc,
      });
    }
    body.push({ kind: "return", value: runtime(rRef(), argRefs()), loc });
    lowerer.liftedFns.push({ name: helper, params, returnType: BOOL, locals, body, loc });
  }
  return { kind: "call", callee: helper, args: [receiver, ...payload], type: BOOL, loc };
}

/* ── `on` overrides (`class Fwd extends EventEmitter { on(...) }`) ──────
 * Registration is the emitter member a subclass may re-declare in the
 * FORWARDING SHAPE: `on(event: string, listener: T): this`, whose body
 * registers through `super.on(event, listener)` (and may log, count, or
 * wrap first). The body is NOT per-event monomorphized: both parameters
 * are ordinary values (a string and a function value), so ONE real slot
 * method `on:override(this, event, listener)` carries it, and the
 * `super.on(event, listener)` forward lowers to the runtime's
 * checked-dynamic any-name registration — the typed adapter of each event
 * whose tuple the program fixed, the checked-dynamic thunk otherwise —
 * exactly the shape Node's own `on` stores for a listener of that type.
 * Dispatch at registration sites is the usual whole-program rule: a
 * receiver at-or-below an override class calls the override (virtually
 * when a deeper override exists); a receiver ABOVE every override routes
 * through an interned helper that tests the dynamic class per topmost
 * override subtree and registers through the checked-dynamic any-name lane
 * otherwise. What stays out: `once`, because Node's `once` registers
 * through `this.on` — the wrapper Node builds would have to reach the
 * override — so the call is rejected at lowering; and
 * `addListener`/`prependOnceListener`, which Node's prototype routes
 * through the BASE functions, so they do not dispatch through an override
 * either. */

/** The slot every `on` override class declares (`%C.on:override`). */
export const ON_OVERRIDE_METHOD = "on:override";

export interface OnOverrideRec {
  decl: ts.MethodDeclaration;
  eventSym: ts.Symbol;
  listenerSym: ts.Symbol;
  /** The listener parameter's declared type: a function type, or a
   * checked-dynamic value for a JS class or an `any`-typed annotation. */
  listenerType: IrType;
  /** The slot's result ABI: the TOPMOST override class's instance type, so
   * every declarer of a chain shares one signature (a deeper override's
   * receiver converts up to it). */
  ret: IrType;
}

/** The lowering context of one `on` override body (lowerOnOverrideMember
 * sets it; the `super.on(event, listener)` interception reads it). */
export interface OnOverrideCtx {
  info: ClassInfo;
  ret: IrType;
  eventSym: ts.Symbol;
  listenerSym: ts.Symbol;
}

function instanceTypeOf(info: ClassInfo): IrType {
  return { kind: "object", className: info.def.name };
}

/** The nearest class at-or-above `info` declaring an `on` override. */
export function onOverrideAtOrAbove(info: ClassInfo | null | undefined): ClassInfo | null {
  for (let c: ClassInfo | null = info ?? null; c; c = c.base) if (c.onOverride) return c;
  return null;
}

/** Every STRICT descendant of `info` declaring an `on` override. */
function collectOnOverridesBelow(info: ClassInfo, out: ClassInfo[]): void {
  for (const s of info.subclasses) {
    if (s.onOverride) out.push(s);
    collectOnOverridesBelow(s, out);
  }
}

/** The TOPMOST override classes strictly below `info` (deeper overrides
 * intercept these through the vtable — one interval test each covers a
 * whole override subtree). */
function topmostOnOverridesBelow(info: ClassInfo): ClassInfo[] {
  const out: ClassInfo[] = [];
  const walk = (c: ClassInfo): void => {
    for (const s of c.subclasses) {
      if (s.onOverride) out.push(s);
      else walk(s);
    }
  };
  walk(info);
  return out;
}

/** An `on` override class COMPARABLE to `info` (ancestor-or-self or
 * descendant — a dynamic instance under this static type could dispatch
 * through it), or null. The `once` registration fence's test. */
export function onOverrideComparable(info: ClassInfo): ClassInfo | null {
  const above = onOverrideAtOrAbove(info);
  if (above) return above;
  const below: ClassInfo[] = [];
  collectOnOverridesBelow(info, below);
  return below[0] ?? null;
}

/** Why a subclass `on` declaration is NOT the forwarding shape, or null when
 * it conforms. Checked at class collection; the recorded override then
 * lowers as the class's `on:override` slot method. */
export function onOverrideShapeReason(
  lowerer: Lowerer,
  member: ts.MethodDeclaration,
): string | null {
  if (!member.body) return "the declaration has no body";
  if (member.asteriskToken !== undefined) return "generator methods cannot answer on's receiver";
  if ((member as { questionToken?: ts.Node }).questionToken !== undefined)
    return "optional method declarations have no lowering";
  if (member.typeParameters !== undefined) return "the compiled shape declares no type parameters";
  for (const m of member.modifiers?.nodes ?? []) {
    if (m.kind === ts.SyntaxKind.AsyncKeyword)
      return "async methods answer a Promise, not on's receiver";
    if (m.kind === ts.SyntaxKind.AbstractKeyword)
      return "abstract declarations have no body to lower";
    if (m.kind === ts.SyntaxKind.Decorator) return "decorated methods have no lowering";
  }
  if (member.parameters.nodes.length !== 2) return "it must declare exactly (event, listener)";
  const p0 = member.parameters.nodes[0]!;
  const p1 = member.parameters.nodes[1]!;
  for (const p of [p0, p1]) {
    if (
      !ts.isIdentifier(p.name) ||
      p.dotDotDotToken !== undefined ||
      p.questionToken !== undefined ||
      p.initializer !== undefined ||
      (p.modifiers?.nodes.length ?? 0) > 0
    ) {
      return "both parameters must be plain identifiers";
    }
  }
  // Node's `on` answers the receiver; a body that returns something else
  // would send a different value to every registration site.
  if (member.type !== undefined) {
    if (member.type.kind !== ts.SyntaxKind.ThisType)
      return "its result must be 'this' (on answers the receiver)";
  } else if (!isJsSourceFile(ts.getSourceFileOfNode(member))) {
    return "its result must be 'this' (on answers the receiver)";
  }
  try {
    // TS: the event parameter must be annotated `string` (bivariance admits
    // it under the `string | symbol` base — symbols have no lowering). JS:
    // unannotated is the only spelling, and the checker answers `any`.
    const eT = lowerer.mapTypeOf(lowerer.typeOf(p0.name));
    const jsUnannotated =
      p0.type === undefined &&
      isJsSourceFile(ts.getSourceFileOfNode(member)) &&
      (eT === null || eT.kind === "dyn");
    if (eT?.kind !== "string" && !jsUnannotated) {
      return "the event parameter must be typed 'string' (symbol event names have no lowering)";
    }
    const lT = lowerer.mapTypeOf(lowerer.typeOf(p1.name));
    // A JavaScript class cannot annotate the listener; the override body
    // treats it as the checked-dynamic function Node stores anyway.
    const jsListener =
      p1.type === undefined &&
      isJsSourceFile(ts.getSourceFileOfNode(member)) &&
      (lT === null || lT.kind === "dyn");
    if (!jsListener && (lT === null || (lT.kind !== "func" && lT.kind !== "dyn"))) {
      return "the listener parameter must be a function type";
    }
  } catch {
    return "its signature does not resolve statically";
  }
  return null;
}

/** The recorded override of a conforming declaration, or null when its
 * parameters do not resolve. `className` is the class being collected (its
 * instances are the slot's result unless an ancestor override pins the
 * ABI). */
export function onOverrideRecOf(
  lowerer: Lowerer,
  member: ts.MethodDeclaration,
  base: ClassInfo | null,
  className: string,
): OnOverrideRec | null {
  const p0 = member.parameters.nodes[0]!;
  const p1 = member.parameters.nodes[1]!;
  if (!ts.isIdentifier(p0.name) || !ts.isIdentifier(p1.name)) return null;
  const eventSym = lowerer.checker.getSymbolAtLocation(p0.name);
  const listenerSym = lowerer.checker.getSymbolAtLocation(p1.name);
  if (!eventSym || !listenerSym) return null;
  try {
    const mapped = lowerer.mapTypeOf(lowerer.typeOf(p1.name));
    // A JavaScript class's unannotated listener registers as the
    // checked-dynamic function value Node stores.
    const listenerType: IrType = mapped !== null && mapped.kind !== "dyn" ? mapped : DYN;
    const above = onOverrideAtOrAbove(base);
    const ret: IrType =
      above?.onOverride !== undefined ? above.onOverride.ret : { kind: "object", className };
    return { decl: member, eventSym, listenerSym, listenerType, ret };
  } catch {
    return null;
  }
}

/** Whether the checker types the `super.on(event, listener)` expression as
 * `info`'s instance (the derived `this` TypeScript assigns through
 * EventEmitter's polymorphic result). Only then does a consumer expect the
 * derived view; a JavaScript call, or a call typed by a JavaScript
 * ancestor's own result, keeps the ancestor ABI. */
function superOnReadsDerivedView(
  lowerer: Lowerer,
  call: ts.CallExpression,
  info: ClassInfo,
): boolean {
  const checked = lowerer.mapTypeOf(lowerer.typeOf(call));
  return checked?.kind === "object" && checked.className === info.def.name;
}

/** Whether the checker types an `on` registration's result as the
 * receiver's own static class — the derived `this` TypeScript assigns through
 * a polymorphic override chain. Only then does the call site hold the derived
 * view; any other checked result (an ancestor class, or the checked-dynamic
 * value of an `any`-inferring JavaScript body) is the slot ABI's own type. */
function onReadsReceiverView(lowerer: Lowerer, call: ts.CallExpression, receiver: IrType): boolean {
  const checked = lowerer.mapTypeOf(lowerer.typeOf(call));
  return (
    checked?.kind === "object" &&
    receiver.kind === "object" &&
    checked.className === receiver.className
  );
}

/** Whether an `on` registration's value is discarded: an expression
 * statement, a `void` operand, every comma operand but the last, a `for`
 * header's initializer or incrementor, through any parentheses. Only then may
 * the lowering keep the override's own result ABI instead of the receiver view
 * the checker assigned to the call (the `super.on` forward and an ordinary
 * `recv.on(...)` call both ask this). */
function onResultIsDiscarded(call: ts.CallExpression): boolean {
  let node: ts.Node = call;
  for (;;) {
    const parent = node.parent;
    if (parent === undefined) return false;
    // Parentheses pass the value through unchanged.
    if (ts.isParenthesizedExpression(parent)) {
      node = parent;
      continue;
    }
    // `void` evaluates its operand for effect alone, wherever the resulting
    // undefined goes.
    if (ts.isVoidExpression(parent)) return true;
    // Every comma operand but the last runs for effect; the last supplies the
    // comma expression's value.
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      if (parent.left === node) return true;
      node = parent;
      continue;
    }
    // A `for` header runs its initializer and incrementor for effect; its
    // condition is read.
    if (ts.isForStatement(parent))
      return parent.initializer === node || parent.incrementor === node;
    return ts.isExpressionStatement(parent);
  }
}

/** The `super.on(event, listener)` forward inside an `on` override's body —
 * matched BEFORE the general super lowering (both arguments are the
 * override's own parameters, so the registration name and listener are the
 * caller's values). Registers through the runtime's any-name bridge, which
 * keeps Node's contract for every event name: the typed adapter where the
 * program fixed a tuple, the checked-dynamic thunk otherwise, and
 * 'error'/meta-event behavior for those names. Null when the call is not
 * that forward (a literal-name `super.on` rides the general super route). */
export function onOverrideSuperForward(
  lowerer: Lowerer,
  cls: ClassInfo,
  call: ts.CallExpression,
  thisRef: IrExpr,
  memberName: string,
  args: readonly ts.Expression[],
  loc: SrcLoc,
): IrExpr | null {
  const ctx = lowerer.onOverrideCtx;
  if (!ctx || ctx.info !== cls || memberName !== "on" || args.length !== 2) return null;
  const a0 = args[0]!;
  const a1 = args[1]!;
  if (!ts.isIdentifier(a0) || !ts.isIdentifier(a1)) return null;
  if (lowerer.checker.getSymbolAtLocation(a0) !== ctx.eventSym) return null;
  if (lowerer.checker.getSymbolAtLocation(a1) !== ctx.listenerSym) return null;
  // JS's super walk: the nearest override STRICTLY ABOVE the lexical class
  // answers the forward (statically — a deeper override never does), and
  // only above every override does the runtime registration run.
  const ancestor = onOverrideAtOrAbove(ctx.info.base);
  if (ancestor !== null) {
    const ov = ancestor.onOverride!;
    const listener = listenerSlotValue(lowerer, lowerer.lowerExpr(a1), ov, ancestor, a1);
    lowerer.noteEdge(`%${ancestor.def.name}.${ON_OVERRIDE_METHOD}`);
    const value: IrExpr = {
      kind: "call",
      callee: `%${ancestor.def.name}.${ON_OVERRIDE_METHOD}`,
      args: [lowerer.upcastTo(thisRef, ancestor.def.name), lowerer.lowerExpr(a0), listener],
      type: ov.ret,
      loc,
    };
    const slotView = asSlotRet(value, ctx.ret, lowerer);
    // A discarded result needs no derived view (and the `downcast` that
    // provides one aborts the process when the ancestor answered a
    // replacement object). A used result keeps the ancestor ABI unless the
    // checker types the call as the lexical class: TypeScript assigns
    // EventEmitter's polymorphic `this` through a TypeScript override chain,
    // while a JavaScript call (or one typed by a JavaScript ancestor's own
    // result) carries the checked-dynamic value the checker inferred.
    if (onResultIsDiscarded(call) || !superOnReadsDerivedView(lowerer, call, ctx.info))
      return slotView;
    // Narrowing to the lexical class is valid only when the invoked override
    // answers the receiver. A JavaScript declaration above may return a
    // replacement instance for a runtime-selected event, which the
    // `downcast` would reject by aborting; refuse the unprovable narrowing at
    // compile time instead.
    if (!onOverrideAnswersReceiver(lowerer, ancestor, new Set())) {
      lowerer.unsupported(
        "SC1090",
        call,
        `using the result of 'super.on' as the derived 'this' where the 'on' override of '${ancestor.def.jsName || ancestor.def.name}' may answer a replacement object (its JavaScript body can return a value other than the receiver)`,
        "discard the result and return 'this', or declare the ancestor override's result as 'this'",
      );
    }
    return asThisView(lowerer, slotView, ctx.info, loc);
  }
  // The any-name bridge fires 'newListener'/'removeListener' inside the
  // runtime, past a compiled emit override. Node's base on calls this.emit
  // for those meta events, so the override would run; the site is rejected
  // when a comparable class overrides emit, exactly like the computed-name
  // registration sites above.
  const emitOv = emitOverrideComparable(ctx.info);
  if (emitOv !== null) {
    lowerer.noLowering(
      `'super.on' while '${emitOv.def.jsName || emitOv.def.name}' overrides emit`,
      call,
      "the runtime fires meta events internally, which cannot route through an emit override",
    );
  }
  const name = lowerer.lowerExpr(a0);
  const value = lowerFlexListenerCall(
    lowerer,
    "on",
    name,
    thisRef,
    a1,
    true,
    false,
    false,
    loc,
    "emitter.onAny",
    true,
  );
  // The runtime `on` answers the receiver, so a call the checker types as
  // the lexical class may carry the derived view; a discarded result and any
  // other checked type keep the slot ABI.
  const slotView = asSlotRet(value, ctx.ret, lowerer);
  if (onResultIsDiscarded(call) || !superOnReadsDerivedView(lowerer, call, ctx.info))
    return slotView;
  return asThisView(lowerer, slotView, ctx.info, loc);
}

/** The slot's result ABI is the topmost override class's instance type: a
 * deeper override's receiver converts up to it. */
function asSlotRet(value: IrExpr, ret: IrType, lowerer: Lowerer): IrExpr {
  if (
    value.type.kind === "object" &&
    ret.kind === "object" &&
    value.type.className !== ret.className
  ) {
    return lowerer.upcastTo(value, ret.className);
  }
  return value;
}

/** Whether `info`'s `on` override declares its result `: this`. Only a
 * TypeScript declaration can: a JavaScript method is unannotated, so its
 * result carries the checked-dynamic value the checker inferred and keeps
 * the invoked override's ABI instead of a derived view. */
function declaresThisResult(info: ClassInfo): boolean {
  const decl = info.onOverride?.decl;
  return decl?.type !== undefined && decl.type.kind === ts.SyntaxKind.ThisType;
}

/** Whether the `on` override of `info` can only answer the receiver: a
 * `this`-annotated declaration guarantees it, and an unannotated JavaScript
 * body does so when its last statement returns and every value it returns is
 * `this` or a forwarding `super.on(event, listener)` whose own chain still
 * answers the receiver. A body that can return anything else (a replacement
 * object for a runtime-selected event) or fall off its end does not.
 * `info === null` is the runtime base, whose `on` answers the receiver. */
function onOverrideAnswersReceiver(
  lowerer: Lowerer,
  info: ClassInfo | null,
  seen: Set<ClassInfo>,
): boolean {
  if (info === null) return true;
  const ov = info.onOverride;
  if (ov === undefined) return onOverrideAnswersReceiver(lowerer, info.base, seen);
  // Only a TypeScript `: this` annotation is a proof. A JavaScript file cannot
  // annotate in the language, and a JSDoc `@returns {this}` is a claim the
  // body can contradict through an untyped value.
  const js = isJsSourceFile(ts.getSourceFileOfNode(ov.decl));
  if (!js) return declaresThisResult(info);
  if (seen.has(info)) return false;
  seen.add(info);
  try {
    const body = ov.decl.body;
    if (body === undefined || !ts.isBlock(body)) return false;
    // A body that can fall off its end answers undefined, not the receiver.
    const last = body.statements.nodes.at(-1);
    if (last === undefined || !ts.isReturnStatement(last)) return false;
    let answers = true;
    const next = (): boolean =>
      onOverrideAnswersReceiver(lowerer, onOverrideAtOrAbove(info.base), seen);
    const visit = (child: ts.Node): void => {
      if (!answers) return;
      // Returns inside a nested function or class belong to that scope.
      if (ts.isFunctionLike(child) && child !== ov.decl) return;
      if (ts.isReturnStatement(child)) {
        if (!returnAnswersReceiver(lowerer, child.expression, ov, next)) answers = false;
        return;
      }
      ts.forEachChild(child, (n) => {
        visit(n);
        return undefined;
      });
    };
    visit(body);
    return answers;
  } finally {
    seen.delete(info);
  }
}

/** Whether every `on` override a registration's dispatch can invoke answers
 * the receiver, so the value the call site holds is provably the receiver it
 * passed. A virtual call reaches `declarer` plus any override in
 * `receiverClass`'s subtree; a direct call reaches `declarer` alone. */
function onOverrideCallAnswersReceiver(
  lowerer: Lowerer,
  declarer: ClassInfo,
  receiverClass: ClassInfo,
  virtual: boolean,
): boolean {
  if (!onOverrideAnswersReceiver(lowerer, declarer, new Set())) return false;
  if (!virtual) return true;
  const below: ClassInfo[] = [];
  collectOnOverridesBelow(receiverClass, below);
  return below.every((c) => onOverrideAnswersReceiver(lowerer, c, new Set()));
}

/** Whether one `return` expression of the override named by `ov` answers the
 * receiver: `this`, or the override's own forwarding
 * `super.on(event, listener)` call, whose answer `next` decides. */
function returnAnswersReceiver(
  lowerer: Lowerer,
  expression: ts.Expression | undefined,
  ov: OnOverrideRec,
  next: () => boolean,
): boolean {
  if (expression === undefined) return false;
  let e = expression;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (e.kind === ts.SyntaxKind.ThisKeyword) return true;
  if (!ts.isCallExpression(e) || !ts.isPropertyAccessExpression(e.expression)) return false;
  const callee = e.expression;
  if (
    callee.expression.kind !== ts.SyntaxKind.SuperKeyword ||
    callee.name.text !== "on" ||
    e.arguments.nodes.length !== 2
  )
    return false;
  const [event, listener] = e.arguments.nodes;
  if (event === undefined || listener === undefined) return false;
  if (!ts.isIdentifier(event) || !ts.isIdentifier(listener)) return false;
  if (lowerer.checker.getSymbolAtLocation(event) !== ov.eventSym) return false;
  if (lowerer.checker.getSymbolAtLocation(listener) !== ov.listenerSym) return false;
  return next();
}

/** TypeScript types `super.on(event, listener)` as the derived `this`, while
 * the invoked override's slot answers its topmost override class. The
 * forward passes this receiver, so the expression holds the `this` view the
 * checker assigned to it: the same reinterpretation `this` return semantics
 * already imply where an override answers a replacement object. Callers apply
 * it only to a used result of a `this`-typed override whose invoked ancestor
 * is `this`-typed too, so the runtime value is the receiver. */
function asThisView(lowerer: Lowerer, value: IrExpr, info: ClassInfo, loc: SrcLoc): IrExpr {
  const className = info.def.name;
  if (value.type.kind !== "object" || value.type.className === className) return value;
  if (!isSubclassOf(lowerer, className, value.type.className)) return value;
  return { kind: "downcast", value, type: { kind: "object", className }, loc };
}

/** Convert a registration site's listener to the override slot's listener
 * ABI, or refuse by name. A call through the slot supplies exactly the
 * override's declared listener parameters, so a listener with more required
 * parameters (or otherwise unconvertible types) has no conversion; leaving
 * it unconverted would reach the validator as a call argument of the wrong
 * function type (SC9001). */
function listenerSlotValue(
  lowerer: Lowerer,
  listener: IrExpr,
  ov: OnOverrideRec,
  declarer: ClassInfo,
  node: ts.Node,
): IrExpr {
  const converted = lowerer.coerceToExpected(listener, ov.listenerType);
  if (typeEquals(converted.type, ov.listenerType)) return converted;
  lowerer.unsupported(
    "SC1090",
    node,
    `registering a listener that the 'on' override of '${declarer.def.jsName || declarer.def.name}' cannot carry (a call through the override's listener slot supplies exactly its declared listener parameters)`,
    "declare the listener with parameters the override's listener type carries",
  );
}

/** Whether an `on` registration at this site dispatches through an override:
 * for an ordinary call, an override sits at-or-above OR strictly below the
 * receiver's static class (descendant-only dispatch); a `super.on` site asks
 * strictly above its lexical class, and an explicit base call never dispatches. */
function onRegistrationApplies(
  info: ClassInfo,
  superRecv: { cls: ClassInfo; baseOn?: boolean } | undefined,
): boolean {
  // An explicit `EventEmitter.prototype.on.call(...)` selects the BASE
  // function, so it never dispatches through an override.
  if (superRecv !== undefined) {
    if (superRecv.baseOn === true) return false;
    return onOverrideAtOrAbove(superRecv.cls.base) !== null;
  }
  return onOverrideAtOrAbove(info) !== null || topmostOnOverridesBelow(info).length > 0;
}

/** One `on` registration site's dispatch: the override call when one sits
 * at-or-above the receiver's static class (virtually when a deeper override
 * exists), an interned instanceOf-branch helper when overrides exist only
 * strictly below, and null when no override is comparable (the caller keeps
 * the plain runtime registration). The receiver and listener evaluate
 * exactly once, in source order, and the expression answers the invoked
 * override's returned value, converted to the receiver's static class (Node's
 * `on` sends whatever the override answers). */
function onRegistrationDispatch(
  lowerer: Lowerer,
  site: {
    info: ClassInfo;
    superRecv: { thisRef: IrExpr; cls: ClassInfo; baseOn?: boolean } | undefined;
    args: readonly ts.Expression[];
    loc: SrcLoc;
    receiver: IrExpr;
    call: ts.CallExpression;
  },
): IrExpr | null {
  const { info, superRecv, args, loc, receiver, call } = site;
  if (args.length < 2) return null;
  const above =
    superRecv !== undefined ? onOverrideAtOrAbove(superRecv.cls.base) : onOverrideAtOrAbove(info);
  const below = superRecv !== undefined ? [] : topmostOnOverridesBelow(info);
  if (above === null && below.length === 0) return null;
  if (receiver.type.kind !== "object") {
    lowerer.noLowering(
      "'on' on a nullable or non-emitter receiver",
      args[0]!,
      "narrow the receiver to an EventEmitter instance before registering a listener",
    );
  }
  const nameNode = args[0]!;
  const listenerNode = args[1]!;
  const name = eventNameArg(lowerer, "on", nameNode);
  // The slot's event parameter is an ordinary string, while a symbol name
  // reaches the native registry as a pointer-backed key sentinel that only
  // the registry operations understand. Refuse such a name at the site that
  // would hand it to an override, so it can never reach application code as
  // a string; a registration no override can answer keeps Node's symbol
  // handling. A checked-dynamic name is refused too: its value may be a
  // symbol at run time. So is errorMonitor: the override would receive
  // its key's text rather than the symbol Node passes.
  if (symbolCapableNameKey(name)) {
    const declarer = above !== null ? above.def.jsName || above.def.name : null;
    lowerer.unsupported(
      "SC1090",
      nameNode,
      declarer !== null
        ? `registering a symbol or checked-dynamic event name that the 'on' override of '${declarer}' cannot carry (the override's event parameter is a string, and a symbol name is a registry key rather than string storage)`
        : `registering a symbol or checked-dynamic event name where an 'on' override below this receiver may answer (an override's event parameter is a string, and a symbol name is a registry key rather than string storage)`,
      "register a string event name here, or register the event where no 'on' override can answer",
    );
  }
  const listener = lowerer.lowerExpr(listenerNode);
  if (listener.type.kind !== "func" && listener.type.kind !== "dyn") {
    lowerer.noLowering("'on' with a non-function listener", listenerNode);
  }
  // The receiver evaluates once, and the override's OWN result is the
  // expression's value: Node's on returns whatever the override answers, so
  // a body that returns a replacement object sends that object to the call
  // site. The value converts to the receiver's static class (the class the
  // checker assigned to the call), which every invoked override shares.
  const held = lowerer.declareHiddenLocal("%onReceiver", receiver.type);
  const recvRef: IrExpr = { kind: "varRef", localId: held.id, type: receiver.type, loc };
  // The override's result converts to the receiver's static class — the
  // class the checker assigned to the call — which every invoked override
  // shares. An ancestor ABI converts up. A descendant ABI needs the derived
  // view only when the checker types the call as the receiver's own class,
  // and then only when every override the call can invoke provably answers
  // the receiver: a JavaScript body may return a replacement object for a
  // runtime-selected event, which the downcast would reject by aborting. A
  // discarded result, or a result the checker types as the ancestor ABI,
  // needs no view at all, so it keeps the slot ABI.
  const asReceiverType = (value: IrExpr, declarer: ClassInfo, virtual: boolean): IrExpr => {
    if (value.type.kind !== "object" || receiver.type.kind !== "object") return value;
    if (value.type.className === receiver.type.className) return value;
    if (isSubclassOf(lowerer, value.type.className, receiver.type.className)) {
      return lowerer.upcastTo(value, receiver.type.className);
    }
    if (!isSubclassOf(lowerer, receiver.type.className, value.type.className)) return value;
    // Only a call the checker types as the receiver's own class needs the
    // descendant view. A JavaScript signature answers a result of its own —
    // an explicit `@returns {Base}`, or a body the checker infers as the
    // declaring class or as checked-dynamic — so the slot ABI is the call
    // site's value there, exactly as the `super.on` forward keeps it
    // (superOnReadsDerivedView).
    if (onResultIsDiscarded(call) || !onReadsReceiverView(lowerer, call, receiver.type))
      return value;
    if (onOverrideCallAnswersReceiver(lowerer, declarer, info, virtual)) {
      return { kind: "downcast", value, type: receiver.type, loc };
    }
    lowerer.unsupported(
      "SC1090",
      call,
      `using the result of 'on' as the derived '${receiver.type.className.replace(/^%/, "")}' where the 'on' override of '${declarer.def.jsName || declarer.def.name.replace(/^%/, "")}' may answer a replacement object (its JavaScript body can return a value other than the receiver)`,
      "discard the result, or declare the ancestor override's result as 'this'",
    );
  };
  const yieldResult = (invoke: IrExpr, declarer: ClassInfo, virtual: boolean): IrExpr => {
    const value = asReceiverType(invoke, declarer, virtual);
    const result = lowerer.declareHiddenLocal("%onResult", value.type);
    const resultRef: IrExpr = { kind: "varRef", localId: result.id, type: value.type, loc };
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: held.id, init: receiver, loc },
        { kind: "varDecl", localId: result.id, init: value, loc },
      ],
      result: resultRef,
      type: value.type,
      loc,
    };
  };
  const overrideCall = (declarer: ClassInfo, virtual: boolean): IrExpr => {
    const ov = declarer.onOverride!;
    const cb = listenerSlotValue(lowerer, listener, ov, declarer, listenerNode);
    // A virtual call passes the receiver under its own static class (which
    // inherits the slot); a direct call converts up to the declarer.
    const down = lowerer.upcastTo(recvRef, virtual ? info.def.name : declarer.def.name);
    if (virtual) {
      lowerer.noteVirtualEdge(info, ON_OVERRIDE_METHOD);
      return {
        kind: "virtualCall",
        className: info.def.name,
        method: ON_OVERRIDE_METHOD,
        args: [down, name, cb],
        type: ov.ret,
        loc,
      };
    }
    lowerer.noteEdge(`%${declarer.def.name}.${ON_OVERRIDE_METHOD}`);
    return {
      kind: "call",
      callee: `%${declarer.def.name}.${ON_OVERRIDE_METHOD}`,
      args: [down, name, cb],
      type: ov.ret,
      loc,
    };
  };
  if (above !== null) {
    // A deeper override intercepts through the vtable (the static class
    // inherits the slot from `above`).
    return below.length > 0
      ? yieldResult(overrideCall(above, true), above, true)
      : yieldResult(overrideCall(above, false), above, false);
  }
  // The dispatch helper's no-`on`-override fallback (below) registers through
  // `emitter.onAny`, which fires 'newListener'/'removeListener' inside the
  // runtime, past a compiled emit override. Node's base `on` fires those meta
  // events through `this.emit`, so the override would run; a meta-event
  // listener registered at this site is the one observer of that divergence,
  // so the registration is rejected at lowering exactly as the plain
  // registration path rejects it. A computed prefix/suffix name takes its own
  // path there, and this guard leaves that path to its own handling.
  const literalName = literalEventName(lowerer, nameNode);
  const mayFireMeta =
    literalName !== null
      ? META_EVENTS.has(literalName)
      : bridgesUnrestrictedName(lowerer, info, nameNode);
  if (mayFireMeta) {
    const emitOv = emitOverrideComparable(info);
    if (emitOv !== null) {
      const overrideName = emitOv.def.jsName || emitOv.def.name;
      lowerer.noLowering(
        literalName !== null
          ? `'on' of '${literalName}' while '${overrideName}' overrides emit`
          : `'on' with a runtime event name while '${overrideName}' overrides emit`,
        call,
        "the runtime fires meta events internally, which cannot route through an emit override",
      );
    }
  }
  // Overrides only strictly below: the interned dispatch helper.
  const recvT = receiver.type;
  const cbT = listener.type;
  const getRecord = (id: string) => lowerer.shapes.get(id);
  const getUnion = (id: string) => lowerer.unions.get(id);
  if (cbT.kind !== "dyn" && !canBoxFuncIntoDyn(cbT, getRecord, getUnion)) {
    lowerer.noLowering(
      "'on' on a receiver above an EventEmitter subclass overriding on",
      listenerNode,
      "the listener must convert to a checked-dynamic function value",
    );
  }
  const key = `emitter.onDispatch:${typeKey(recvT)}:${typeKey(cbT)}`;
  let helper = lowerer.arrHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%emitter.onDispatch", key);
    const params: IrParam[] = [
      { localId: "r.0", name: "r", type: recvT },
      { localId: "n.0", name: "n", type: STRING },
      { localId: "l.0", name: "l", type: cbT },
    ];
    const locals: IrLocal[] = params.map((p) => ({
      id: p.localId,
      name: p.name,
      type: p.type,
      mutable: false,
    }));
    const rRef = (): IrExpr => ({ kind: "varRef", localId: "r.0", type: recvT, loc });
    const nRef = (): IrExpr => ({ kind: "varRef", localId: "n.0", type: STRING, loc });
    const lRef = (): IrExpr => ({ kind: "varRef", localId: "l.0", type: cbT, loc });
    const body: IrStmt[] = [];
    for (const o of below) {
      const ov = o.onOverride!;
      const down: IrExpr = { kind: "downcast", value: rRef(), type: instanceTypeOf(o), loc };
      const cb = listenerSlotValue(lowerer, lRef(), ov, o, listenerNode);
      const oBelow: ClassInfo[] = [];
      collectOnOverridesBelow(o, oBelow);
      let target: IrExpr;
      if (oBelow.length > 0) {
        lowerer.noteVirtualEdge(o, ON_OVERRIDE_METHOD);
        target = {
          kind: "virtualCall",
          className: o.def.name,
          method: ON_OVERRIDE_METHOD,
          args: [down, nRef(), cb],
          type: ov.ret,
          loc,
        };
      } else {
        lowerer.noteEdge(`%${o.def.name}.${ON_OVERRIDE_METHOD}`);
        target = {
          kind: "call",
          callee: `%${o.def.name}.${ON_OVERRIDE_METHOD}`,
          args: [down, nRef(), cb],
          type: ov.ret,
          loc,
        };
      }
      body.push({
        kind: "if",
        cond: { kind: "instanceOf", value: rRef(), className: o.def.name, type: BOOL, loc },
        then: [
          {
            kind: "return",
            value: recvT.kind === "object" ? lowerer.upcastTo(target, recvT.className) : target,
            loc,
          },
        ],
        else_: null,
        loc,
      });
    }
    // No override on the dynamic class: the checked-dynamic any-name
    // registration, which keeps Node's listener validation and the
    // per-event adaptation for the events the program fixed a tuple for.
    const boxed = lowerer.coerceToExpected(lRef(), DYN);
    body.push({
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "emitter.checkListener", args: [boxed], type: VOID, loc },
      loc,
    });
    body.push({
      kind: "return",
      value: {
        kind: "libCall",
        fn: "emitter.onAny",
        args: [rRef(), nRef(), boxed, boolLit(false, loc), boolLit(false, loc)],
        type: recvT,
        loc,
      },
      loc,
    });
    lowerer.liftedFns.push({ name: helper, params, returnType: recvT, locals, body, loc });
    // Registered only after the body lowered: a listener the slot cannot
    // carry aborts the build, and a key mapped before that point would hand
    // a later site a helper that does not exist.
    lowerer.arrHofHelpers.set(key, helper);
  }
  return yieldResult(
    {
      kind: "call",
      callee: helper,
      args: [recvRef, name, listener],
      type: recvT,
      loc,
    },
    below[0]!,
    false,
  );
}

/** The function that boxes one event tuple into the any[] that
 * events.once fulfills with: a capture-free module function per tuple,
 * registered as the typed listener's payload builder. */
function eventsOnceBoxer(
  lowerer: Lowerer,
  call: ts.CallExpression,
  tuple: IrType[],
  arrayT: IrType,
  loc: SrcLoc,
): IrExpr {
  const fnType: IrType = { kind: "func", params: tuple, ret: arrayT };
  const key = `eventsOnce:${typeKey(fnType)}`;
  let name = lowerer.valueHelpers.get(key);
  if (name === undefined) {
    name = keyedHelperName(lowerer, "%events.onceArgs", key);
    lowerer.valueHelpers.set(key, name);
    const params: IrParam[] = tuple.map((type, i) => ({
      localId: `%once.a${i}`,
      name: `arg${i}`,
      type,
    }));
    const getRecord = (id: string) => lowerer.shapes.get(id);
    const getUnion = (id: string) => lowerer.unions.get(id);
    for (const type of tuple) {
      if (type.kind !== "dyn" && !canConvertToDyn(type, getRecord, getUnion)) {
        lowerer.noLowering(
          `events.once of an event whose arguments include '${lowerer.fmt(type)}' values`,
          call,
          "the awaited arguments arrive as any[], so each must convert to a checked-dynamic value",
        );
      }
    }
    const elems = params.map((p) => lowerer.coerceInto(call, varRef(p.localId, p.type, loc), DYN));
    lowerer.liftedFns.push({
      name,
      params,
      returnType: arrayT,
      locals: params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
      body: [{ kind: "return", value: { kind: "arrayLit", elems, type: arrayT, loc }, loc }],
      loc,
    });
  }
  return { kind: "closure", fnName: name, captures: [], type: fnType, loc };
}

/** events.once's options argument as the checked-dynamic value Node's
 * once() receives (undefined when the call passes none): the runtime
 * validates it the way Node's validateObject/validateAbortSignal do, so any
 * expression is admitted and only the `signal` property is read. */
function eventsOnceOptions(lowerer: Lowerer, args: readonly ts.Expression[]): IrExpr | null {
  return args.length > 2 ? lowerer.lowerExprExpecting(args[2]!, DYN) : null;
}

/** events.once(emitter, name[, options]): a promise of the next `name`
 * event's arguments as an array, rejected by an earlier 'error' event
 * (unless the awaited event is 'error') or by the options signal's abort
 * with an AbortError. The emitter's listeners are typed by the program-wide
 * event table (a stream's runtime-emitted events by their fixed tuples), so
 * the runtime registers one-shot typed listeners whose compiler-built
 * boxers turn the event's tuple into the array. Everything else — an
 * EventTarget, a NodeEventTarget or any other value — resolves at runtime
 * (event.* libCalls), and the options value crosses as it is: the runtime
 * validates it as Node's validateObject/validateAbortSignal do. A name the
 * program does not fix to a typed tuple — a computed name, a symbol, a
 * meta event, a stream's 'data' chunk, an event whose emits are flexible
 * or shared with computed-name listeners — registers checked-dynamic
 * listeners instead, so the promise carries the emit's arguments as given
 * (events.onceAny); a computed name on a stream is refused. */
export function lowerEventsOnce(lowerer: Lowerer, call: ts.CallExpression, loc: SrcLoc): IrExpr {
  const args = call.arguments.nodes;
  if (args.length < 2 || args.length > 3 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering("events.once without an emitter, an event name and options", call);
  }
  // Node's Promise<any[]>: the arguments array of checked-dynamic values.
  const arrayT = arrayOf(DYN);
  const resultT: IrType = { kind: "promise", inner: arrayT };
  let receiver = lowerer.lowerExpr(args[0]!);
  // events.once(process.stdout, "drain"): the next 'drain' of a stream
  // whose writes are synchronous never comes (Node emits it only after a
  // write returned false), so the promise stays pending. A pending promise
  // holds nothing: the process exits when the loop is empty, as in Node.
  {
    let target = args[0]!;
    while (ts.isParenthesizedExpression(target)) target = target.expression;
    const stream = ts.isPropertyAccessExpression(target)
      ? lowerer.stdlibGlobalMember(target, "process")
      : null;
    const nameT = lowerer.typeOf(args[1]!);
    if (
      (stream === "stdout" || stream === "stderr") &&
      nameT.isStringLiteralType() &&
      nameT.value === "drain" &&
      args.length === 2
    ) {
      const pending: IrExpr = {
        kind: "libCall",
        fn: "events.pendingForever",
        args: [],
        type: resultT,
        loc,
      };
      let name = args[1]!;
      while (ts.isParenthesizedExpression(name)) name = name.expression;
      if (ts.isStringLiteralLike(name)) return pending;
      // A name expression typed "drain" still runs (`pick()`, `(log(), "drain")`).
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: lowerer.lowerExpr(args[1]!), loc }],
        result: pending,
        type: resultT,
        loc,
      };
    }
  }
  // A checked-dynamic NodeJS stream slot (dyn-streams.ts): a native stream
  // unboxes by identity; any other value throws the not-supported Error.
  if (
    receiver.type.kind === "dyn" &&
    lowerer.dynNodeStreams &&
    nodeStreamInterfaceSide(lowerer, lowerer.typeOf(args[0]!)) !== null
  ) {
    receiver = {
      kind: "libCall",
      fn: "stream.unboxDyn",
      args: [
        receiver,
        strLit(
          "events.once over stream objects other than native streams is not supported yet",
          loc,
        ),
      ],
      type: { kind: "object", className: "%Duplex" },
      loc,
    };
  }
  const info =
    receiver.type.kind === "object" ? lowerer.classes.get(receiver.type.className) : undefined;
  // Node's events.once registers through the emitter's own once()/on()
  // (eventTargetAgnosticAddListener), so a comparable `on` override would
  // see the registration; the compiled form registers directly.
  if (info !== undefined && emitterRooted(lowerer, info)) {
    const ov = onOverrideComparable(info);
    if (ov) {
      lowerer.noLowering(
        `events.once over an emitter whose class overrides on`,
        args[0]!,
        `Node's events.once registers through the emitter's on()/once(), which '${ov.def.jsName || ov.def.name}' overrides; await the event from a class that does not override on`,
      );
    }
    // A function-local class's `on` override is in no class table until its
    // own body lowers, and Node's events.once registers through the
    // emitter's own on() (eventTargetAgnosticAddListener), so a site typed
    // above the class that lowers first would register past the override —
    // silently, where Node runs it. The site is refused by name, as the `on`
    // registration fence is.
    const local = pendingLocalOnOverrideBelow(lowerer, info);
    if (local !== null) {
      const localName = local.name?.text ?? "a function-local class";
      lowerer.unsupported(
        "SC1090",
        args[0]!,
        `'events.once' over a receiver typed '${info.def.jsName || info.def.name.replace(/^%/, "")}' while the function-local class '${localName}' below it overrides 'on' (Node's events.once registers through the emitter's on(), and the class's own body has not lowered yet, so this registration would register past the override)`,
        "declare the class at module scope, or await the event from the local class's own value",
      );
    }
  }
  if (!emitterRooted(lowerer, info)) {
    if (nodeStreamInterfaceSide(lowerer, lowerer.typeOf(args[0]!)) !== null) {
      // A NodeJS stream interface slot that holds a stdio handle here: the
      // program lowers again with the runtime stream classes.
      requestGeneralStreamSurface(lowerer, args[0]!);
      lowerer.noLowering(
        "events.once over this value",
        args[0]!,
        "the emitter must be an EventEmitter or stream instance; stream arguments are not supported yet",
      );
    }
    // Everything else is resolved at runtime, as the events-module helpers
    // do: an EventTarget (a plain target, an AbortSignal, a compiled
    // subclass or a BroadcastChannel) resolves with the event it dispatches,
    // a NodeEventTarget through its own once(), and any other value rejects
    // with Node's ERR_INVALID_ARG_TYPE. The event name is a string; a name
    // that is not a string is Node's error for the target, and the target
    // overload types exclude symbols.
    const target = lowerer.coerceToExpected(receiver, DYN);
    if (target.type.kind !== "dyn") {
      lowerer.noLowering(
        "events.once over this value",
        args[0]!,
        "pass an EventEmitter, an EventTarget, or a value of a checked-dynamic type",
      );
    }
    const targetName = lowerer.lowerExprExpecting(args[1]!, STRING);
    if (targetName.type.kind !== "string") {
      lowerer.noLowering(
        `events.once with a '${lowerer.fmt(targetName.type)}' event name`,
        args[1]!,
      );
    }
    const targetOptions = eventsOnceOptions(lowerer, args);
    return {
      kind: "libCall",
      fn: targetOptions === null ? "event.onceTarget" : "event.onceTargetSignal",
      args: targetOptions === null ? [target, targetName] : [target, targetName, targetOptions],
      type: resultT,
      loc,
    };
  }
  const name = literalEventName(lowerer, args[1]!);
  if (name === ERROR_MONITOR_EVENT) {
    lowerer.noLowering(
      "events.once of the errorMonitor event",
      args[1]!,
      "name the awaited event with a string or a value of a checked-dynamic type",
    );
  }
  const event = name ?? "";
  const sides = streamSidesOf(lowerer, info);
  if (name === null && sides !== null) {
    lowerer.noLowering(
      "events.once with a computed event name on a stream",
      args[1]!,
      "a stream's runtime events carry fixed argument ABIs; name the awaited event with a string literal",
    );
  }
  const table = emitterEvents(lowerer);
  // A computed or meta name, a stream's 'data' chunk, an event whose emits
  // are flexible, or one a computed-name listener may share: the listeners
  // cross as checked-dynamic function values, so the promise carries the
  // emit's arguments as given and no per-event tuple (or boxer) applies.
  const dyn =
    name === null ||
    META_EVENTS.has(name) ||
    streamChunkEvent(sides, event) ||
    (name !== null &&
      (flexibleJsEvent(event, table.get(event)) ||
        computedPatterns(lowerer).some((pattern) => patternMatchesName(pattern, name))));
  if (dyn) {
    const nameValue =
      name === null
        ? lowerer.lowerExprExpecting(args[1]!, DYN)
        : lowerer.coerceToExpected(eventNameExpr(name, loc), DYN);
    const anyOptions = eventsOnceOptions(lowerer, args);
    return {
      kind: "libCall",
      fn: "events.onceAny",
      args: [receiver, nameValue, anyOptions ?? dynUndefinedExpr(loc)],
      type: resultT,
      loc,
    };
  }
  const tuple = streamForcedTuple(lowerer, info, event) ?? tupleOf(lowerer, table, event, call);
  const errorTuple: IrType[] = [{ kind: "object", className: "%Error" }];
  const boxer = eventsOnceBoxer(lowerer, call, tuple, arrayT, loc);
  const errorBoxer = eventsOnceBoxer(lowerer, call, errorTuple, arrayT, loc);
  const options = eventsOnceOptions(lowerer, args);
  const common = [
    receiver,
    eventNameExpr(event, loc),
    boxer,
    errorBoxer,
    boolLit(event !== "error", loc),
  ];
  return {
    kind: "libCall",
    fn: options === null ? "events.once" : "events.onceSignal",
    args: options === null ? common : [...common, options],
    type: resultT,
    loc,
  };
}

/** events.on(emitter, name[, options]): the async iterator over a
 * receiver's `name` events (scr_event_target.c). Each `next()` value is the
 * event's argument array; the iterator counts the events it has not handed
 * out and calls the receiver's pause()/resume() across the watermarks,
 * closes on the `close` names, and rejects on 'error' (or on the signal's
 * abort). A receiver compiled as an emitter registers through its registry
 * — typed emits reach the compiler-built adapter that boxes the event's
 * tuple, exactly as they reach events.once's boxers — so its name is a
 * string literal, and a name the program does not fix that way (computed,
 * a symbol, a meta event, a stream's 'data' chunk, a flexible event or one
 * shared with computed-name listeners) registers a checked-dynamic
 * listener instead. Everything else — an EventTarget, a
 * NodeEventTarget, an AbortSignal or any other value — resolves at runtime
 * (event.on), the name crossing as the value the receiver's own protocol
 * receives. The options object is validated by the runtime ladder. */
export function lowerEventsOn(lowerer: Lowerer, call: ts.CallExpression, loc: SrcLoc): IrExpr {
  const args = call.arguments.nodes;
  if (args.length < 2 || args.length > 3 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering("events.on without an emitter, an event name and options", call);
  }
  const resultT = DYN;
  let receiver = lowerer.lowerExpr(args[0]!);
  // A checked-dynamic NodeJS stream slot (dyn-streams.ts): a native stream
  // unboxes by identity; any other value throws the not-supported Error.
  if (
    receiver.type.kind === "dyn" &&
    lowerer.dynNodeStreams &&
    nodeStreamInterfaceSide(lowerer, lowerer.typeOf(args[0]!)) !== null
  ) {
    receiver = {
      kind: "libCall",
      fn: "stream.unboxDyn",
      args: [
        receiver,
        strLit("events.on over stream objects other than native streams is not supported yet", loc),
      ],
      type: { kind: "object", className: "%Duplex" },
      loc,
    };
  }
  // Node's options parameter is optional; the runtime's plain form is an
  // undefined value.
  const options: IrExpr =
    args.length > 2 ? lowerer.lowerExprExpecting(args[2]!, DYN) : dynUndefinedExpr(loc);
  const info =
    receiver.type.kind === "object" ? lowerer.classes.get(receiver.type.className) : undefined;
  // Node's events.on registers through the emitter's own on()
  // (eventTargetAgnosticAddListener), so a comparable override would see the
  // registration; the compiled form registers directly.
  if (info !== undefined && emitterRooted(lowerer, info)) {
    const ov = onOverrideComparable(info);
    if (ov) {
      lowerer.noLowering(
        `events.on over an emitter whose class overrides on`,
        args[0]!,
        `Node's events.on registers through the emitter's on(), which '${ov.def.jsName || ov.def.name}' overrides; register from a class that does not override on`,
      );
    }
    // A function-local class's `on` override is in no class table until its
    // own body lowers, and Node's events.on registers through the emitter's
    // own on() (eventTargetAgnosticAddListener), so a site typed above the
    // class that lowers first would register past the override — silently,
    // where Node runs it. The site is refused by name, as the `on`
    // registration fence is.
    const local = pendingLocalOnOverrideBelow(lowerer, info);
    if (local !== null) {
      const localName = local.name?.text ?? "a function-local class";
      lowerer.unsupported(
        "SC1090",
        args[0]!,
        `'events.on' over a receiver typed '${info.def.jsName || info.def.name.replace(/^%/, "")}' while the function-local class '${localName}' below it overrides 'on' (Node's events.on registers through the emitter's on(), and the class's own body has not lowered yet, so this registration would register past the override)`,
        "declare the class at module scope, or register the listener on the local class's own value",
      );
    }
  }
  if (!emitterRooted(lowerer, info)) {
    if (nodeStreamInterfaceSide(lowerer, lowerer.typeOf(args[0]!)) !== null) {
      // A NodeJS stream interface slot that holds a stdio handle here: the
      // program lowers again with the runtime stream classes.
      requestGeneralStreamSurface(lowerer, args[0]!);
      lowerer.noLowering(
        "events.on over this value",
        args[0]!,
        "the emitter must be an EventEmitter or stream instance; stream arguments are not supported yet",
      );
    }
    const recv = lowerer.coerceToExpected(receiver, DYN);
    if (recv.type.kind !== "dyn") {
      lowerer.noLowering(
        "events.on over this value",
        args[0]!,
        "pass an EventEmitter, an EventTarget, or a value of a checked-dynamic type",
      );
    }
    const name = lowerer.lowerExprExpecting(args[1]!, DYN);
    return {
      kind: "libCall",
      fn: "event.on",
      args: [recv, name, options],
      type: resultT,
      loc,
    };
  }
  const name = literalEventName(lowerer, args[1]!);
  if (name === ERROR_MONITOR_EVENT) {
    lowerer.noLowering(
      "events.on of the errorMonitor event",
      args[1]!,
      "name the awaited event with a string or a value of a checked-dynamic type",
    );
  }
  const event = name ?? "";
  const sides = streamSidesOf(lowerer, info);
  if (name === null && sides !== null) {
    lowerer.noLowering(
      "events.on with a computed event name on a stream",
      args[1]!,
      "a stream's runtime events carry fixed argument ABIs; name the awaited event with a string literal",
    );
  }
  const table = emitterEvents(lowerer);
  // A computed or meta name, a stream's 'data' chunk, an event whose emits
  // are flexible, or one a computed-name listener may share registers a
  // checked-dynamic listener: its event arguments cross as the values the
  // emit produces, with no per-event tuple to box. A stream's chunk is
  // boxed by the stream's own emit for such a listener, which is why the
  // typed boxer (and its refusal for 'data') does not apply on this path.
  const dynName =
    name === null ||
    META_EVENTS.has(name) ||
    streamChunkEvent(sides, event) ||
    (name !== null &&
      (flexibleJsEvent(event, table.get(event)) ||
        computedPatterns(lowerer).some((pattern) => patternMatchesName(pattern, name))));
  // The receiver once: its typed emitter and its checked-dynamic value (the
  // protocol's pause() and resume()). Reads repeat; every other expression
  // binds to a hidden local.
  const stmts: IrStmt[] = [];
  let em = receiver;
  if (receiver.kind !== "varRef") {
    const held = lowerer.declareHiddenLocal("%eventsOnEmitter", receiver.type);
    stmts.push({ kind: "varDecl", localId: held.id, init: receiver, loc });
    em = varRef(held.id, receiver.type, loc);
  }
  const recv = lowerer.coerceToExpected(em, DYN);
  if (recv.type.kind !== "dyn") {
    lowerer.noLowering(
      "events.on over this emitter",
      args[0]!,
      "the emitter must convert to a checked-dynamic value for its protocol members",
    );
  }
  // The watermarks call the receiver's own pause() and resume(). A compiled
  // emitter's methods are not reachable through its checked-dynamic view
  // (which holds fields only), so the methods cross as values the runtime
  // calls with the receiver bound as `this`. A class compiled from
  // JavaScript can replace the method on an instance, and a static type
  // that declares none has nothing to hand over: both pass nothing, and
  // the runtime reads the member dynamically — where a missing method's
  // TypeError is Node's.
  const protocol = (member: "pause" | "resume"): IrExpr => {
    const found = info ? findMethodOn(lowerer, info, member) : null;
    if (
      !info ||
      !found ||
      found.sig.abstract ||
      info.def.runtime ||
      info.builtinError ||
      info.decl === null ||
      isJsSourceFile(ts.getSourceFileOfNode(info.decl)) ||
      found.sig.params.length !== 0
    )
      return dynUndefinedExpr(loc);
    const name = `%events.on.protocol:${info.def.name}.${member}`;
    if (!lowerer.classMethodValueHelpers.has(name)) {
      const recvT: IrType = { kind: "object", className: info.def.name };
      // The runtime binds the receiver as `this`, as a method value's thunk
      // reads it.
      const self: IrExpr = {
        kind: "dynCheck",
        value: { kind: "libCall", fn: "dyn.this", args: [], type: DYN, loc },
        type: recvT,
        loc,
      };
      const owner = found.declarer;
      const callee = `%${owner.def.name}.${member}`;
      let invoke: IrExpr;
      if (lowerer.overrideBelow(owner, member)) {
        lowerer.noteVirtualEdge(owner, member);
        invoke = {
          kind: "virtualCall",
          className: owner.def.name,
          method: member,
          args: [lowerer.upcastTo(self, owner.def.name)],
          type: found.sig.ret,
          loc,
        };
      } else {
        lowerer.noteEdge(callee);
        invoke = {
          kind: "call",
          callee,
          args: [lowerer.upcastTo(self, owner.def.name)],
          type: found.sig.ret,
          loc,
        };
      }
      // Node calls the protocol member with no arguments and drops its
      // result; the value itself still answers undefined.
      lowerer.liftedFns.push({
        name,
        params: [],
        returnType: DYN,
        locals: [],
        body: [
          { kind: "exprStmt", expr: invoke, loc },
          { kind: "return", value: dynUndefinedExpr(loc), loc },
        ],
        loc,
      });
      lowerer.classMethodValueHelpers.add(name);
    }
    const value: IrExpr = {
      kind: "closure",
      fnName: name,
      captures: [],
      type: { kind: "func", params: [], ret: DYN },
      loc,
    };
    return lowerer.coerceToExpected(value, DYN);
  };
  const pauseFn = protocol("pause");
  const resumeFn = protocol("resume");
  const nameValue =
    name === null
      ? lowerer.lowerExprExpecting(args[1]!, DYN)
      : lowerer.coerceToExpected(eventNameExpr(name, loc), DYN);
  const finish = (fn: "event.onEmitter" | "events.onTyped", callArgs: IrExpr[]): IrExpr => {
    const callee: IrExpr = { kind: "libCall", fn, args: callArgs, type: resultT, loc };
    if (stmts.length === 0) return callee;
    return { kind: "seqExpr", stmts, result: callee, type: resultT, loc };
  };
  if (dynName) {
    // A computed/meta name, a stream's chunk event, or an event whose emits
    // are flexible or shared with computed-name listeners: the iterator
    // registers one checked-dynamic listener, so no boxer applies. The name
    // crosses as the value the receiver's `on` receives (a symbol keeps its
    // identity).
    return finish("event.onEmitter", [em, recv, pauseFn, resumeFn, nameValue, options]);
  }
  const tuple = streamForcedTuple(lowerer, info, event) ?? tupleOf(lowerer, table, event, call);
  const errorTuple: IrType[] = [{ kind: "object", className: "%Error" }];
  const arrayT = arrayOf(DYN);
  const boxer = eventsOnceBoxer(lowerer, call, tuple, arrayT, loc);
  const errorBoxer = eventsOnceBoxer(lowerer, call, errorTuple, arrayT, loc);
  const typed = [
    em,
    recv,
    pauseFn,
    resumeFn,
    nameValue,
    boxer,
    errorBoxer,
    boolLit(event !== "error", loc),
  ];
  return finish("events.onTyped", [...typed, options]);
}

/** The receiver of an events-module helper: an emitter, answered by its
 * own methods, or an EventTarget (a plain target, an AbortSignal, or a
 * compiled subclass), which crosses as a checked-dynamic value and is
 * answered from its listener state. */
function helperReceiver(
  lowerer: Lowerer,
  member: string,
  node: ts.Expression,
): { kind: "emitter" | "target"; value: IrExpr } {
  const value = lowerer.lowerExpr(node);
  // A target's lowered value is a checked-dynamic handle, so the class
  // comes from the static type the checker gives the expression.
  const staticType = value.type.kind === "object" ? null : lowerer.mapTypeOf(lowerer.typeOf(node));
  const type = value.type.kind === "object" ? value.type : staticType;
  const info = type?.kind === "object" ? lowerer.classes.get(type.className) : undefined;
  if (emitterRooted(lowerer, info)) {
    if (streamSidesOf(lowerer, info) === null) return { kind: "emitter", value };
    lowerer.noLowering(
      `events.${member} over a stream`,
      node,
      "a stream's own listenerCount/getMaxListeners/setMaxListeners/listeners answer its emitter; stream arguments are not supported yet",
    );
  }
  // Everything else is resolved at runtime: an EventTarget (a plain target,
  // an AbortSignal, a compiled subclass, or a value whose static type is
  // checked-dynamic) answers from its own state, and any other value throws
  // Node's ERR_INVALID_ARG_TYPE.
  const dyn = lowerer.coerceToExpected(value, DYN);
  if (dyn.type.kind === "dyn") return { kind: "target", value: dyn };
  lowerer.noLowering(
    `events.${member} over this value`,
    node,
    "pass an EventEmitter instance, an EventTarget, or a value of a checked-dynamic type",
  );
}

/** The event name of a helper over a target: the string itself, or a
 * checked-dynamic value (a value that is not a string matches no event
 * type, which the runtime answers as an empty result). */
function helperTypeName(lowerer: Lowerer, node: ts.Expression): { expr: IrExpr; dyn: boolean } {
  const value = lowerer.lowerExpr(node);
  if (value.type.kind === "string") return { expr: value, dyn: false };
  const converted = lowerer.coerceToExpected(value, DYN);
  if (converted.type.kind !== "dyn") {
    lowerer.noLowering(
      `an events helper with a '${lowerer.fmt(value.type)}' event name`,
      node,
      "pass a string, or a value whose type is checked-dynamic",
    );
  }
  return { expr: converted, dyn: true };
}

/** setMaxListeners(n) with no targets: the process-wide default, through
 * Node's validateNumber(n, 'setMaxListeners', 0) ladder. */
function lowerDefaultMaxListenersSet(lowerer: Lowerer, node: ts.Expression, loc: SrcLoc): IrExpr {
  if (lowerer.mapTypeOf(lowerer.typeOf(node))?.kind !== "f64") {
    // Node's runtime ladder over the dyn value ("setMaxListeners" is
    // the message's slot for the static form).
    const raw = lowerer.lowerExpr(node);
    if (raw.type.kind === "dyn" || raw.kind === "unitLit" || lowerer.dynConvertible(raw.type)) {
      const n: IrExpr =
        raw.type.kind === "dyn" ? raw : { kind: "dynFrom", value: raw, type: DYN, loc };
      return {
        kind: "libCall",
        fn: "emitter.setDefaultMaxChk",
        args: [n, { kind: "strLit", value: "setMaxListeners", type: STRING, loc }],
        type: VOID,
        loc,
      };
    }
  }
  const n = lowerer.lowerExprExpecting(node, F64);
  if (n.type.kind !== "f64") {
    lowerer.noLowering(
      `EventEmitter.setMaxListeners with a '${lowerer.fmt(n.type)}' argument`,
      node,
      "the lowered form takes a number (Node throws ERR_INVALID_ARG_TYPE at runtime for other values)",
    );
  }
  return { kind: "libCall", fn: "emitter.setDefaultMax", args: [n], type: VOID, loc };
}

/** The events module's helpers over EventEmitter instances, also reachable
 * as EventEmitter statics: listenerCount(emitter, name), getMaxListeners
 * (emitter), setMaxListeners(n[, ...emitters]) and getEventListeners
 * (emitter, name). Node answers each through the emitter's own method, so
 * they lower as those methods do. EventTarget and stream arguments are
 * refused. Null for other members. */
export function lowerEventsEmitterHelper(
  lowerer: Lowerer,
  call: ts.CallExpression,
  member: string,
  loc: SrcLoc,
): IrExpr | null {
  const args = call.arguments.nodes;
  if (args.some(ts.isSpreadElement)) {
    lowerer.noLowering(`events.${member} with spread arguments`, call);
  }
  if (member === "listenerCount") {
    if (args.length !== 2)
      lowerer.noLowering(`events.listenerCount with ${args.length} arguments`, call);
    const helper = helperReceiver(lowerer, member, args[0]!);
    if (helper.kind === "target") {
      const type = helperTypeName(lowerer, args[1]!);
      return {
        kind: "libCall",
        fn: type.dyn ? "event.targetListenerCountDyn" : "event.targetListenerCount",
        args: [helper.value, type.expr],
        type: F64,
        loc,
      };
    }
    const receiver = helper.value;
    const name = isErrorMonitorRef(lowerer, args[1]!)
      ? eventNameExpr(ERROR_MONITOR_EVENT, loc)
      : lowerer.lowerExprExpecting(args[1]!, STRING);
    if (name.type.kind !== "string") {
      lowerer.noLowering(
        `events.listenerCount with a '${lowerer.fmt(name.type)}' event name`,
        args[1]!,
      );
    }
    return { kind: "libCall", fn: "emitter.count", args: [receiver, name], type: F64, loc };
  }
  if (member === "getMaxListeners") {
    if (args.length !== 1)
      lowerer.noLowering(`events.getMaxListeners with ${args.length} arguments`, call);
    const helper = helperReceiver(lowerer, member, args[0]!);
    return {
      kind: "libCall",
      fn: helper.kind === "target" ? "event.targetGetMax" : "emitter.getMax",
      args: [helper.value],
      type: F64,
      loc,
    };
  }
  if (member === "setMaxListeners") {
    // An omitted n is the current default, assigned again.
    if (args.length === 0) {
      return {
        kind: "libCall",
        fn: "emitter.setDefaultMax",
        args: [{ kind: "libCall", fn: "emitter.getDefaultMax", args: [], type: F64, loc }],
        type: VOID,
        loc,
      };
    }
    if (args.length === 1) return lowerDefaultMaxListenersSet(lowerer, args[0]!, loc);
    // Node evaluates every argument, validates n, then sets each target.
    const n = lowerer.lowerExprExpecting(args[0]!, F64);
    if (n.type.kind !== "f64") {
      lowerer.noLowering(
        `events.setMaxListeners with a '${lowerer.fmt(n.type)}' limit and targets`,
        args[0]!,
        "pass a number",
      );
    }
    const limit = lowerer.declareHiddenLocal("%maxListeners", F64);
    const stmts: IrStmt[] = [{ kind: "varDecl", localId: limit.id, init: n, loc }];
    const targets = args.slice(1).map((node) => {
      const helper = helperReceiver(lowerer, member, node);
      const slot = lowerer.declareHiddenLocal("%maxListenersTarget", helper.value.type);
      stmts.push({ kind: "varDecl", localId: slot.id, init: helper.value, loc });
      return { kind: helper.kind, value: varRef(slot.id, helper.value.type, loc) } as const;
    });
    for (const target of targets) {
      stmts.push({
        kind: "exprStmt",
        expr:
          target.kind === "target"
            ? {
                kind: "libCall",
                fn: "event.targetSetMax",
                args: [target.value, varRef(limit.id, F64, loc)],
                type: VOID,
                loc,
              }
            : {
                kind: "libCall",
                fn: "emitter.setMax",
                args: [target.value, varRef(limit.id, F64, loc)],
                type: target.value.type,
                loc,
              },
        loc,
      });
    }
    // The effects sit in the statements; the call answers undefined.
    const tail: IrExpr = { kind: "libCall", fn: "console.noop", args: [], type: VOID, loc };
    return { kind: "seqExpr", stmts, result: tail, type: VOID, loc };
  }
  if (member === "getEventListeners") {
    if (args.length !== 2)
      lowerer.noLowering(`events.getEventListeners with ${args.length} arguments`, call);
    const helper = helperReceiver(lowerer, member, args[0]!);
    if (helper.kind === "target") {
      // The target's listeners of the type, in registration order.
      const type = helperTypeName(lowerer, args[1]!);
      const listeners: IrExpr = {
        kind: "libCall",
        fn: type.dyn ? "event.targetListenersDyn" : "event.targetListeners",
        args: [helper.value, type.expr],
        type: DYN,
        loc,
      };
      // Node returns the listeners as registered, so a listener object with
      // handleEvent comes back as itself; typed reads of the array convert
      // each element where it is used.
      return { kind: "dynCheck", value: listeners, type: arrayOf(DYN), loc };
    }
    // events.getEventListeners(emitter, name): Node answers the same array
    // as listeners() (its documented equivalence), originals only.
    const receiver = helper.value;
    const name = eventNameOf(lowerer, "events.getEventListeners", args[1]!);
    const table = emitterEvents(lowerer);
    const sig = table.get(name);
    if (listenerArrayIsDyn(lowerer, name, sig)) {
      return dynListenerArray(lowerer, table, receiver, name, call, loc, false);
    }
    if (sig?.dynListener || computedListenerMayHold(lowerer, name)) {
      return {
        kind: "libCall",
        fn: "emitter.listenersDyn",
        args: [receiver, eventNameExpr(name, loc)],
        type: DYN,
        loc,
      };
    }
    const tuple = tupleOf(lowerer, table, name, call);
    return {
      kind: "libCall",
      fn: "emitter.listeners",
      args: [receiver, eventNameExpr(name, loc)],
      type: arrayOf({ kind: "func", params: tuple, ret: { kind: "void" } }),
      loc,
    };
  }
  return null;
}

/** Whether a typed listener can read the `this` its calls bind (Node calls
 * listeners with the emitter as `this`): a function expression, or a
 * function declaration or `const` function binding, whose own body reads
 * `this`; any other listener value except an arrow in a JavaScript source;
 * and in a TypeScript source, where a function reads `this` only through a
 * declared `this` parameter, a value whose call signature declares one.
 * Arrows read the enclosing `this`. */
function listenerReadsThis(lowerer: Lowerer, node: ts.Expression): boolean {
  let listener = node;
  while (ts.isParenthesizedExpression(listener)) listener = listener.expression;
  if (ts.isArrowFunction(listener)) return false;
  if (ts.isFunctionExpression(listener)) return functionUsesThis(listener);
  if (ts.isIdentifier(listener)) {
    const decls = lowerer.checker.getSymbolAtLocation(listener)?.declarations ?? [];
    // An overloaded function's implementation is the declaration with a
    // body; its overload signatures have none.
    const fn = decls.find((d) => ts.isFunctionDeclaration(d) && d.body !== undefined);
    if (fn !== undefined) return functionUsesThis(fn as ts.FunctionDeclaration);
    const binding = decls.find(ts.isVariableDeclaration);
    let init = binding?.initializer;
    while (init !== undefined && ts.isParenthesizedExpression(init)) init = init.expression;
    if (
      binding !== undefined &&
      init !== undefined &&
      (ts.getCombinedNodeFlags(binding) & ts.NodeFlags.Const) !== 0
    ) {
      if (ts.isArrowFunction(init)) return false;
      if (ts.isFunctionExpression(init)) return functionUsesThis(init);
    }
  }
  if (isJsSourceFile(ts.getSourceFileOfNode(node))) return true;
  return lowerer.checker
    .getCallSignatures(lowerer.typeOf(listener))
    .some((signature) =>
      ((signature.declaration?.parameters?.nodes ?? []) as ts.ParameterDeclaration[]).some(
        isThisParameter,
      ),
    );
}
