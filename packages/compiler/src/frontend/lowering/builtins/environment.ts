import { dynUndefinedExpr, varRef } from "../../../ir/build.js";
import * as ts from "../../ts7/adapter.js";
import { withoutParenthesesTypeWrappers } from "../../outer-expressions.js";
import { type Lowerer, PoisonError } from "../lowerer.js";
import { locOf } from "../../program.js";
import {
  heldEnvHoldDiag,
  heldEnvIdentityDiag,
  heldEnvReassignedDiag,
  heldEnvWriteDiag,
} from "../../../diagnostics/diagnostic.js";
import { bindingNeverReassigned } from "../binding-analysis.js";
import { builtinImportOf } from "./module-bindings.js";
import { constituentTypes } from "../../ts7/checker.js";
import { pairsSnapshotHelper } from "../pairs-snapshot.js";
import { definedEnvValue } from "../../defines.js";
import { constantStringKey } from "../constant-keys.js";
import { defaultAfterUndefined, lowerStaticallyUndefinedArgument } from "../optional-arguments.js";
import {
  BOOL,
  DYN,
  type IrExpr,
  type IrStmt,
  type IrType,
  STRING,
  type SrcLoc,
  VOID,
  UNDEFINED_T,
  arrayOf,
  isUnitType,
  typeEquals,
} from "../../../ir/ir.js";

/** The record type an env option converts into — the one `IrType` arm an
 * `env` value can flatten to pairs from. */
type IrRecordType = Extract<IrType, { kind: "record" }>;

/** An `env` option object → the [k, v, ...] pairs array cp.execSync
 * consumes. The value must be a record (an index-signature ProcessEnv
 * snapshot — `{ ...process.env, X: y }` — or a plain string-map): its
 * string-typed fields and, for index-signature shapes, overflow entries
 * flatten in JS own-key order, undefined-armed values SKIPPED (Node
 * drops undefined env entries). Reuses the interned overflow-keys/read
 * machinery. */
export function recordToEnvPairs(lowerer: Lowerer, node: ts.Expression): IrExpr {
  return envPairsFromValue(lowerer, node, lowerer.lowerExpr(node), null);
}

/** The pairs array for an `env` option value that has ALREADY been lowered,
 * so a caller that also needs the value's presence still reads it once. A
 * record converts directly; a checked-dynamic value takes the slot's checked
 * conversion into the record the option's own type names (`slot`), or into
 * the env record, and a value that type does not admit throws there (Node
 * validates nothing here, but a checked conversion the program asked for
 * keeps the value it was given). */
function envPairsFromValue(
  lowerer: Lowerer,
  node: ts.Expression,
  v: IrExpr,
  slot: IrType | null,
): IrExpr {
  if (v.type.kind === "dyn") {
    const declared = slot ?? lowerer.mapTypeOf(lowerer.typeOf(node));
    const target: IrType =
      declared?.kind === "record"
        ? declared
        : { kind: "record", shapeId: lowerer.shapes.intern([], false, lowerer.envValueType()) };
    v = lowerer.coerceInto(node, v, target);
  }
  if (v.type.kind !== "record") {
    lowerer.noLowering(
      `an env option of '${lowerer.fmt(v.type)}' values`,
      node,
      "pass a string-keyed object (spread process.env or build a Record<string, string>)",
    );
  }
  const helper = lowerer.envToPairsHelper(v.type.shapeId, locOf(node));
  if (helper === null) {
    lowerer.noLowering(
      `an env option of '${lowerer.fmt(v.type)}' values`,
      node,
      "env fields must be strings (or string | undefined)",
    );
  }
  return { kind: "call", callee: helper, args: [v], type: arrayOf(STRING), loc: locOf(node) };
}

/** An options `env` member that may be absent: a record, an optional
 * (`Record | undefined`) value, or a checked-dynamic / untyped one that may
 * hold either. The presence bit and the replacement pairs are separate at the
 * runtime slots, so an absent value must not convert to an empty environment,
 * and Node reads presence as ToBoolean (its `normalizeSpawnArguments` branches
 * on `!options.env`): `undefined`, `null`, and every other falsy value inherit
 * this process's environment.
 *
 * The member's expression is evaluated ONCE, into a hidden local: the value
 * may be an inline ternary or a call whose side effects must not run twice,
 * while the presence test and the pair conversion both read it. `hasEnv`
 * carries the evaluation, and must be evaluated before `envPairs` — every
 * caller passes the two in that order, at the members' source positions.
 *
 * With `holdValue`, a record value is held by `hasEnv` too (whose result is
 * then the literal `true`), so `envPairs` only flattens what was held: a
 * caller may evaluate `hasEnv` at the member and `envPairs` once every other
 * option has run, as Node enumerates the environment only after the options
 * literal is built. */
