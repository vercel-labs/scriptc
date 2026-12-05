/* Retire a class-backed protocol's checked-dynamic fallback when the
 * program has no untyped source.
 *
 * A protocol method call on a live interface (`this.task.run(packet)`)
 * lowers to `%dyn.class.protocol.N`: one native arm per compiled class that
 * can reach the call, then a checked-dynamic fallback for every other
 * value. The fallback is what pins the dynamic tier to the program: its body
 * reads the member from the checked-dynamic tree and calls it there
 * (scr_json.o), and the classes it can receive carry property bags and
 * normalization tables, so even programs whose every value is statically
 * typed link that whole runtime and dispatch through it.
 *
 * A program the compiler sees in full can prove the fallback unreachable
 * without any interprocedural type flow: if no non-generated function
 * performs a dynamic operation of its own, and every value that enters the
 * checked-dynamic tree is a unit or an instance of a compiled class, then
 * every checked-dynamic value in the program is either a unit or one of
 * those capsules. The arms test exactly those classes (the class-dynamic
 * dispatch pass generated one per class it can receive), so the dispatch's
 * remaining path is the unit receiver's TypeError: `Cannot read properties
 * of undefined (reading 'run')`, which this pass emits statically.
 *
 * The check is deliberately conservative. Anything that can manufacture a
 * checked-dynamic value beyond boxing a compiled class — an untyped operand,
 * a JavaScript file, a dynamic read or call, `any`, a record or array box,
 * a caught value — leaves the program as it was. A class that some arm does
 * not cover (an async method, a signature the arm cannot serve) also keeps
 * the fallback. The optimization therefore never changes what a program
 * that uses untyped values does. */

import {
  BOOL,
  DYN,
  STRING,
  type IrExpr,
  type IrFunction,
  type IrStmt,
  type IrType,
  type SrcLoc,
} from "../../ir/ir.js";
import { numLit, strLit, varRef } from "../../ir/build.js";
import { dynamicOperationOf } from "../../ir/tiers.js";
import { everyStmtList } from "../../ir/traverse.js";
import { isClassCallback } from "./class-callbacks.js";
import type { Lowerer } from "./lowerer.js";

const PROTOCOL_PREFIX = "%dyn.class.protocol.";

/** Generated machinery. Its bodies are the dynamic tier's, but one can be
 * reachable from typed code without a dynamic operation in that code (a
 * method value closure, a signature adapter), so the census follows
 * references from the program's own functions instead of trusting a name. */
function generatedName(name: string): boolean {
  return name.startsWith("%dyn.") || name.startsWith("%method.");
}

/** The part of the class-protocol machinery a retiring pass removes. */
function protocolFamily(name: string): "dispatch" | "probe" | "fallback" | null {
  if (!name.startsWith(PROTOCOL_PREFIX)) return null;
  const rest = name.slice(PROTOCOL_PREFIX.length);
  if (/^\d+$/.test(rest)) return "dispatch";
  if (/^callee\.\d+$/.test(rest)) return "probe";
  if (/^fallback\.\d+$/.test(rest)) return "fallback";
  return null;
}

/** The functions reachable once every protocol fallback is gone: the
 * program's own functions plus the dispatch and probe functions they call.
 * A generated helper reached this way is part of the program; one reached
 * only from a fallback is not. String literals that spell a function name
 * are followed too (the runtime looks up a few by name). */
function reachableWithoutFallbacks(functions: readonly IrFunction[]): ReadonlySet<string> {
  const byName = new Map(functions.map((fn) => [fn.name, fn]));
  const reached = new Set<string>();
  const pending: IrFunction[] = [];
  const add = (name: string): void => {
    if (protocolFamily(name) === "fallback" || reached.has(name)) return;
    const fn = byName.get(name);
    if (fn === undefined) return;
    reached.add(name);
    pending.push(fn);
  };
  for (const fn of functions)
    if (!generatedName(fn.name) || protocolFamily(fn.name) !== null) add(fn.name);
  while (pending.length > 0) {
    const fn = pending.pop()!;
    // The probe's non-arm read is replaced by this pass; do not let it pull
    // the fallback's property machinery in.
    if (protocolFamily(fn.name) === "probe") continue;
    everyStmtList(fn.body, {
      stmt: () => true,
      expr: (expr) => {
        if (expr.kind === "call") add(expr.callee);
        else if (expr.kind === "closure") add(expr.fnName);
        else if (expr.kind === "orDefault" && typeof expr.retag === "string") add(expr.retag);
        else if (expr.kind === "viewOf" || expr.kind === "viewSource") {
          if (typeof expr.adapter === "string") add(expr.adapter);
        } else if (expr.kind === "strLit") add(expr.value);
        return true;
      },
    });
  }
  return reached;
}

