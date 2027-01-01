/* Producer-consumer fusion for non-escaping discriminated record unions.
 *
 * When a binding receives a fresh record union from a small producer function
 * (`const u = make(x)`) or a conditional expression of record-union wraps
 * (`const u = c ? wrap(0, { ... }) : wrap(1, { ... })`) and its only use is
 * the single argument to a small consumer function (`const r = eval(u)`) that
 * dispatches on the union tag and only reads record fields, fuse the two in
 * place: each arm binds the literal's fields in source order and runs the
 * consumer's matching branch directly, eliminating record allocation, union
 * wrapping/unwrapping, and release traffic.
 *
 * Runs as a bounded IR-to-IR pass in prepareModule before scalarizeNumericRecords.
 * Every unhandled shape fails closed and keeps the original calls untouched. */

import {
  typeEquals,
  type IrExpr,
  type IrFunction,
  type IrLocal,
  type IrModule,
  type IrRecordShape,
  type IrStmt,
  type IrUnionDef,
} from "./ir.js";
import {
  everyExprChild,
  everyStmtChild,
  everyStmtList,
  transformExpr,
  transformStmtList,
} from "./traverse.js";

const MAX_FN_NODES = 128;
const MAX_INLINE_BUDGET = 1024;

type UnionWrapLit = IrExpr & {
  kind: "unionWrap";
  value: IrExpr & { kind: "recordLit" };
};

interface UnionConsumer {
  fn: IrFunction;
  unionId: string;
  paramId: string;
  /** Local ids bound via `const n = unionNarrow(param, tag)` inside `fn`. */
  narrowed: Map<string, { tag: number; shapeId: string }>;
  size: number;
}

interface UnionProducer {
  fn: IrFunction;
  unionId: string;
  size: number;
}

/** Field lookup by name for a record shape. A wrap literal is compared field
 * by field against its shape, and a linear search per field would be
 * quadratic in the shape's width — before the producer's node budget has a
 * chance to reject the function. */
const shapeFieldIndexes = new WeakMap<
  IrRecordShape,
  Map<string, IrRecordShape["fields"][number]>
>();
function shapeFieldOf(
  shape: IrRecordShape,
  name: string,
): IrRecordShape["fields"][number] | undefined {
  let index = shapeFieldIndexes.get(shape);
  if (index === undefined) {
    index = new Map(shape.fields.map((field) => [field.name, field]));
    shapeFieldIndexes.set(shape, index);
  }
  return index.get(name);
}

function isCompleteUnionRecordWrap(
  value: IrExpr | null,
  unionId: string,
  unionDef: IrUnionDef,
  shapes: ReadonlyMap<string, IrRecordShape>,
): value is UnionWrapLit {
  if (
    value === null ||
    value.kind !== "unionWrap" ||
    value.unionId !== unionId ||
    value.value.kind !== "recordLit"
  )
    return false;
  const arm = unionDef.arms[value.tag];
  if (!arm || arm.kind !== "record") return false;
  const shape = shapes.get(arm.shapeId);
  if (!shape || shape.indexValue || shape.tuple) return false;
  const lit = value.value;
  if (lit.nullProto || lit.type.kind !== "record" || lit.type.shapeId !== shape.id) return false;
  if (lit.fields.length !== shape.fields.length) return false;
  const seen = new Set<string>();
  for (const field of lit.fields) {
    if (field.overflow || field.value.kind === "fieldAbsent" || seen.has(field.name)) return false;
    const shapeField = shapeFieldOf(shape, field.name);
    if (!shapeField || !typeEquals(field.value.type, shapeField.type)) return false;
    seen.add(field.name);
  }
  return seen.size === shape.fields.length;
}

function isWrapTernaryTree(
  value: IrExpr,
  unionId: string,
  unionDef: IrUnionDef,
  shapes: ReadonlyMap<string, IrRecordShape>,
  depth = 0,
): boolean {
  if (depth > 8) return false;
  if (isCompleteUnionRecordWrap(value, unionId, unionDef, shapes)) return true;
  if (value.kind === "ternary") {
    return (
      isWrapTernaryTree(value.then, unionId, unionDef, shapes, depth + 1) &&
      isWrapTernaryTree(value.else_, unionId, unionDef, shapes, depth + 1)
    );
  }
  return false;
}