export function lowerOptionalEnvOption(
  lowerer: Lowerer,
  node: ts.Expression,
  loc: SrcLoc,
  holdValue = false,
): { hasEnv: IrExpr; envPairs: IrExpr } | null {
  const absentType = lowerer.mapTypeOf(lowerer.typeOf(node));
  const empty: IrExpr = { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc };
  const absent: IrExpr = { kind: "boolLit", value: false, type: BOOL, loc };
  // A statically absent value inherits, but its expression (`void f()`, a
  // call typed `undefined`, a ternary whose arms are both undefined) still
  // runs exactly once at the member's position. Its effects ride `hasEnv`,
  // which every caller evaluates unconditionally and before `envPairs`:
  // `envPairs` is read only when `hasEnv` is true (spawnSync's entry-point
  // ternary, the runtime's presence slot), so effects placed there never run.
  const absentAfter = (value: IrExpr | null): { hasEnv: IrExpr; envPairs: IrExpr } => ({
    hasEnv: value === null ? absent : defaultAfterUndefined(value, absent),
    envPairs: empty,
  });
  if (absentType?.kind === "undefinedT" || absentType?.kind === "void") {
    return absentAfter(lowerStaticallyUndefinedArgument(lowerer, node));
  }
  // A record held at the member: the pairs flatten the held value later.
  const heldRecord = (
    read: IrExpr,
    record: IrRecordType | null,
  ): { hasEnv: IrExpr; envPairs: IrExpr } => {
    const holder = lowerer.declareHiddenLocal("%envOption", read.type);
    return {
      hasEnv: {
        kind: "seqExpr",
        stmts: [{ kind: "varDecl", localId: holder.id, init: read, loc }],
        result: { kind: "boolLit", value: true, type: BOOL, loc },
        type: BOOL,
        loc,
      },
      envPairs: envPairsFromValue(lowerer, node, varRef(holder.id, read.type, loc), record),
    };
  };
  if (absentType?.kind === "record") {
    if (holdValue) return heldRecord(lowerer.lowerExpr(node), null);
    return {
      hasEnv: { kind: "boolLit", value: true, type: BOOL, loc },
      envPairs: recordToEnvPairs(lowerer, node),
    };
  }
  // The record a checked-dynamic value converts into: the one the checker
  // type names (`Record | undefined`'s record arm), so a value the slot does
  // not admit throws at the conversion.
  let record: IrRecordType | null = null;
  if (absentType?.kind === "union") {
    const def = lowerer.unions.get(absentType.unionId);
    if (!def) return null;
    if (lowerer.armTag(absentType.unionId, UNDEFINED_T) < 0) return null;
    const records = def.arms.filter((arm) => arm.kind === "record");
    if (records.length !== 1 || def.arms.some((arm) => arm.kind === "nullT")) return null;
    record = records[0]!;
  } else if (absentType !== null && absentType.kind !== "dyn") {
    return null;
  }
  const read = lowerer.lowerExpr(node);
  // The lowered value may be narrower than the checker type: a JavaScript
  // ternary over a spread lowers to a checked-dynamic value while tsc types
  // it `Record | undefined` (#5422).
  if (isUnitType(read.type)) {
    // Statically absent — the option inherits, and the expression's own
    // effects (none for a unit literal) still run, through `hasEnv`.
    return absentAfter(read.kind === "unitLit" ? null : read);
  }
  if (read.type.kind === "record") {
    if (holdValue) return heldRecord(read, record);
    return {
      hasEnv: { kind: "boolLit", value: true, type: BOOL, loc },
      envPairs: envPairsFromValue(lowerer, node, read, record),
    };
  }
  // The optional value the lowering produced may name a DIFFERENT union than
  // the checker type: `{ ...process.env, X: y }` is the spread record with a
  // field, not the declared `Record` shape. Its own arms decide, and they
  // must be exactly the record plus the undefined arm — anything else keeps
  // the fence.
  const union = read.type.kind === "union" ? optionalEnvUnion(lowerer, read.type.unionId) : null;
  if (union === null && read.type.kind !== "dyn") return null;
  const holder = lowerer.declareHiddenLocal("%envOption", read.type);
  const stmts: IrStmt[] = [{ kind: "varDecl", localId: holder.id, init: read, loc }];
  const held = (): IrExpr => varRef(holder.id, read.type, loc);
  // Presence: the union's undefined arm when the value carries one, else
  // Node's ToBoolean over the checked-dynamic value (the same rule the
  // dynamic `stdio[0]` member takes).
  const present = (): IrExpr =>
    union === null
      ? { kind: "dynTest", test: "truthy", value: held(), type: BOOL, loc }
      : {
          kind: "unionIsTag",
          unionId: union.unionId,
          tag: union.undefinedTag,
          negated: true,
          value: held(),
          type: BOOL,
          loc,
        };
  // Only the present branch converts: an absent value inherits the parent
  // environment instead of starting the child with an empty one.
  const pairs =
    union === null
      ? envPairsFromValue(lowerer, node, held(), record)
      : pairsOfRecordArm(lowerer, union, held(), loc);
  if (pairs === null) return null;
  return {
    hasEnv: { kind: "seqExpr", stmts, result: present(), type: BOOL, loc },
    envPairs: {
      kind: "ternary",
      cond: present(),
      then: pairs,
      else_: empty,
      type: arrayOf(STRING),
      loc,
    },
  };
}