/** The classes the program boxes, when every checked-dynamic value the
 * program makes comes from boxing a unit or an instance of a compiled
 * class. Null when some other source exists. */
function closedDynamicSources(
  functions: readonly IrFunction[],
  lowerer: Lowerer,
): ReadonlySet<string> | null {
  const boxed = new Set<string>();
  let closed = true;
  /** The expression kinds that merely carry a checked-dynamic value from
   * where another expression made it. */
  const carriers = new Set<IrExpr["kind"]>([
    "varRef",
    "fieldGet",
    "seqExpr",
    "ternary",
    "logical",
    "unionWrap",
    "unionNarrow",
  ]);
  const scan = (expr: IrExpr): boolean => {
    if (!closed) return false;
    if (expr.kind === "dynFrom") {
      const source = expr.value.type;
      if (source.kind === "undefinedT" || source.kind === "nullT") return true;
      if (source.kind === "object") {
        const info = lowerer.classes.get(source.className);
        if (info !== undefined && !info.def.runtime) {
          boxed.add(source.className);
          return true;
        }
      }
      closed = false;
      return false;
    }
    const operation = dynamicOperationOf(expr);
    if (operation !== null) {
      // The protocol boundary itself is the operation this pass removes.
      if (expr.kind === "call" && expr.callee.startsWith(PROTOCOL_PREFIX)) return true;
      closed = false;
      return false;
    }
    if (expr.kind === "libCall" && expr.type.kind === "dyn") {
      closed = false;
      return false;
    }
    if (expr.kind === "call" && expr.callee.startsWith("%method.")) {
      closed = false;
      return false;
    }
    if (expr.kind === "caughtToDyn") {
      closed = false;
      return false;
    }
    // A checked-dynamic result of anything not listed above (a runtime
    // function, a dynamic array read, a boxed function) is another source
    // of untyped values.
    if (expr.type.kind === "dyn" && !carriers.has(expr.kind)) {
      closed = false;
      return false;
    }
    return true;
  };
  const reachable = reachableWithoutFallbacks(functions);
  for (const fn of functions) {
    if (!reachable.has(fn.name) || protocolFamily(fn.name) === "probe") continue;
    everyStmtList(fn.body, { expr: scan, stmt: () => closed });
    if (!closed) return null;
  }
  return boxed;
}

/** The classes an arm tests, from its `dyn.typedRefKeyIs(p.0, "object:X")`
 * condition. */
function armClasses(fn: IrFunction): Set<string> {
  const classes = new Set<string>();
  everyStmtList(fn.body, {
    stmt: () => true,
    expr: (expr) => {
      if (
        expr.kind === "libCall" &&
        expr.fn === "dyn.typedRefKeyIs" &&
        expr.args[1]?.kind === "strLit" &&
        expr.args[1].value.startsWith("object:")
      )
        classes.add(expr.args[1].value.slice("object:".length));
      return true;
    },
  });
  return classes;
}

/** The method a protocol dispatch calls, from the fallback's dynamic call;
 * null for a property read, which this pass leaves alone. */
function dispatchedMethod(fallback: IrFunction): string | null {
  let method: string | null = null;
  everyStmtList(fallback.body, {
    stmt: () => true,
    expr: (expr) => {
      if (method === null && expr.kind === "dynCall" && typeof expr.calleeName === "string") {
        const dotted = expr.calleeName.lastIndexOf(".");
        method = dotted === -1 ? expr.calleeName : expr.calleeName.slice(dotted + 1);
      }
      return true;
    },
  });
  return method;
}

/** `Cannot read properties of <null|undefined> (reading '<method>')` as
 * Node casts it, without the checked-dynamic runtime: a unit never matched
 * an arm, so the null test is the only distinction left. */
