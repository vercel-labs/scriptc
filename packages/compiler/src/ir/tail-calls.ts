/* Pure self-tail-recursion -> while(true) loop lowering.
 *
 * Runs as an IR-to-IR pass in prepareModule before computeMayThrow and
 * planTreeClasses so eligible self-tail-recursive functions are no longer
 * recursive: they run in O(1) stack space, need no stack guard, cannot throw
 * stack overflow, drop pending-exception polling, and become eligible for
 * LLVM inlining. */
import {
  BOOL,
  isRefCounted,
  type IrExpr,
  type IrFunction,
  type IrModule,
  type IrStmt,
} from "./ir.js";
import { everyExprChild } from "./traverse.js";

/** True when `stmts` contains at least one direct tail call to `fnName`, ZERO
 * non-tail calls to `fnName`, no closures/selfRefs/tryCatch, and ONLY
 * explicitly rewritten statement kinds (`return`, `if`, `block`, `varDecl`,
 * `assign`, `exprStmt`) so every parameter reference is guaranteed renamed. */
function analyzeSelfTailCalls(
  stmts: readonly IrStmt[],
  fnName: string,
  paramCount: number,
  paramIds: ReadonlySet<string>,
): { tailCalls: number; valid: boolean } {
  let tailCalls = 0;
  let valid = true;

  const checkExpr = (e: IrExpr): boolean => {
    if (
      (e.kind === "call" && e.callee === fnName) ||
      (e.kind === "closure" && e.fnName === fnName) ||
      e.kind === "selfRef" ||
      ((e.kind === "assignExpr" || e.kind === "incDec") && paramIds.has(e.localId))
    ) {
      valid = false;
      return false;
    }
    return everyExprChild(e, checkExpr, checkStmtBlocked);
  };
  const checkStmtBlocked = (): boolean => {
    valid = false;
    return false;
  };

  const visitList = (list: readonly IrStmt[], inTail: boolean): void => {
    for (let i = 0; i < list.length && valid; i++) {
      const s = list[i]!;
      const isLast = inTail && i === list.length - 1;
      switch (s.kind) {
        case "return": {
          if (
            inTail &&
            s.value !== null &&
            s.value.kind === "call" &&
            s.value.callee === fnName &&
            s.value.args.length === paramCount
          ) {
            if (!s.value.args.every(checkExpr)) {
              valid = false;
              return;
            }
            tailCalls++;
            continue;
          }
          if (s.value !== null) checkExpr(s.value);
          continue;
        }
        case "if": {
          if (!checkExpr(s.cond)) return;
          visitList(s.then, inTail);
          if (s.else_ !== null) visitList(s.else_, inTail);
          continue;
        }
        case "block": {
          visitList(s.body, isLast);
          continue;
        }
        case "varDecl": {
          if (paramIds.has(s.localId)) {
            valid = false;
            return;
          }
          if (s.init !== null) checkExpr(s.init);
          continue;
        }
        case "assign": {
          if (paramIds.has(s.localId)) {
            valid = false;
            return;
          }
          checkExpr(s.value);
          continue;
        }
        case "exprStmt": {
          checkExpr(s.expr);
          continue;
        }
        default: {
          // Fail closed on any unhandled statement kind (loops, tryCatch,
          // switch, fieldSet, arraySet, etc.) so every statement is rewritten
          // explicitly and `continue` always targets the synthesized loop.
          valid = false;
          return;
        }
      }
    }
  };

  visitList(stmts, true);
  return { tailCalls, valid };
}

function rewriteValueLocals(value: unknown, rename: ReadonlyMap<string, string>): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((item) => rewriteValueLocals(item, rename));
  }
  if ("kind" in value && "type" in value) {
    return rewriteExprLocals(value as IrExpr, rename);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = rewriteValueLocals(v, rename);
  }
  return out;
}

function rewriteExprLocals(e: IrExpr, rename: ReadonlyMap<string, string>): IrExpr {
  if (e.kind === "varRef") {
    const mapped = rename.get(e.localId);
    return mapped !== undefined ? { ...e, localId: mapped } : e;
  }
  const out: Record<string, unknown> = { ...e };
  for (const [k, v] of Object.entries(e)) {
    if (v === null || typeof v !== "object") continue;
    out[k] = rewriteValueLocals(v, rename);
  }
  return out as IrExpr;
}