/** The `Record | undefined` arms of a union an `env` value lowered to, or null
 * when the union is any other shape. */
function optionalEnvUnion(
  lowerer: Lowerer,
  unionId: string,
): { unionId: string; undefinedTag: number; record: IrRecordType } | null {
  const def = lowerer.unions.get(unionId);
  if (!def || def.arms.length !== 2) return null;
  const undefinedTag = lowerer.armTag(unionId, UNDEFINED_T);
  const records = def.arms.filter((arm) => arm.kind === "record");
  if (undefinedTag < 0 || records.length !== 1) return null;
  return { unionId, undefinedTag, record: records[0]! };
}

/** The present branch's pairs for a `Record | undefined` value: narrow the
 * record arm and flatten it, or null when the shape cannot convert. */
function pairsOfRecordArm(
  lowerer: Lowerer,
  union: { unionId: string; record: IrRecordType },
  value: IrExpr,
  loc: SrcLoc,
): IrExpr | null {
  const helper = lowerer.envToPairsHelper(union.record.shapeId, loc);
  if (helper === null) return null;
  return {
    kind: "call",
    callee: helper,
    args: [
      {
        kind: "unionNarrow",
        unionId: union.unionId,
        tag: lowerer.armTag(union.unionId, union.record),
        value,
        type: union.record,
        loc,
      },
    ],
    type: arrayOf(STRING),
    loc,
  };
}

/** True iff `node` is THE ambient `process.env` object itself (the
 * receiver of an env read). Strict about the node's shape: a caller that
 * takes a receiver from source wants isAmbientProcessEnv instead, which
 * looks through the wrappers erased at runtime. */
export function isProcessEnv(lowerer: Lowerer, node: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(node) && lowerer.stdlibGlobalMember(node, "process") === "env"
  );
}

/** Whether `node` is the `Object.defineProperty(process.env, …)` call whose
 * result IS the environment object: Node answers the target, so a member
 * operation through it aliases the live table exactly as `process.env` does.
 * The call runs its own expression, which those operations evaluate first
 * (withEnvValue). */
function envDefineResult(lowerer: Lowerer, node: ts.Expression): boolean {
  if (!ts.isCallExpression(node) || node.arguments.nodes.length !== 3) return false;
  const callee = withoutParenthesesTypeWrappers(node.expression);
  if (!ts.isPropertyAccessExpression(callee)) return false;
  if (lowerer.stdlibGlobalMember(callee, "Object") !== "defineProperty") return false;
  const target = node.arguments.nodes[0];
  return target !== undefined && isAmbientProcessEnv(lowerer, target);
}