function isEligibleBaseFn(fn: IrFunction): boolean {
  return (
    !fn.async &&
    fn.generator === undefined &&
    (fn.captures?.length ?? 0) === 0 &&
    (fn.classCaptures?.length ?? 0) === 0 &&
    !fn.locals.some((l) => l.boxed === true || l.tdz === true)
  );
}

function isDisallowedExprKind(kind: IrExpr["kind"]): boolean {
  return (
    kind === "closure" ||
    kind === "classRef" ||
    kind === "selfRef" ||
    kind === "awaitExpr" ||
    kind === "awaitUnionExpr" ||
    kind === "yieldExpr" ||
    kind === "seqExpr" ||
    kind === "fieldAbsent"
  );
}

function isDisallowedStmtKind(kind: IrStmt["kind"]): boolean {
  return (
    kind === "tryCatch" ||
    kind === "rethrow" ||
    kind === "while" ||
    kind === "doWhile" ||
    kind === "for" ||
    kind === "forOf" ||
    kind === "switch"
  );
}

/** Conservatively prove every control-flow path through `stmts` exits via
 * `return` or `throw` (no fall-through past the end of a non-void consumer). */
function alwaysTerminates(stmts: readonly IrStmt[]): boolean {
  for (const s of stmts) {
    if (s.kind === "return" || s.kind === "throw") return true;
    if (s.kind === "if") {
      if (s.else_ !== null && alwaysTerminates(s.then) && alwaysTerminates(s.else_)) return true;
    } else if (s.kind === "block" && (s.labels?.length ?? 0) === 0) {
      if (alwaysTerminates(s.body)) return true;
    }
  }
  return false;
}

/** Match a small synchronous consumer `fn(u)` that only dispatches on `u`'s
 * union tag and projects record fields from narrowed bindings or inline
 * `recordGet(unionNarrow(u, tag), field)` reads. */
function matchConsumer(
  fn: IrFunction,
  unions: ReadonlyMap<string, IrUnionDef>,
  shapes: ReadonlyMap<string, IrRecordShape>,
): UnionConsumer | null {
  if (!isEligibleBaseFn(fn) || fn.params.length !== 1 || fn.returnType.kind === "void") return null;
  const param = fn.params[0]!;
  if (param.type.kind !== "union") return null;
  const unionId = param.type.unionId;
  const unionDef = unions.get(unionId);
  if (!unionDef || unionDef.arms.length < 2) return null;
  for (const arm of unionDef.arms) {
    if (arm.kind !== "record") return null;
    const shape = shapes.get(arm.shapeId);
    if (!shape || shape.indexValue || shape.tuple) return null;
  }
  const localsById = new Map(fn.locals.map((l) => [l.id, l]));
  const paramLocal = localsById.get(param.localId);
  if (!paramLocal || paramLocal.mutable) return null;

  const narrowed = new Map<string, { tag: number; shapeId: string }>();
  const narrowDecls = new Map<string, number>();
  let size = 0;
  let valid = true;

  // First pass: collect `const n = unionNarrow(param, tag)` bindings and size.
  everyStmtList(fn.body, {
    expr: (e) => {
      if (++size > MAX_FN_NODES || isDisallowedExprKind(e.kind)) {
        valid = false;
        return false;
      }
      if (e.kind === "call" && e.callee === fn.name) {
        valid = false;
        return false;
      }
      return true;
    },
    stmt: (s) => {
      if (++size > MAX_FN_NODES || isDisallowedStmtKind(s.kind)) {
        valid = false;
        return false;
      }
      if (
        s.kind === "varDecl" &&
        s.init?.kind === "unionNarrow" &&
        s.init.unionId === unionId &&
        s.init.value.kind === "varRef" &&
        s.init.value.localId === param.localId
      ) {
        const arm = unionDef.arms[s.init.tag];
        const loc = localsById.get(s.localId);
        if (!arm || arm.kind !== "record" || !loc || loc.mutable || loc.boxed || loc.tdz) {
          valid = false;
          return false;
        }
        narrowed.set(s.localId, { tag: s.init.tag, shapeId: arm.shapeId });
        narrowDecls.set(s.localId, (narrowDecls.get(s.localId) ?? 0) + 1);
      }
      return true;
    },
  });
  if (!valid) return null;
  for (const count of narrowDecls.values()) {
    if (count !== 1) return null;
  }

  // Second pass: prove `param` only appears in `unionIsTag(param, tag)`,
  // `varDecl narrow = unionNarrow(param, tag)`, or `recordGet(unionNarrow(param, tag), field)`,
  // and every narrowed local only appears as `recordGet(narrow, field)`.
  const checkExpr = (e: IrExpr): boolean => {
    if (
      e.kind === "unionIsTag" &&
      e.unionId === unionId &&
      e.value.kind === "varRef" &&
      e.value.localId === param.localId
    )
      return true;
    if (e.kind === "recordGet") {
      if (e.obj.kind === "varRef") {
        const info = narrowed.get(e.obj.localId);
        if (info !== undefined) {
          return e.shapeId === info.shapeId;
        }
      }
      if (
        e.obj.kind === "unionNarrow" &&
        e.obj.unionId === unionId &&
        e.obj.value.kind === "varRef" &&
        e.obj.value.localId === param.localId
      ) {
        const arm = unionDef.arms[e.obj.tag];
        return arm !== undefined && arm.kind === "record" && arm.shapeId === e.shapeId;
      }
    }
    if (e.kind === "varRef") {
      if (e.localId === param.localId || narrowed.has(e.localId)) return false;
      return true;
    }
    if (e.kind === "assignExpr" || e.kind === "incDec") {
      if (e.localId === param.localId || narrowed.has(e.localId)) return false;
    }
    return everyExprChild(e, checkExpr, checkStmt);
  };
  const checkStmt = (s: IrStmt): boolean => {
    if (
      s.kind === "varDecl" &&
      narrowed.has(s.localId) &&
      s.init?.kind === "unionNarrow" &&
      s.init.value.kind === "varRef" &&
      s.init.value.localId === param.localId
    ) {
      return true;
    }
    if (
      (s.kind === "assign" || s.kind === "forOf" || s.kind === "rethrow" || s.kind === "varDecl") &&
      (s.localId === param.localId || narrowed.has(s.localId))
    )
      return false;
    return everyStmtChild(s, checkExpr, checkStmt);
  };
  if (!fn.body.every(checkStmt) || !alwaysTerminates(fn.body)) return null;
  return { fn, unionId, paramId: param.localId, narrowed, size };
}