function unitReadTypeError(receiver: IrExpr, method: string, type: IrType, loc: SrcLoc): IrExpr {
  const unit: IrExpr = {
    kind: "ternary",
    cond: {
      kind: "dynTest",
      test: "null",
      value: receiver,
      type: BOOL,
      loc,
    },
    then: strLit("null", loc),
    else_: strLit("undefined", loc),
    type: STRING,
    loc,
  };
  const message: IrExpr = {
    kind: "strConcat",
    left: {
      kind: "strConcat",
      left: strLit("Cannot read properties of ", loc),
      right: unit,
      type: STRING,
      loc,
    },
    right: strLit(` (reading '${method}')`, loc),
    type: STRING,
    loc,
  };
  return {
    kind: "libCall",
    fn: "error.nodeThrow",
    args: [numLit(1, loc), strLit("", loc), message],
    type,
    loc,
  };
}

/** The final `return <call>` of a dispatch or probe body, else null. */
function finalReturn(fn: IrFunction): (IrStmt & { kind: "return" }) | null {
  const last = fn.body.at(-1);
  return last?.kind === "return" ? last : null;
}

/** Remove the checked-dynamic fallback of every class-backed protocol whose
 * arms cover every class the program boxes, when no untyped source exists.
 * Returns the number of dispatches it specialized. */
export function retireStaticProtocolFallbacks(
  functions: readonly IrFunction[],
  lowerer: Lowerer,
): number {
  const boxed = closedDynamicSources(functions, lowerer);
  if (boxed === null || boxed.size === 0) return 0;
  const byName = new Map(functions.map((fn) => [fn.name, fn]));
  const candidates: {
    fn: IrFunction;
    last: IrStmt & { kind: "return" };
    method: string;
    suffix: string;
  }[] = [];
  let dispatches = 0;
  for (const fn of functions) {
    if (!fn.name.startsWith(PROTOCOL_PREFIX)) continue;
    const suffix = fn.name.slice(PROTOCOL_PREFIX.length);
    if (!/^\d+$/.test(suffix)) continue; // fallback / callee helpers
    dispatches++;
    const last = finalReturn(fn);
    if (last === null) continue;
    const call = last.value;
    if (call === null || call.kind !== "call") continue;
    const fallback = byName.get(call.callee);
    if (fallback === undefined) continue;
    const method = dispatchedMethod(fallback);
    if (method === null) continue; // a property read keeps checked reads
    const arms = armClasses(fn);
    if (arms.size === 0) continue;
    // Every class the program can box and that implements the method has
    // an arm; a boxing of a class that does not implement it cannot be a
    // value of the protocol type.
    let covered = true;
    for (const name of boxed) {
      const info = lowerer.classes.get(name);
      if (info === undefined) {
        covered = false;
        break;
      }
      // A class can implement the method through a callback field or a
      // getter as well as a method declaration; the checked fallback reads
      // any of them, so any such class needs a native arm (or the fallback
      // stays).
      const implementsMethod =
        lowerer.findMethodOn(info, method) !== null ||
        lowerer.findMethodOn(info, `get:${method}`) !== null ||
        info.fields.has(method) ||
        isClassCallback(lowerer, info, method);
      if (!implementsMethod) continue;
      if (!arms.has(name)) {
        covered = false;
        break;
      }
    }
    if (!covered) continue;
    const receiver = fn.params[0];
    if (receiver === undefined || receiver.type.kind !== "dyn") continue;
    candidates.push({ fn, last, method, suffix });
  }
  // The census above assumed every protocol fallback disappears. If one
  // cannot (a callback field, a property read, an arm the dispatch cannot
  // serve), its checked machinery stays reachable, so retire none of them:
  // the census then does not describe the final program.
  if (candidates.length === 0 || candidates.length !== dispatches) return 0;
  for (const { fn, last, method, suffix } of candidates) {
    const loc = last.loc;
    const receiver = fn.params[0]!;
    last.value = unitReadTypeError(varRef(receiver.localId, DYN, loc), method, fn.returnType, loc);
    // A probe reads the member before the arguments for their effect order.
    // Its non-arm path is the same unit receiver, so it throws the same
    // TypeError there and no argument runs first.
    const probe = byName.get(`${PROTOCOL_PREFIX}callee.${suffix}`);
    if (probe !== undefined) {
      const probeReturn = finalReturn(probe);
      const probeReceiver = probe.params[0];
      if (probeReturn !== null && probeReceiver !== undefined && probeReceiver.type.kind === "dyn")
        probeReturn.value = unitReadTypeError(
          varRef(probeReceiver.localId, DYN, probeReturn.loc),
          method,
          probe.returnType,
          probeReturn.loc,
        );
    }
  }
  return candidates.length;
}