/** The statement that runs an environment value's own expression where a
 * member operation would otherwise use only a snapshot of it: the
 * Object.defineProperty(process.env, …) call defines the property and answers
 * the live environment, so a read, write or delete through it runs it first. */
export function withEnvValue(lowerer: Lowerer, node: ts.Expression, operation: IrStmt): IrStmt {
  return envDefineResult(lowerer, withoutParenthesesTypeWrappers(node))
    ? { kind: "block", body: [lowerer.lowerExprStatement(node), operation], loc: operation.loc }
    : operation;
}

/** The same evaluation, for an expression that reads the environment. */
export function afterEnvValue(lowerer: Lowerer, node: ts.Expression, read: IrExpr): IrExpr {
  const effects = envValueEffects(lowerer, node);
  return effects.length === 0
    ? read
    : { kind: "seqExpr", stmts: effects, result: read, type: read.type, loc: read.loc };
}

/** The same evaluation, for an operation the caller builds from statements. */
export function envValueEffects(lowerer: Lowerer, node: ts.Expression): IrStmt[] {
  return envDefineResult(lowerer, withoutParenthesesTypeWrappers(node))
    ? [lowerer.lowerExprStatement(node)]
    : [];
}

/** Whether `node` is a value HELD from `process.env` through a chain of
 * bindings: `const env = process.env`, `const alias = env`, or the
 * destructured `const { env } = process`. Node's held value IS the
 * environment object. Here the binding holds a snapshot record of it:
 * MEMBER accesses (`env.X`, `env[k]`, their writes, `delete env.X`) reroute
 * to the live table (see heldEnvValueType), and every BARE use re-snapshots
 * the environment at that use (see lowerIdentifierExpr), so both observe
 * the environment as Node's single object would.
 *
 * The ambient `process.env` itself is NOT a hold (depth === 0): it keeps
 * its own direct lowering (envGet/envSet intrinsics, its existing snapshot
 * when it escapes as a value), which is what Node's reads and writes see. */
export function holdsEnvSnapshot(
  lowerer: Lowerer,
  node: ts.Expression | undefined,
  depth = 0,
): boolean {
  if (node === undefined) return false;
  let inner: ts.Expression = node;
  for (;;) {
    if (
      ts.isParenthesizedExpression(inner) ||
      ts.isAsExpression(inner) ||
      ts.isNonNullExpression(inner) ||
      ts.isSatisfiesExpression(inner)
    ) {
      inner = inner.expression;
      continue;
    }
    break;
  }
  // At depth 0 this IS the ambient object, not a value held from it; as a
  // binding's initializer (depth >= 1) it is the hold's source.
  if (isProcessEnv(lowerer, inner)) return depth > 0;
  if (envDefineResult(lowerer, inner)) return true;
  if (!ts.isIdentifier(inner) || depth >= 4) return false;
  // `import { env } from "node:process"` (or its CommonJS destructuring
  // twin) binds the same environment object Node exports, so it is a hold
  // like `const env = process.env`: member accesses alias the live table
  // and bare uses re-snapshot.
  const imported = builtinImportOf(lowerer, inner);
  if (imported !== null && imported.module === "process" && imported.member === "env") return true;
  const symbol = lowerer.checker.getSymbolAtLocation(inner);
  const decl = symbol?.valueDeclaration ?? symbol?.declarations[0];
  if (decl === undefined) return false;
  // `const env = process.env` (or an identifier alias of one). The symbol's
  // value declaration is the `const` itself; the written identifier here is
  // a different node than the declared name, so no node identity check.
  // A binding the program reassigns holds the environment only until the
  // reassignment, so it is not a hold (refuseHeldEnvCopyHold refuses it).
  if (ts.isVariableDeclaration(decl)) {
    return (
      holdsEnvSnapshot(lowerer, decl.initializer, depth + 1) &&
      !reassignedBinding(lowerer, symbol!, decl)
    );
  }
  // `const { env } = process` (also `{ env: held }`).
  if (ts.isBindingElement(decl) && ts.isObjectBindingPattern(decl.parent)) {
    const declaration = decl.parent.parent;
    const named = decl.propertyName ?? decl.name;
    if (
      ts.isVariableDeclaration(declaration) &&
      ts.isIdentifier(named) &&
      named.text === "env" &&
      declaration.initializer !== undefined
    ) {
      return (
        lowerer.isStdlibGlobal(declaration.initializer, "process") &&
        !reassignedBinding(lowerer, symbol!, declaration)
      );
    }
  }
  return false;
}