/** Match a small synchronous producer `fn(...)` whose every `return` returns a
 * complete record literal wrapped in `unionId`. */
function matchProducer(
  fn: IrFunction,
  unions: ReadonlyMap<string, IrUnionDef>,
  shapes: ReadonlyMap<string, IrRecordShape>,
): UnionProducer | null {
  if (!isEligibleBaseFn(fn) || fn.returnType.kind !== "union") return null;
  const localIds = new Set(fn.locals.map((l) => l.id));
  if (!fn.params.every((p) => localIds.has(p.localId))) return null;
  const unionId = fn.returnType.unionId;
  const unionDef = unions.get(unionId);
  if (!unionDef || unionDef.arms.length < 2) return null;
  for (const arm of unionDef.arms) {
    if (arm.kind !== "record") return null;
    const shape = shapes.get(arm.shapeId);
    if (!shape || shape.indexValue || shape.tuple) return null;
  }
  let size = 0;
  let returns = 0;
  const ok = everyStmtList(fn.body, {
    expr: (e) => {
      if (++size > MAX_FN_NODES || isDisallowedExprKind(e.kind)) return false;
      if (e.kind === "call" && e.callee === fn.name) return false;
      return true;
    },
    stmt: (s) => {
      if (++size > MAX_FN_NODES || isDisallowedStmtKind(s.kind)) return false;
      if (s.kind !== "return") return true;
      returns++;
      return isCompleteUnionRecordWrap(s.value, unionId, unionDef, shapes);
    },
  });
  return ok && returns > 0 ? { fn, unionId, size } : null;
}

function collectLabels(body: IrStmt[], used: Set<string>): void {
  everyStmtList(body, {
    expr: () => true,
    stmt: (s) => {
      if (
        s.kind === "while" ||
        s.kind === "doWhile" ||
        s.kind === "for" ||
        s.kind === "forOf" ||
        s.kind === "switch" ||
        s.kind === "block"
      ) {
        for (const label of s.labels ?? []) used.add(label);
      }
      return true;
    },
  });
}