function rewriteFunctionTailCalls(fn: IrFunction): IrFunction {
  if (
    fn.async === true ||
    fn.generator !== undefined ||
    fn.params.length === 0 ||
    fn.body.length === 0
  )
    return fn;

  const localMap = new Map(fn.locals.map((l) => [l.id, l]));
  const paramIds = new Set(fn.params.map((p) => p.localId));
  for (const p of fn.params) {
    const l = localMap.get(p.localId);
    if (!l || l.boxed || l.tdz) return fn;
  }
  // Keep every non-parameter local non-refcounted and unboxed so tail-jumping
  // never skips reference teardowns or captures loop-carried slots.
  for (const l of fn.locals) {
    if (paramIds.has(l.id)) continue;
    if (isRefCounted(l.type) || l.boxed) return fn;
  }

  const { tailCalls, valid } = analyzeSelfTailCalls(fn.body, fn.name, fn.params.length, paramIds);
  if (!valid || tailCalls === 0) return fn;

  // Ensure synthesized local IDs never collide with existing locals in `fn`.
  let salt = 0;
  const freshId = (prefix: string): string => {
    while (localMap.has(`${prefix}${salt}`)) salt++;
    const id = `${prefix}${salt++}`;
    return id;
  };

  const rename = new Map<string, string>();
  const extraLocals: IrFunction["locals"][number][] = [];
  const initStmts: IrStmt[] = [];
  const paramCurIds: string[] = [];
  const tmpIds: string[] = [];
  for (let i = 0; i < fn.params.length; i++) {
    const p = fn.params[i]!;
    const curId = freshId(`__tco_p_${i}_`);
    const tmpId = freshId(`__tco_n_${i}_`);
    rename.set(p.localId, curId);
    paramCurIds.push(curId);
    tmpIds.push(tmpId);
    extraLocals.push({ id: curId, name: curId, type: p.type, mutable: true });
    extraLocals.push({ id: tmpId, name: tmpId, type: p.type, mutable: true });
    initStmts.push({
      kind: "varDecl",
      localId: curId,
      init: { kind: "varRef", localId: p.localId, type: p.type, loc: fn.loc },
      loc: fn.loc,
    });
  }

  const rewriteStmt = (s: IrStmt, inTail: boolean): IrStmt[] => {
    switch (s.kind) {
      case "return": {
        if (
          inTail &&
          s.value !== null &&
          s.value.kind === "call" &&
          s.value.callee === fn.name &&
          s.value.args.length === fn.params.length
        ) {
          const out: IrStmt[] = [];
          const changed: number[] = [];
          for (let i = 0; i < fn.params.length; i++) {
            const arg = rewriteExprLocals(s.value.args[i]!, rename);
            if (arg.kind === "varRef" && arg.localId === paramCurIds[i]) continue;
            changed.push(i);
            out.push({ kind: "varDecl", localId: tmpIds[i]!, init: arg, loc: s.loc });
          }
          for (const i of changed) {
            out.push({
              kind: "assign",
              localId: paramCurIds[i]!,
              value: { kind: "varRef", localId: tmpIds[i]!, type: fn.params[i]!.type, loc: s.loc },
              loc: s.loc,
            });
          }
          out.push({ kind: "continue", loc: s.loc });
          return out;
        }
        return [
          {
            ...s,
            value: s.value === null ? null : rewriteExprLocals(s.value, rename),
          },
        ];
      }
      case "if": {
        const next: IrStmt & { kind: "if" } = { ...s };
        next.cond = rewriteExprLocals(s.cond, rename);
        next.then = s.then.flatMap((st) => rewriteStmt(st, inTail));
        next.else_ = s.else_ === null ? null : s.else_.flatMap((st) => rewriteStmt(st, inTail));
        return [next];
      }
      case "block":
        return [
          {
            ...s,
            body: s.body.flatMap((st, idx) => rewriteStmt(st, inTail && idx === s.body.length - 1)),
          },
        ];
      case "varDecl":
        return [{ ...s, init: s.init === null ? null : rewriteExprLocals(s.init, rename) }];
      case "assign":
        return [{ ...s, value: rewriteExprLocals(s.value, rename) }];
      case "exprStmt":
        return [{ ...s, expr: rewriteExprLocals(s.expr, rename) }];
      default:
        return [s];
    }
  };

  // Falling off the end of a void function's base-case path must exit the
  // synthesized loop and return instead of repeating the body forever.
  const loopBody: IrStmt[] = [
    ...fn.body.flatMap((st) => rewriteStmt(st, true)),
    { kind: "break", loc: fn.loc },
  ];
  const newBody: IrStmt[] = [
    ...initStmts,
    {
      kind: "while",
      cond: { kind: "boolLit", value: true, type: BOOL, loc: fn.loc },
      body: loopBody,
      loc: fn.loc,
    },
  ];
  return {
    ...fn,
    locals: [...fn.locals, ...extraLocals],
    body: newBody,
  };
}

/** Rewrite eligible pure self-tail-recursive functions into `while (true)` loops. */
export function rewriteSelfTailCalls(mod: IrModule): IrModule {
  let changed = false;
  const functions = mod.functions.map((fn) => {
    const next = rewriteFunctionTailCalls(fn);
    if (next !== fn) changed = true;
    return next;
  });
  return changed ? { ...mod, functions } : mod;
}