/** Whether something writes the binding after its declaration: a `let` or
 * `var` the file assigns (bindingNeverReassigned). A `const` never is. */
function reassignedBinding(
  lowerer: Lowerer,
  symbol: ts.Symbol,
  declaration: ts.VariableDeclaration,
): boolean {
  const list = declaration.parent;
  if (ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const) !== 0) return false;
  return !bindingNeverReassigned(lowerer.bindingScope(), symbol, declaration);
}

/** True iff `node` is THE ambient `process.env` object, looking through
 * parentheses and the erased wrappers (`as`, `!`, `satisfies`): they name
 * the same object at runtime, so `(process.env).X` and `process.env!.X`
 * read, write and delete from the environment exactly as the bare form
 * does. */
export function isAmbientProcessEnv(lowerer: Lowerer, node: ts.Expression): boolean {
  return isProcessEnv(lowerer, withoutParenthesesTypeWrappers(node));
}

/** Whether an expression is the environment object to Node: the ambient
 * `process.env` (isAmbientProcessEnv) or a value held from it
 * (holdsEnvSnapshot). */
export function denotesEnvironment(lowerer: Lowerer, node: ts.Expression): boolean {
  return isAmbientProcessEnv(lowerer, node) || holdsEnvSnapshot(lowerer, node);
}

/** `a === b`, `a == b` and their negations where an operand is the
 * environment object (denotesEnvironment). Every use of a held value reads
 * a snapshot, so the snapshots would never be identical, while Node
 * compares the one environment object:
 * - two operands that both denote it compare equal, folded (neither
 *   operand has an effect: each is a binding read or `process.env`);
 * - one compared with a primitive, `null` or `undefined` keeps the
 *   ordinary lowering, whose answer (never equal) is Node's;
 * - one compared with another object is refused (heldEnvIdentityDiag).
 * Null when no operand denotes the environment. */
export function lowerEnvironmentIdentity(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  loc: SrcLoc,
): IrExpr | null {
  const op = expr.operatorToken.kind;
  const negated =
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsToken;
  if (
    !negated &&
    op !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
    op !== ts.SyntaxKind.EqualsEqualsToken
  )
    return null;
  const call = (operand: ts.Expression): boolean =>
    envDefineResult(lowerer, withoutParenthesesTypeWrappers(operand));
  const leftCall = call(expr.left);
  const rightCall = call(expr.right);
  const left = leftCall || denotesEnvironment(lowerer, expr.left);
  const right = rightCall || denotesEnvironment(lowerer, expr.right);
  if (!left && !right) return null;
  if (left && right) {
    const stmts = [
      ...(leftCall ? [lowerer.lowerExprStatement(expr.left)] : []),
      ...(rightCall ? [lowerer.lowerExprStatement(expr.right)] : []),
    ];
    const folded: IrExpr = { kind: "boolLit", value: !negated, type: BOOL, loc };
    return stmts.length === 0
      ? folded
      : { kind: "seqExpr", stmts, result: folded, type: BOOL, loc };
  }
  if (isPrimitiveOperand(lowerer.typeOf(left ? expr.right : expr.left))) return null;
  lowerer.pushDiag(heldEnvIdentityDiag(loc));
  throw new PoisonError();
}

/** Whether a checker type has only primitive values (`null` and `undefined`
 * included), which are never the environment object. */
function isPrimitiveOperand(type: ts.Type): boolean {
  if ((type.flags & ts.TypeFlags.Union) !== 0)
    return constituentTypes(type).every(isPrimitiveOperand);
  return (
    (type.flags &
      (ts.TypeFlags.Null |
        ts.TypeFlags.Undefined |
        ts.TypeFlags.Void |
        ts.TypeFlags.StringLike |
        ts.TypeFlags.NumberLike |
        ts.TypeFlags.BooleanLike |
        ts.TypeFlags.BigIntLike |
        ts.TypeFlags.ESSymbolLike)) !==
    0
  );
}