function countLocalReads(fn: IrFunction): { reads: Map<string, number>; bad: Set<string> } {
  const reads = new Map<string, number>();
  const bad = new Set<string>();
  const decls = new Map<string, number>();
  everyStmtList(fn.body, {
    expr: (e) => {
      if (e.kind === "varRef") reads.set(e.localId, (reads.get(e.localId) ?? 0) + 1);
      if (e.kind === "assignExpr" || e.kind === "incDec") bad.add(e.localId);
      if (e.kind === "closure" || e.kind === "classRef") {
        for (const id of e.captures ?? []) bad.add(id);
      }
      return true;
    },
    stmt: (s) => {
      if (s.kind === "varDecl") {
        const c = (decls.get(s.localId) ?? 0) + 1;
        decls.set(s.localId, c);
        if (c > 1) bad.add(s.localId);
      }
      if (s.kind === "assign" || s.kind === "forOf" || s.kind === "rethrow") bad.add(s.localId);
      return true;
    },
  });
  return { reads, bad };
}

function rewriteStmtIds(
  stmts: IrStmt[],
  rename: ReadonlyMap<string, string>,
  labelOf: (name: string) => string,
): IrStmt[] {
  return transformStmtList(stmts, {
    expr: (e) => {
      if (e.kind === "varRef" || e.kind === "incDec" || e.kind === "assignExpr") {
        const mapped = rename.get(e.localId);
        return mapped !== undefined ? { ...e, localId: mapped } : e;
      }
      return e;
    },
    stmt: (s) => {
      switch (s.kind) {
        case "varDecl":
        case "assign":
        case "rethrow": {
          const mapped = rename.get(s.localId);
          return mapped !== undefined ? { ...s, localId: mapped } : s;
        }
        case "forOf": {
          const mapped = rename.get(s.localId);
          const next = mapped !== undefined ? { ...s, localId: mapped } : s;
          return next.labels ? { ...next, labels: next.labels.map(labelOf) } : next;
        }
        case "break":
        case "continue":
          return s.label ? { ...s, label: labelOf(s.label) } : s;
        case "while":
        case "doWhile":
        case "for":
        case "switch":
        case "block":
          return s.labels ? { ...s, labels: s.labels.map(labelOf) } : s;
        default:
          return s;
      }
    },
  });
}

/** Specialize `consumer` for a concrete arm `tag` whose record fields are
 * already bound to `fieldLocals`, assigning the returned value to `resultId`
 * and breaking to `exitLabel`. Returns null if any reachable narrow targets a
 * different tag or if any reference to the removed parameter/narrowed locals
 * would remain. */
function specializeConsumerArm(
  consumer: UnionConsumer,
  targetTag: number,
  fieldLocals: ReadonlyMap<string, string>,
  resultId: string,
  exitLabel: string,
  fresh: () => string,
  addedLocals: IrLocal[],
): IrStmt[] | null {
  const rename = new Map<string, string>();
  const pendingLocals: IrLocal[] = [];
  for (const l of consumer.fn.locals) {
    if (l.id === consumer.paramId || consumer.narrowed.has(l.id)) continue;
    const id = fresh();
    rename.set(l.id, id);
    pendingLocals.push({ ...l, id });
  }
  const labels = new Map<string, string>();
  const labelOf = (name: string): string => {
    let mapped = labels.get(name);
    if (mapped === undefined) {
      mapped = fresh();
      labels.set(name, mapped);
    }
    return mapped;
  };
  let failed = false;

  const renameStmt = (node: IrStmt): IrStmt => {
    if (
      node.kind === "varDecl" ||
      node.kind === "assign" ||
      node.kind === "rethrow" ||
      node.kind === "forOf"
    ) {
      if (node.localId === consumer.paramId || consumer.narrowed.has(node.localId)) {
        failed = true;
        return node;
      }
      const mapped = rename.get(node.localId);
      const next = mapped !== undefined ? { ...node, localId: mapped } : node;
      if (next.kind === "forOf" && next.labels) {
        return { ...next, labels: next.labels.map(labelOf) };
      }
      return next;
    }
    if (node.kind === "break" || node.kind === "continue") {
      return node.label ? { ...node, label: labelOf(node.label) } : node;
    }
    if (
      (node.kind === "block" ||
        node.kind === "while" ||
        node.kind === "doWhile" ||
        node.kind === "for" ||
        node.kind === "switch") &&
      node.labels
    ) {
      return { ...node, labels: node.labels.map(labelOf) };
    }
    return node;
  };

  const specExpr = (e: IrExpr): IrExpr =>
    transformExpr(e, {
      expr: (node): IrExpr => {
        if (
          node.kind === "unionIsTag" &&
          node.unionId === consumer.unionId &&
          node.value.kind === "varRef" &&
          node.value.localId === consumer.paramId
        ) {
          const hit = node.tag === targetTag;
          return {
            kind: "boolLit",
            value: node.negated ? !hit : hit,
            type: node.type,
            loc: node.loc,
          };
        }
        if (node.kind === "recordGet") {
          if (node.obj.kind === "varRef") {
            const info = consumer.narrowed.get(node.obj.localId);
            if (info !== undefined) {
              if (info.tag !== targetTag) {
                failed = true;
                return node;
              }
              const fl = fieldLocals.get(node.field);
              if (fl !== undefined) {
                return { kind: "varRef", localId: fl, type: node.type, loc: node.loc };
              }
              failed = true;
              return node;
            }
          }
          if (
            node.obj.kind === "unionNarrow" &&
            node.obj.unionId === consumer.unionId &&
            node.obj.value.kind === "varRef" &&
            node.obj.value.localId === consumer.paramId
          ) {
            if (node.obj.tag !== targetTag) {
              failed = true;
              return node;
            }
            const fl = fieldLocals.get(node.field);
            if (fl !== undefined) {
              return { kind: "varRef", localId: fl, type: node.type, loc: node.loc };
            }
            failed = true;
            return node;
          }
        }
        if (node.kind === "varRef" || node.kind === "incDec" || node.kind === "assignExpr") {
          if (node.localId === consumer.paramId || consumer.narrowed.has(node.localId)) {
            failed = true;
            return node;
          }
          const mapped = rename.get(node.localId);
          if (mapped !== undefined) return { ...node, localId: mapped };
        }
        return node;
      },
      stmt: renameStmt,
    });

  const specList = (stmts: IrStmt[]): IrStmt[] => {
    const out: IrStmt[] = [];
    for (const s of stmts) {
      if (s.kind === "varDecl" && consumer.narrowed.has(s.localId)) {
        const info = consumer.narrowed.get(s.localId)!;
        if (info.tag !== targetTag) {
          failed = true;
          return out;
        }
        continue;
      }
      if (s.kind === "if") {
        const cond = specExpr(s.cond);
        if (cond.kind === "boolLit") {
          const taken = cond.value ? s.then : (s.else_ ?? []);
          out.push(...specList(taken));
          continue;
        }
        out.push({
          ...s,
          cond,
          then: specList(s.then),
          else_: s.else_ ? specList(s.else_) : null,
        });
        continue;
      }
      if (s.kind === "block") {
        out.push({
          ...s,
          ...(s.labels ? { labels: s.labels.map(labelOf) } : {}),
          body: specList(s.body),
        });
        continue;
      }
      if (s.kind === "return") {
        if (s.value !== null) {
          out.push({ kind: "assign", localId: resultId, value: specExpr(s.value), loc: s.loc });
        }
        out.push({ kind: "break", label: exitLabel, loc: s.loc });
        continue;
      }
      const rewritten = transformStmtList([s], {
        expr: specExpr,
        stmt: renameStmt,
      });
      out.push(...rewritten);
    }
    return out;
  };

  const result = specList(consumer.fn.body);
  if (failed) return null;
  // Final fail-closed check: no reference to removed parameter or narrowed locals survives.
  const clean = everyStmtList(result, {
    expr: (e) => {
      if (
        (e.kind === "varRef" || e.kind === "incDec" || e.kind === "assignExpr") &&
        (e.localId === consumer.paramId || consumer.narrowed.has(e.localId))
      )
        return false;
      return true;
    },
    stmt: () => true,
  });
  if (!clean) return null;
  addedLocals.push(...pendingLocals);
  return result;
}

function emitWrapConsumerArm(
  wrap: UnionWrapLit,
  consumer: UnionConsumer,
  resultId: string,
  exitLabel: string,
  fresh: () => string,
  addedLocals: IrLocal[],
): IrStmt | null {
  const fieldLocals = new Map<string, string>();
  const decls: IrStmt[] = [];
  const pendingLocals: IrLocal[] = [];
  for (const field of wrap.value.fields) {
    const id = fresh();
    fieldLocals.set(field.name, id);
    pendingLocals.push({ id, name: field.name, type: field.value.type, mutable: false });
    decls.push({ kind: "varDecl", localId: id, init: field.value, loc: wrap.loc });
  }
  const body = specializeConsumerArm(
    consumer,
    wrap.tag,
    fieldLocals,
    resultId,
    exitLabel,
    fresh,
    pendingLocals,
  );
  if (body === null) return null;
  addedLocals.push(...pendingLocals);
  return { kind: "block", body: [...decls, ...body], loc: wrap.loc };
}