/** The receiver expression of a write target — the assignment's or delete's
 * access (`env.X`, `env[k]`), through any compound/update wrapping. Null for
 * targets that write no entry of a receiver. */
function writeTargetReceiver(node: ts.Node): ts.Expression | null {
  if (ts.isBinaryExpression(node)) return writeTargetReceiver(node.left);
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
    return writeTargetReceiver(node.operand);
  }
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    return node.expression;
  }
  return null;
}

/** Whether a MEMBER access (`env.X`, `env[k]`, and their writes) through a
 * value HELD from `process.env` can go to the live environment table: the
 * held binding's type must be exactly the env snapshot record (a pure
 * index-signature shape whose value slot is `string | undefined`, what
 * `process.env` maps to). Returns that value type, or null — a hold whose
 * type differs keeps the snapshot record for reads and refuses writes (see
 * refuseHeldEnvWrite). Member accesses alias the live table the way Node's
 * do. A BARE use of the held value (a spread source, Object.keys, an
 * argument, a return) is not a member access and takes a fresh snapshot of
 * the environment at that use site (lowerIdentifierExpr). */
export function heldEnvValueType(lowerer: Lowerer, receiver: ts.Expression): IrType | null {
  if (!holdsEnvSnapshot(lowerer, receiver)) return null;
  return envRecordValueType(lowerer, lowerer.mapTypeOf(lowerer.typeOf(receiver)));
}

/** The env-record value type a hold must have to alias the live table —
 * a pure index-signature record (no fields, not a tuple) whose value slot
 * is the `string | undefined` union, which is what `process.env` maps to.
 * Null for every other type. */
function envRecordValueType(lowerer: Lowerer, mapped: IrType | null): IrType | null {
  if (mapped?.kind !== "record") return null;
  const shape = lowerer.shapes.get(mapped.shapeId);
  if (!shape || shape.tuple || shape.fields.length > 0 || shape.indexValue === undefined)
    return null;
  const value = lowerer.envValueType();
  return typeEquals(shape.indexValue, value) ? value : null;
}

/** Refuse a BINDING that holds `process.env` under a type which is not the
 * env record — `const env: Record<string, string> = process.env as any`, a
 * fixed-field annotation, `const e: any = process.env`. Node's hold IS the
 * environment object, so member reads through it see the live table;
 * here the hold is a snapshot record taken at the initializer, so reads
 * would silently observe the environment as it was then (writes are
 * already refused — refuseHeldEnvWrite). Refuse the hold where it is
 * created instead of letting its later reads drift. `name` is the bound
 * identifier, `blame` the declaration the diagnostic points at. */
export function refuseHeldEnvCopyHold(lowerer: Lowerer, name: ts.Identifier, blame: ts.Node): void {
  if (
    ts.isVariableDeclaration(blame) &&
    holdsEnvSnapshot(lowerer, blame.initializer, 1) &&
    !holdsEnvSnapshot(lowerer, name)
  ) {
    // Initialized from process.env but reassigned later (holdsEnvSnapshot).
    lowerer.pushDiag(heldEnvReassignedDiag(locOf(blame)));
    throw new PoisonError();
  }
  if (!holdsEnvSnapshot(lowerer, name)) return;
  if (envRecordValueType(lowerer, lowerer.mapTypeOf(lowerer.typeOf(name))) !== null) return;
  lowerer.pushDiag(heldEnvHoldDiag(locOf(blame)));
  throw new PoisonError();
}

/** Refuse a write through a value HELD from `process.env` that cannot take
 * the live path: the compound and update forms (`env.X += v`, `env.X++`)
 * reach this wrapper, and so does any write through a hold whose type is
 * not the env record. The held value is a snapshot record, so such a write
 * would land on the copy while the real environment kept its old value;
 * Node writes setenv(3) through the very same object, so a program relying
 * on it would silently diverge. Plain `=`, computed-key and `delete` writes
 * through the env record alias the live table instead (lower-stmts.ts,
 * element-access.ts); `target` is the write's or delete's access node. */
export function refuseHeldEnvWrite(lowerer: Lowerer, target: ts.Node): void {
  const receiver = writeTargetReceiver(target);
  if (receiver === null || !holdsEnvSnapshot(lowerer, receiver)) return;
  lowerer.pushDiag(heldEnvWriteDiag(locOf(target)));
  throw new PoisonError();
}