function emitTernaryFusion(
  expr: IrExpr,
  consumer: UnionConsumer,
  unionDef: IrUnionDef,
  shapes: ReadonlyMap<string, IrRecordShape>,
  resultId: string,
  exitLabel: string,
  fresh: () => string,
  addedLocals: IrLocal[],
): IrStmt | null {
  if (isCompleteUnionRecordWrap(expr, consumer.unionId, unionDef, shapes)) {
    return emitWrapConsumerArm(expr, consumer, resultId, exitLabel, fresh, addedLocals);
  }
  if (expr.kind === "ternary") {
    const thenStmt = emitTernaryFusion(
      expr.then,
      consumer,
      unionDef,
      shapes,
      resultId,
      exitLabel,
      fresh,
      addedLocals,
    );
    if (thenStmt === null) return null;
    const elseStmt = emitTernaryFusion(
      expr.else_,
      consumer,
      unionDef,
      shapes,
      resultId,
      exitLabel,
      fresh,
      addedLocals,
    );
    if (elseStmt === null) return null;
    return {
      kind: "if",
      cond: expr.cond,
      then: [thenStmt],
      else_: [elseStmt],
      loc: expr.loc,
    };
  }
  return null;
}

/** Find `consumer(u)` when it is the very first expression evaluated by `stmt`
 * (e.g. `const s = evalOp(u) & 0xffff`, `return evalOp(u) + 1`, `acc = evalOp(u)`),
 * so hoisting the fused computation right before `stmt` preserves exact
 * JavaScript evaluation order. */
function findLeadingConsumerCall(
  stmt: IrStmt,
  uId: string,
  consumers: ReadonlyMap<string, UnionConsumer>,
): (IrExpr & { kind: "call" }) | null {
  let expr: IrExpr | null = null;
  if (stmt.kind === "varDecl") expr = stmt.init;
  else if (stmt.kind === "assign") expr = stmt.value;
  else if (stmt.kind === "return") expr = stmt.value;
  else if (stmt.kind === "exprStmt") expr = stmt.expr;
  while (expr !== null) {
    if (
      expr.kind === "call" &&
      expr.args.length === 1 &&
      expr.args[0]?.kind === "varRef" &&
      expr.args[0].localId === uId &&
      consumers.has(expr.callee)
    ) {
      return expr;
    }
    if (
      expr.kind === "bin" ||
      expr.kind === "strConcat" ||
      expr.kind === "strEq" ||
      expr.kind === "strCmp"
    ) {
      expr = expr.left;
    } else if (expr.kind === "unary" || expr.kind === "toBool" || expr.kind === "toString") {
      expr = expr.operand;
    } else if (expr.kind === "ternary") {
      expr = expr.cond;
    } else {
      return null;
    }
  }
  return null;
}

function replaceExprIdentity(stmt: IrStmt, target: IrExpr, replacement: IrExpr): IrStmt {
  return transformStmtList([stmt], {
    expr: (e) => (e === target ? replacement : e),
    stmt: (s) => s,
  })[0]!;
}