/** The interned `string | undefined` union — the type every env read
 * produces (withUndefinedArm interns [string, undefined] in canonical
 * order, so the string arm's tag is 0 and the undefined arm's is 1,
 * program-wide). */
export function envValueType(lowerer: Lowerer): IrType {
  return lowerer.withUndefinedArm(STRING);
}

/** `process.env.NAME` → the process.envGet intrinsic with a literal key
 * (the element form lands in lowerElementAccess). getenv(3) at runtime:
 * present wraps the string arm, absent yields the interned
 * undefined-arm instance. Null for non-env receivers. */
export function lowerProcessEnvGet(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken) return null;
  if (!lowerer.isProcessEnv(expr.expression)) return null;
  const loc = locOf(expr);
  const key: IrExpr = {
    kind: "strLit",
    value: expr.name.text,
    type: STRING,
    loc: locOf(expr.name),
  };
  return { kind: "libCall", fn: "process.envGet", args: [key], type: lowerer.envValueType(), loc };
}

/** Refuses a write or delete of a defined environment variable: the
 * conditions its value decides were resolved at build time (the `if`
 * statements of JavaScript text, define-branches.ts, and the constant
 * conditions of TypeScript, constant-conditions.ts), so they could not
 * follow the change. A bracket key that reads a `const` string binding
 * names the same variable as the literal it holds (constant-keys.ts). */
export function refuseDefinedEnvWrite(lowerer: Lowerer, key: IrExpr, node: ts.Node): void {
  const fromIr =
    key.kind === "strLit"
      ? key.value
      : ts.isElementAccessExpression(node)
        ? constantStringKey(lowerer, node.argumentExpression)
        : null;
  refuseDefinedEnvName(lowerer, fromIr, node);
}

/** The same refusal for a computed key read from source: its value decides
 * the variable however its static type maps (`any` and `unknown` included). */
export function refuseDefinedEnvKey(lowerer: Lowerer, key: ts.Expression, node: ts.Node): void {
  refuseDefinedEnvName(lowerer, constantStringKey(lowerer, key), node);
}

function refuseDefinedEnvName(lowerer: Lowerer, name: string | null, node: ts.Node): void {
  if (name !== null && definedEnvValue(lowerer.define, name) !== undefined) {
    lowerer.unsupported(
      "SC1090",
      node,
      `changing process.env.${name} when --define fixes its value`,
      "the conditions it decides were resolved at build time, so they would not follow the change",
    );
  }
}

export function lowerProcessLoadEnvFile(lowerer: Lowerer, call: ts.CallExpression): IrExpr {
  if (call.arguments.nodes.length > 1 || call.arguments.nodes.some(ts.isSpreadElement)) {
    lowerer.noLowering("process.loadEnvFile with spread or extra arguments", call);
  }
  const loc = locOf(call);
  const path: IrExpr = call.arguments.nodes[0]
    ? lowerer.lowerExprExpecting(call.arguments.nodes[0], DYN)
    : dynUndefinedExpr(loc);
  const load: IrExpr = {
    kind: "libCall",
    fn: "process.loadEnvFile",
    args: [path],
    type: VOID,
    loc,
  };
  if (ts.isExpressionStatement(call.parent)) return load;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: load, loc }],
    result: dynUndefinedExpr(loc),
    type: DYN,
    loc,
  };
}

/** The interned `%env.snapshot` helper behind `process.env` as a VALUE: a
 * fresh `{ [k: string]: string | undefined }` record built over environ —
 * envPairs hands the [k0, v0, k1, v1, ...] strings in environ order and
 * the helper keyed-writes each pair into the record's overflow map (JS
 * own-key order follows insertion, exactly Node's Object.keys order over
 * process.env). The target shape must be a pure index-signature record
 * whose value slot is the `string | undefined` union (what ProcessEnv
 * maps to); anything else answers null and the caller keeps its fence. */
export function envSnapshotHelper(lowerer: Lowerer, shapeId: string, loc: SrcLoc): string | null {
  return pairsSnapshotHelper(lowerer, shapeId, loc, {
    keyPrefix: "env",
    libCall: "process.envPairs",
    indexValueOk: (indexValue) => typeEquals(indexValue, lowerer.envValueType()),
  });
}