export function fuseRecordUnionCalls(mod: IrModule): IrModule {
  if ((mod.unions?.length ?? 0) === 0 || (mod.records?.length ?? 0) === 0) return mod;
  const unions = new Map((mod.unions ?? []).map((u) => [u.id, u]));
  const shapes = new Map((mod.records ?? []).map((r) => [r.id, r]));

  const consumers = new Map<string, UnionConsumer>();
  const producers = new Map<string, UnionProducer>();
  for (const fn of mod.functions) {
    const c = matchConsumer(fn, unions, shapes);
    if (c !== null) consumers.set(fn.name, c);
    const p = matchProducer(fn, unions, shapes);
    if (p !== null) producers.set(fn.name, p);
  }
  if (consumers.size === 0) return mod;

  let changed = false;
  const globalIds = new Set((mod.globals ?? []).map((g) => g.id));

  const functions = mod.functions.map((fn): IrFunction => {
    if (fn.async || fn.generator !== undefined) return fn;
    const localsById = new Map(fn.locals.map((l) => [l.id, l]));
    const { reads, bad } = countLocalReads(fn);
    let used: Set<string> | null = null;
    let next = 0;
    const fresh = (): string => {
      if (used === null) {
        used = new Set(localsById.keys());
        collectLabels(fn.body, used);
      }
      let id: string;
      do {
        id = `%uf.${next++}`;
      } while (used.has(id) || globalIds.has(id));
      used.add(id);
      return id;
    };
    const addedLocals: IrLocal[] = [];
    const removedLocals = new Set<string>();
    const mutableLocals = new Set<string>();
    let budget = MAX_INLINE_BUDGET;
    let fnChanged = false;

    const rewriteList = (list: IrStmt[]): IrStmt[] => {
      const out: IrStmt[] = [];
      for (let i = 0; i < list.length; i++) {
        const s0 = list[i]!;
        const s1 = i + 1 < list.length ? list[i + 1]! : undefined;
        // Match `const u = <producer>;` followed by a statement whose very first
        // evaluated expression is `consumer(u)` (direct or wrapped, e.g. `eval(u) & 0xffff`).
        const consumerCall =
          s0.kind === "varDecl" && s0.init !== null && s1 !== undefined
            ? findLeadingConsumerCall(s1, s0.localId, consumers)
            : null;
        if (
          s0.kind === "varDecl" &&
          s0.init !== null &&
          s1 !== undefined &&
          consumerCall !== null
        ) {
          const uLocal = localsById.get(s0.localId);
          const directVarDecl = s1.kind === "varDecl" && s1.init === consumerCall;
          const directResLocal = directVarDecl ? localsById.get(s1.localId) : undefined;
          const consumer = consumers.get(consumerCall.callee);
          if (
            uLocal &&
            !uLocal.mutable &&
            !uLocal.boxed &&
            !uLocal.tdz &&
            uLocal.type.kind === "union" &&
            !bad.has(uLocal.id) &&
            reads.get(uLocal.id) === 1 &&
            (!directVarDecl ||
              (directResLocal !== undefined && !directResLocal.boxed && !directResLocal.tdz)) &&
            consumer !== undefined &&
            consumer.fn.name !== fn.name &&
            consumer.unionId === uLocal.type.unionId
          ) {
            const unionDef = unions.get(consumer.unionId)!;
            const makeResultPlan = (
              pendingLocals: IrLocal[],
            ): { resId: string; emitAfter: IrStmt | null; markMutable: string | null } => {
              if (directVarDecl && directResLocal !== undefined) {
                return {
                  resId: directResLocal.id,
                  emitAfter: null,
                  markMutable: directResLocal.id,
                };
              }
              const resId = fresh();
              pendingLocals.push({
                id: resId,
                name: resId,
                type: consumerCall.type,
                mutable: true,
              });
              const resRef: IrExpr = {
                kind: "varRef",
                localId: resId,
                type: consumerCall.type,
                loc: consumerCall.loc,
              };
              return {
                resId,
                emitAfter: replaceExprIdentity(s1, consumerCall, resRef),
                markMutable: null,
              };
            };
            // Case 1: producer is a direct call `P(args)`
            if (s0.init.kind === "call") {
              const producer = producers.get(s0.init.callee);
              if (
                producer !== undefined &&
                producer.unionId === consumer.unionId &&
                producer.fn.name !== fn.name &&
                producer.fn.name !== consumer.fn.name &&
                s0.init.args.length === producer.fn.params.length &&
                producer.size + consumer.size <= budget
              ) {
                const pendingLocals: IrLocal[] = [];
                const { resId, emitAfter, markMutable } = makeResultPlan(pendingLocals);
                const exitLabel = fresh();
                const pRename = new Map<string, string>();
                for (const l of producer.fn.locals) {
                  const id = fresh();
                  pRename.set(l.id, id);
                  pendingLocals.push({ ...l, id });
                }
                const pLabels = new Map<string, string>();
                const pLabelOf = (name: string): string => {
                  let mapped = pLabels.get(name);
                  if (mapped === undefined) {
                    mapped = fresh();
                    pLabels.set(name, mapped);
                  }
                  return mapped;
                };
                const paramDecls: IrStmt[] = producer.fn.params.map((p, idx) => ({
                  kind: "varDecl",
                  localId: pRename.get(p.localId)!,
                  init: s0.init!.kind === "call" ? s0.init!.args[idx]! : s0.init!,
                  loc: s0.loc,
                }));
                const renamedPBody = rewriteStmtIds(producer.fn.body, pRename, pLabelOf);
                let armFailed = false;
                const fusedPBody = transformStmtList(renamedPBody, {
                  expr: (e) => e,
                  stmt: (st) => {
                    if (
                      st.kind === "return" &&
                      isCompleteUnionRecordWrap(st.value, consumer.unionId, unionDef, shapes)
                    ) {
                      const arm = emitWrapConsumerArm(
                        st.value,
                        consumer,
                        resId,
                        exitLabel,
                        fresh,
                        pendingLocals,
                      );
                      if (arm === null) {
                        armFailed = true;
                        return st;
                      }
                      return arm;
                    }
                    return st;
                  },
                });
                if (!armFailed) {
                  budget -= producer.size + consumer.size;
                  fnChanged = true;
                  changed = true;
                  removedLocals.add(uLocal.id);
                  if (markMutable !== null) mutableLocals.add(markMutable);
                  addedLocals.push(...pendingLocals);
                  out.push({ kind: "varDecl", localId: resId, init: null, loc: s1.loc });
                  out.push({
                    kind: "block",
                    labels: [exitLabel],
                    body: [...paramDecls, ...fusedPBody],
                    loc: s0.loc,
                  });
                  if (emitAfter !== null) out.push(rewriteStmt(emitAfter));
                  i++; // consumed s1 too
                  continue;
                }
              }
            }
            // Case 2: producer is a ternary tree or direct unionWrap of recordLit
            if (
              isWrapTernaryTree(s0.init, consumer.unionId, unionDef, shapes) &&
              consumer.size * 2 <= budget
            ) {
              const pendingLocals: IrLocal[] = [];
              const { resId, emitAfter, markMutable } = makeResultPlan(pendingLocals);
              const exitLabel = fresh();
              const fused = emitTernaryFusion(
                s0.init,
                consumer,
                unionDef,
                shapes,
                resId,
                exitLabel,
                fresh,
                pendingLocals,
              );
              if (fused !== null) {
                budget -= consumer.size * 2;
                fnChanged = true;
                changed = true;
                removedLocals.add(uLocal.id);
                if (markMutable !== null) mutableLocals.add(markMutable);
                addedLocals.push(...pendingLocals);
                out.push({ kind: "varDecl", localId: resId, init: null, loc: s1.loc });
                out.push({
                  kind: "block",
                  labels: [exitLabel],
                  body: [fused],
                  loc: s0.loc,
                });
                if (emitAfter !== null) out.push(rewriteStmt(emitAfter));
                i++; // consumed s1 too
                continue;
              }
            }
          }
        }
        // Recurse into child statement lists
        out.push(rewriteStmt(s0));
      }
      return out;
    };

    const rewriteStmt = (s: IrStmt): IrStmt => {
      switch (s.kind) {
        case "block":
          return { ...s, body: rewriteList(s.body) };
        case "if":
          return {
            ...s,
            then: rewriteList(s.then),
            else_: s.else_ ? rewriteList(s.else_) : null,
          };
        case "while":
        case "doWhile":
        case "for":
        case "forOf":
          return { ...s, body: rewriteList(s.body) };
        case "switch":
          return {
            ...s,
            cases: s.cases.map((c) => ({ ...c, body: rewriteList(c.body) })),
          };
        case "tryCatch":
          return {
            ...s,
            tryBody: rewriteList(s.tryBody),
            catchBody: s.catchBody ? rewriteList(s.catchBody) : null,
            finallyBody: s.finallyBody ? rewriteList(s.finallyBody) : null,
          };
        default:
          return s;
      }
    };

    const newBody = rewriteList(fn.body);
    if (!fnChanged) return fn;
    const newLocals: IrLocal[] = [];
    for (const l of fn.locals) {
      if (removedLocals.has(l.id)) continue;
      newLocals.push(mutableLocals.has(l.id) ? { ...l, mutable: true } : l);
    }
    newLocals.push(...addedLocals);
    return { ...fn, locals: newLocals, body: newBody };
  });

  return changed ? { ...mod, functions } : mod;
}
