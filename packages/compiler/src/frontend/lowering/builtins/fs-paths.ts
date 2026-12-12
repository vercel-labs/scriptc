/* fs path arguments given as file: URLs. Node converts a URL path with
 * fileURLToPath inside each function (getValidatedPath), after every
 * argument has been evaluated, and validates some arguments before the
 * path and others after it. A URL-typed path lowers to the same
 * conversion (url.fileURLToPathUrl). The later arguments through the last
 * one with side effects are evaluated into hidden locals before the
 * conversion, in source order, so they run even when it throws and each
 * reads what it reads in Node. Before the conversion, an earlier string
 * path gets its null-byte check (copyFileSync, renameSync) and a runtime
 * readFileSync encoding its name check, which Node runs first. existsSync
 * and the fs.promises functions convert to a value instead
 * (url.fileURLToPathValue) and answer false or a rejected promise for a
 * conversion error. An argument Node validates before the path must
 * otherwise be absent or a literal that passes that validation; other
 * forms fence with SC2020. */
import * as ts from "../../ts7/adapter.js";
import { withoutParentheses, withoutParenthesesTypeWrappers } from "../../outer-expressions.js";
import { type Lowerer } from "../lowerer.js";
import { isJsSourceFile, locOf } from "../../program.js";
import { sideEffectFreeOptionValue } from "../surfaces.js";
import { boolLit, strLit, varRef } from "../../../ir/build.js";
import { BOOL, DYN, type IrExpr, type IrStmt, STRING, URL_T, VOID } from "../../../ir/ir.js";
import { InternalCompilerError } from "../../../errors.js";

interface FsPathRow {
  /** The path parameter indexes. */
  readonly paths: readonly number[];
  /** Whether Node validates the paths before every other argument
   * (otherwise the options come first). */
  readonly pathsFirst: boolean;
  /** The path parameters' names in Node's errors, when they are not `path`. */
  readonly names?: readonly string[];
  /** How Node treats an untyped path that is not a string, a URL or a
   * Uint8Array, for the functions checked against Node 24: "validate"
   * throws ERR_INVALID_ARG_TYPE (getValidatedPath); "descriptor" first
   * asks whether the value is a file descriptor, which converts it to a
   * number (so a symbol throws that conversion's TypeError), and then
   * validates. Absent where Node does something else (realpathSync
   * converts the value to a string, truncateSync has a deprecated
   * descriptor form): those keep the checked cast. */
  readonly untyped?: "validate" | "descriptor";
}

/** The fs functions whose path parameters accept a URL: the synchronous
 * forms and the callback rename (renameSync's spelling of the same two
 * paths). */
const FS_URL_PATHS: Readonly<Record<string, FsPathRow>> = {
  accessSync: { paths: [0], pathsFirst: true, untyped: "validate" },
  appendFileSync: { paths: [0], pathsFirst: false, untyped: "descriptor" },
  chmodSync: { paths: [0], pathsFirst: true, untyped: "validate" },
  chownSync: { paths: [0], pathsFirst: true, untyped: "validate" },
  copyFileSync: { paths: [0, 1], pathsFirst: true, names: ["src", "dest"], untyped: "validate" },
  lchownSync: { paths: [0], pathsFirst: true, untyped: "validate" },
  lstatSync: { paths: [0], pathsFirst: true, untyped: "validate" },
  mkdirSync: { paths: [0], pathsFirst: false, untyped: "validate" },
  mkdtempSync: { paths: [0], pathsFirst: false, names: ["prefix"], untyped: "validate" },
  openSync: { paths: [0], pathsFirst: true, untyped: "validate" },
  opendirSync: { paths: [0], pathsFirst: true, untyped: "validate" },
  readFileSync: { paths: [0], pathsFirst: false, untyped: "descriptor" },
  readdirSync: { paths: [0], pathsFirst: false, untyped: "validate" },
  realpathSync: { paths: [0], pathsFirst: false },
  "realpathSync.native": { paths: [0], pathsFirst: false, untyped: "validate" },
  rename: { paths: [0, 1], pathsFirst: true, names: ["oldPath", "newPath"], untyped: "validate" },
  renameSync: {
    paths: [0, 1],
    pathsFirst: true,
    names: ["oldPath", "newPath"],
    untyped: "validate",
  },
  rmSync: { paths: [0], pathsFirst: false, untyped: "validate" },
  rmdirSync: { paths: [0], pathsFirst: true, untyped: "validate" },
  statSync: { paths: [0], pathsFirst: true, untyped: "validate" },
  truncateSync: { paths: [0], pathsFirst: true },
  unlinkSync: { paths: [0], pathsFirst: true, untyped: "validate" },
  writeFileSync: { paths: [0], pathsFirst: false, untyped: "descriptor" },
};

/** The fs.promises functions with path parameters. */
const FSP_PATHS: Readonly<Record<string, FsPathRow>> = {
  access: { paths: [0], pathsFirst: true },
  appendFile: { paths: [0], pathsFirst: false },
  chmod: { paths: [0], pathsFirst: true },
  chown: { paths: [0], pathsFirst: true },
  copyFile: { paths: [0, 1], pathsFirst: true, names: ["src", "dest"] },
  lchown: { paths: [0], pathsFirst: true },
  lstat: { paths: [0], pathsFirst: true },
  mkdir: { paths: [0], pathsFirst: false },
  mkdtemp: { paths: [0], pathsFirst: false, names: ["prefix"] },
  open: { paths: [0], pathsFirst: true },
  opendir: { paths: [0], pathsFirst: true },
  readFile: { paths: [0], pathsFirst: false },
  readdir: { paths: [0], pathsFirst: false },
  realpath: { paths: [0], pathsFirst: false },
  rename: { paths: [0, 1], pathsFirst: true, names: ["oldPath", "newPath"] },
  rm: { paths: [0], pathsFirst: true },
  rmdir: { paths: [0], pathsFirst: true },
  stat: { paths: [0], pathsFirst: true },
  truncate: { paths: [0], pathsFirst: true },
  unlink: { paths: [0], pathsFirst: true },
  writeFile: { paths: [0], pathsFirst: false },
};

/** What a path argument of an fs call lowers to (Lowerer.fsPathPlans). */
export type FsPathPlan =
  /** The first URL path: the later arguments with effects, the earlier
   * string paths to check, and a runtime encoding to check, all before the
   * conversion. */
  | {
      kind: "convert";
      staged: ts.Expression[];
      checks: { path: ts.Expression; name: string }[];
      encoding: ts.Expression | null;
      /** The planned path is a string, not a URL: its null-byte check runs
       * after the later arguments with effects are evaluated, before the
       * call. `checks` and `encoding` stay empty for this form. */
      stringCheck?: string;
      /** The planned path is an untyped value: its value validation runs
       * after the later arguments with effects are evaluated, before the
       * call, so a later expression's effects are not skipped. */
      untypedCheck?: { name: string; descriptor: boolean };
    }
  /** A string path that a later URL path checks: the local that holds it,
   * once lowered. */
  | { kind: "save"; local: string | null }
  /** A URL path whose conversion error becomes false or a rejection: the
   * local that holds the conversion's value. */
  | { kind: "value"; local: string };

function isUrlArgument(lowerer: Lowerer, node: ts.Expression | undefined): boolean {
  return node !== undefined && lowerer.mapTypeOf(lowerer.typeOf(node))?.kind === "url";
}

/** A literal that Node's option validation accepts before it reads the
 * path: a string (the checker admits only the declared encodings, flags
 * and type names), a boolean, an integer in [0, 2^31 - 1] (every numeric
 * option of these functions accepts that range), undefined or null, or an
 * object literal of those. */
function preValidatedLiteral(node: ts.Expression): boolean {
  const e = withoutParentheses(node);
  if (ts.isStringLiteralLike(e)) return true;
  if (
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword
  )
    return true;
  if (ts.isIdentifier(e)) return e.text === "undefined";
  if (ts.isNumericLiteral(e)) {
    const value = Number(e.text);
    return Number.isInteger(value) && value >= 0 && value <= 2147483647;
  }
  if (ts.isObjectLiteralExpression(e)) {
    return e.properties.nodes.every(
      (p) =>
        ts.isPropertyAssignment(p) &&
        !ts.isComputedPropertyName(p.name) &&
        preValidatedLiteral(p.initializer),
    );
  }
  return false;
}

const HINT = "convert the URL first: fileURLToPath(url) from node:url";

/** SC2020 for an argument Node validates before the paths that is neither
 * absent nor a literal passing that validation, other than a string
 * readFileSync encoding (returned: it is checked before the conversion).
 * writeFileSync/appendFileSync's data is checked after the path. */
function optionsBeforePaths(
  lowerer: Lowerer,
  args: readonly ts.Expression[],
  member: string,
  row: FsPathRow,
  name: string,
): ts.Expression | null {
  if (row.pathsFirst) return null;
  const data = /^(writeFile|appendFile)(Sync)?$/.test(member) ? 1 : -1;
  let encoding: ts.Expression | null = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (row.paths.includes(i) || i === data || preValidatedLiteral(arg)) continue;
    if (
      member === "readFileSync" &&
      i === 1 &&
      lowerer.mapTypeOf(lowerer.typeOf(arg))?.kind === "string"
    ) {
      encoding = withoutParenthesesTypeWrappers(arg);
      continue;
    }
    lowerer.noLowering(`${name} with a URL path and options that are not literals`, arg, HINT);
  }
  return encoding;
}

/** The arguments after the URL path that are evaluated ahead of the
 * conversion: every one through the last with effects or that `force`
 * names, in source order. An object or array literal among them is
 * SC2020: its members are lowered one by one, so it cannot be evaluated
 * ahead of the conversion as one value. */
function stagedAfter(
  lowerer: Lowerer,
  args: readonly ts.Expression[],
  first: number,
  name: string,
  force: (e: ts.Expression, i: number) => boolean,
): ts.Expression[] {
  // Every argument from the URL through the last one with effects (or that
  // the caller forces) is evaluated ahead of the conversion, in source
  // order: a later argument's effect (an assignment, say) must not change
  // what an earlier one read.
  let last = first;
  for (let i = first + 1; i < args.length; i++) {
    const e = withoutParenthesesTypeWrappers(args[i]!);
    if (!sideEffectFreeOptionValue(e) || force(e, i)) last = i;
  }
  const staged: ts.Expression[] = [];
  for (let i = first + 1; i <= last; i++) {
    // Keyed without type-only wrappers (`satisfies`, `as`, `!`), so a
    // lowering that reads through them finds the saved value.
    const e = withoutParenthesesTypeWrappers(args[i]!);
    // Literals are read by their members, so a whole-value slot cannot
    // hold them.
    if (ts.isObjectLiteralExpression(e) || ts.isArrayLiteralExpression(e)) {
      lowerer.noLowering(
        sideEffectFreeOptionValue(e)
          ? `${name} with a URL path and a literal before a later argument that has effects`
          : `${name} with a URL path and a later literal that has effects`,
        e,
        HINT,
      );
    }
    staged.push(e);
  }
  return staged;
}

/** Plans the URL paths of a synchronous fs call (see the file comment):
 * the check every fs call runs before lowering its arguments. */
export function checkFsUrlPaths(
  lowerer: Lowerer,
  call: ts.CallExpression,
  bi: { module: string; member: string },
): void {
  if (bi.module !== "fs") return;
  const row = FS_URL_PATHS[bi.member];
  if (!row) return;
  const args = call.arguments.nodes;
  const first = row.paths.find((i) => isUrlArgument(lowerer, args[i]));
  if (first === undefined || lowerer.fsPathPlans.has(withoutParentheses(args[first]!))) return;
  const name = bi.member;
  if (args.some(ts.isSpreadElement))
    lowerer.noLowering(`${name} with spread arguments and a URL path`, call);
  const checks: { path: ts.Expression; name: string }[] = [];
  for (const i of row.paths) {
    if (i >= first || args[i] === undefined) continue;
    const path = withoutParentheses(args[i]!);
    checks.push({ path, name: row.names?.[i] ?? "path" });
    lowerer.fsPathPlans.set(path, { kind: "save", local: null });
  }
  const encoding = optionsBeforePaths(lowerer, args, bi.member, row, name);
  const staged = stagedAfter(lowerer, args, first, name, (e) => e === encoding);
  for (const e of staged) lowerer.stagedArguments.set(e, null);
  lowerer.fsPathPlans.set(withoutParentheses(args[first]!), {
    kind: "convert",
    staged,
    checks,
    encoding,
  });
}

/** Plans a synchronous fs call whose earlier string path is checked ahead
 * of a later untyped path's validation. Node evaluates every argument
 * expression first, so a destination expression's effects must run before
 * the source's null-byte check. The source's plan stages the later
 * arguments with effects and checks the source after evaluating them; the
 * destination's validation then runs at its own argument, on the staged
 * value. */
export function checkFsPathOrder(
  lowerer: Lowerer,
  call: ts.CallExpression,
  bi: { module: string; member: string },
): void {
  if (bi.module !== "fs") return;
  const row = FS_URL_PATHS[bi.member];
  if (!row || row.paths.length < 2) return;
  if (!isJsSourceFile(ts.getSourceFileOfNode(call))) return;
  const args = call.arguments.nodes;
  if (args.some(ts.isSpreadElement)) return;
  if (row.paths.some((i) => isUrlArgument(lowerer, args[i]))) return;
  const isString = (i: number): boolean =>
    args[i] !== undefined && lowerer.mapTypeOf(lowerer.typeOf(args[i]!))?.kind === "string";
  const untypedAt = (i: number): boolean => {
    const node = args[i];
    if (node === undefined) return false;
    const type = lowerer.mapTypeOf(lowerer.typeOf(node));
    if (type === null) return (lowerer.typeOf(node).flags & ts.TypeFlags.Any) !== 0;
    return (
      type.kind !== "string" &&
      (type.kind === "dyn" ||
        type.kind === "nullT" ||
        type.kind === "undefinedT" ||
        lowerer.dynConvertible(type))
    );
  };
  // The first path whose validation runs while lowering its argument: an
  // untyped path's value validation, or a string path checked before a later
  // untyped path. Node evaluates every argument expression first, so the
  // arguments after it with effects are staged here before that validation.
  let target: { index: number; stringCheck?: string; untyped?: boolean } | undefined;
  for (const i of row.paths) {
    if (args[i] === undefined) continue;
    if (isString(i)) {
      if (!row.paths.some((j) => j > i && untypedAt(j))) continue;
      target = { index: i, stringCheck: row.names?.[i] ?? "path" };
    } else if (untypedAt(i)) {
      target = { index: i, untyped: true };
    } else {
      continue;
    }
    break;
  }
  if (target === undefined) return;
  const planned = withoutParentheses(args[target.index]!);
  if (lowerer.fsPathPlans.has(planned)) return;
  const staged = stagedAfter(lowerer, args, target.index, bi.member, () => false);
  if (staged.length === 0) return;
  for (const e of staged) lowerer.stagedArguments.set(e, null);
  lowerer.fsPathPlans.set(planned, {
    kind: "convert",
    staged,
    checks: [],
    encoding: null,
    ...(target.stringCheck !== undefined ? { stringCheck: target.stringCheck } : {}),
    ...(target.untyped === true
      ? {
          untypedCheck: {
            name: row.names?.[target.index] ?? "path",
            descriptor: row.untyped === "descriptor",
          },
        }
      : {}),
  });
}

/** existsSync and the fs.promises functions with URL or untyped paths: each
 * path becomes a value after the arguments are evaluated, and the call runs
 * on the converted paths only when every conversion produced a string;
 * otherwise existsSync answers false and an fs.promises function a promise
 * rejected with the first conversion's error. A URL converts with
 * url.fileURLToPathValue; an untyped fs.promises path validates with
 * dyn.validateFsPathValue, which answers the path or Node's
 * ERR_INVALID_ARG_TYPE as a value. `lowerCall` lowers the call itself, whose
 * paths then read the converted values. Null for every other call. */
export function lowerFallibleFsUrlCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  bi: { module: string; member: string },
  lowerCall: () => IrExpr,
): IrExpr | null {
  const row =
    bi.module === "fs/promises"
      ? FSP_PATHS[bi.member]
      : bi.module === "fs" && bi.member === "existsSync"
        ? ({ paths: [0], pathsFirst: true } satisfies FsPathRow)
        : undefined;
  if (!row) return null;
  const args = call.arguments.nodes;
  const staticKind = (index: number) =>
    args[index] === undefined ? undefined : lowerer.mapTypeOf(lowerer.typeOf(args[index]!))?.kind;
  const urls = row.paths.filter((i) => isUrlArgument(lowerer, args[i]));
  // Node validates an fs.promises path inside the async function, so an
  // invalid value rejects the promise. A JavaScript source's untyped path
  // (not statically a string or a URL) is validated at run time for that.
  const untypedType = (index: number): boolean => {
    const checkerType = lowerer.typeOf(args[index]!);
    const type = lowerer.mapTypeOf(checkerType);
    // An `any` value (a TypeScript `any`, or a JavaScript source's
    // implicit-any parameter, which the mapper leaves unmapped) reaches the
    // call as a dynamic value, so it takes the same validation as any other
    // untyped path. An unmappable non-`any` type (a type parameter, a
    // foreign class) stays on its checked conversion.
    if (type === null) return (checkerType.flags & ts.TypeFlags.Any) !== 0;
    return (
      type.kind === "dyn" ||
      type.kind === "nullT" ||
      type.kind === "undefinedT" ||
      lowerer.dynConvertible(type)
    );
  };
  const unitLiteral = (index: number): boolean => {
    const node = withoutParentheses(args[index]!);
    return (
      node.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(node) && node.text === "undefined")
    );
  };
  const untyped =
    bi.module === "fs/promises"
      ? row.paths.filter(
          (i) =>
            args[i] !== undefined &&
            !isUrlArgument(lowerer, args[i]) &&
            (unitLiteral(i) || (staticKind(i) !== "string" && untypedType(i))),
        )
      : [];
  const converting = [...urls, ...untyped].sort((a, b) => a - b);
  // Node validates the paths in argument order, and each validation checks
  // both the type and the null byte. When a later path is validated here, a
  // statically string path before it is validated here too, so its
  // null-byte error comes first; the call then runs on that same value.
  const validated = [...converting];
  if (converting.length > 0) {
    const firstConverting = converting[0]!;
    for (const i of row.paths) {
      if (
        i < firstConverting &&
        args[i] !== undefined &&
        staticKind(i) === "string" &&
        !validated.includes(i)
      )
        validated.push(i);
    }
    validated.sort((a, b) => a - b);
  }
  if (validated.length === 0 || lowerer.fallibleFsCalls.has(call)) return null;
  const first = validated[0]!;
  const name = bi.module === "fs/promises" ? `fs.promises.${bi.member}` : bi.member;
  if (args.some(ts.isSpreadElement))
    lowerer.noLowering(`${name} with spread arguments and a URL path`, call);
  // A non-string path before the first URL would be checked in the call
  // itself, after the conversion.
  const firstUrl = urls[0];
  if (
    firstUrl !== undefined &&
    row.paths.some(
      (i) =>
        i < firstUrl &&
        args[i] !== undefined &&
        !validated.includes(i) &&
        staticKind(i) !== "string",
    )
  )
    lowerer.noLowering(`${name} with a non-string path before a URL path`, call, HINT);
  if (urls.length > 0 && optionsBeforePaths(lowerer, args, bi.member, row, name) !== null)
    lowerer.noLowering(`${name} with a URL path and options that are not literals`, args[1]!, HINT);
  const loc = locOf(call);
  const stmts: IrStmt[] = [];
  const urlValues = new Map<number, string>();
  const untypedValues = new Map<number, string>();
  const save = (value: IrExpr, label: string, at: ts.Node): string => {
    const slot = lowerer.declareHiddenLocal(label, value.type);
    stmts.push({ kind: "varDecl", localId: slot.id, init: value, loc: locOf(at) });
    return slot.id;
  };
  const asDyn = (value: IrExpr): IrExpr | null =>
    value.type.kind === "dyn"
      ? value
      : value.kind === "unitLit" ||
          value.type.kind === "nullT" ||
          value.type.kind === "undefinedT" ||
          lowerer.dynConvertible(value.type)
        ? { kind: "dynFrom", value, type: DYN, loc: value.loc }
        : null;
  if (urls.includes(first)) {
    urlValues.set(
      first,
      save(lowerer.lowerExprExpecting(args[first]!, URL_T), "%fsUrl", args[first]!),
    );
  } else {
    const value = lowerer.lowerExpr(args[first]!);
    const dynValue = asDyn(value);
    if (dynValue === null)
      throw new InternalCompilerError("an fs.promises path value has no untyped form");
    untypedValues.set(first, save(dynValue, "%fsArg", args[first]!));
  }
  const staged = stagedAfter(lowerer, args, first, name, (_e, i) => validated.includes(i));
  for (const e of staged) {
    // A call lowered again (an array-literal element) evaluates the
    // argument anew; the slot an earlier lowering saved it in is gone.
    lowerer.stagedArguments.delete(e);
    const value = lowerer.lowerExpr(e);
    const index = args.findIndex((arg) => withoutParenthesesTypeWrappers(arg) === e);
    if (validated.includes(index) && !urls.includes(index)) {
      // A null or undefined literal has a bare unit type, which has no
      // local of its own: wrap it as a dynamic value before the shared
      // path validation.
      const dynValue = asDyn(value);
      if (dynValue === null)
        throw new InternalCompilerError("an fs.promises path value has no untyped form");
      const slot = save(dynValue, "%fsArg", e);
      lowerer.stagedArguments.set(e, { localId: slot, type: DYN });
      untypedValues.set(index, slot);
      continue;
    }
    const slot = save(value, "%fsArg", e);
    lowerer.stagedArguments.set(e, { localId: slot, type: value.type });
    if (urls.includes(index)) urlValues.set(index, slot);
  }
  const results: string[] = [];
  for (const i of validated) {
    if (urls.includes(i)) {
      const url = varRef(urlValues.get(i)!, URL_T, loc);
      const converted: IrExpr = {
        kind: "libCall",
        fn: "url.fileURLToPathValue",
        args: [url],
        type: DYN,
        loc,
      };
      const local = save(converted, "%fsPathValue", args[i]!);
      lowerer.fsPathPlans.set(withoutParentheses(args[i]!), { kind: "value", local });
      results.push(local);
    } else {
      const value = varRef(untypedValues.get(i)!, DYN, loc);
      const checked: IrExpr = {
        kind: "libCall",
        fn: "dyn.validateFsPathValue",
        args: [value, strLit(row.names?.[i] ?? "path", loc)],
        type: DYN,
        loc,
      };
      const local = save(checked, "%fsPathValue", args[i]!);
      lowerer.fsPathPlans.set(withoutParentheses(args[i]!), { kind: "value", local });
      results.push(local);
    }
  }
  lowerer.fallibleFsCalls.add(call);
  let inner: IrExpr;
  try {
    inner = lowerCall();
  } finally {
    lowerer.fallibleFsCalls.delete(call);
  }
  let result = inner;
  for (let k = results.length - 1; k >= 0; k--) {
    const value = varRef(results[k]!, DYN, loc);
    const failed: IrExpr =
      bi.module === "fs/promises"
        ? { kind: "intrinsic", name: "promise.reject", args: [value], type: inner.type, loc }
        : boolLit(false, loc);
    result = {
      kind: "ternary",
      cond: { kind: "dynTest", test: "string", value, type: BOOL, loc },
      then: result,
      else_: failed,
      type: inner.type,
      loc,
    };
  }
  return { kind: "seqExpr", stmts, result, type: inner.type, loc };
}

/** The path parameter `node` is the argument of, when its call is one of the
 * synchronous fs functions whose treatment of an untyped path is modeled
 * (FsPathRow.untyped) in a JavaScript source: Node's name for it, and
 * whether Node first asks for a file descriptor. Those functions check the
 * path where they run and throw. Null for a TypeScript source, whose
 * untyped arguments keep the checked cast, and for the functions that
 * report an invalid path another way: existsSync answers false,
 * fs.promises rejects, and the callback forms are not in the table. */
function jsSyncPathParam(
  lowerer: Lowerer,
  node: ts.Expression,
): { name: string; descriptor: boolean } | null {
  const call = node.parent;
  if (!ts.isCallExpression(call) || !isJsSourceFile(ts.getSourceFileOfNode(node))) return null;
  const callee = call.expression;
  const builtin = ts.isIdentifier(callee)
    ? lowerer.builtinImportOf(callee)
    : ts.isPropertyAccessExpression(callee)
      ? lowerer.builtinMemberOf(callee)
      : null;
  if (builtin?.module !== "fs") return null;
  const row = FS_URL_PATHS[builtin.member];
  const at = row?.paths.indexOf(call.arguments.nodes.indexOf(node)) ?? -1;
  if (row?.untyped === undefined || at < 0) return null;
  return { name: row.names?.[at] ?? "path", descriptor: row.untyped === "descriptor" };
}

/** The parameter name `node` must be null-checked under before a later path
 * argument is validated while lowering, or null. Node validates the paths in
 * argument order, and a later untyped path's validation runs as its argument
 * is lowered, so a statically string path before it must get its null-byte
 * check first. Null when no later path is validated that way. */
function earlierStringPathName(lowerer: Lowerer, node: ts.Expression): string | null {
  if (!isJsSourceFile(ts.getSourceFileOfNode(node))) return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(node))?.kind !== "string") return null;
  const call = node.parent;
  if (!ts.isCallExpression(call)) return null;
  const callee = call.expression;
  const builtin = ts.isIdentifier(callee)
    ? lowerer.builtinImportOf(callee)
    : ts.isPropertyAccessExpression(callee)
      ? lowerer.builtinMemberOf(callee)
      : null;
  if (builtin?.module !== "fs") return null;
  const row = FS_URL_PATHS[builtin.member];
  const index = call.arguments.nodes.indexOf(node);
  if (row === undefined || index < 0 || !row.paths.includes(index)) return null;
  for (const i of row.paths) {
    if (i <= index || call.arguments.nodes[i] === undefined) continue;
    const later = call.arguments.nodes[i]!;
    if (isUrlArgument(lowerer, later)) continue;
    const type = lowerer.mapTypeOf(lowerer.typeOf(later));
    if (
      type != null &&
      type.kind !== "string" &&
      (type.kind === "dyn" || lowerer.dynConvertible(type))
    )
      return row.names?.[index] ?? "path";
  }
  return null;
}

/** An untyped path of a synchronous fs function in a JavaScript source, as
 * its string: `dyn.validateFsPath` answers the path of a string, a URL or a
 * Uint8Array and throws Node's ERR_INVALID_ARG_TYPE under the parameter's
 * name for any other value. Where Node first asks for a file descriptor,
 * the value converts to a number as Node's test does, and a number keeps
 * a named refusal (the descriptor forms compile from a typed number).
 * `value` is the lowered argument; null when the call is not one of those
 * functions or the value has no untyped form. */
export function jsFsPathValue(lowerer: Lowerer, node: ts.Expression, value: IrExpr): IrExpr | null {
  const param = jsSyncPathParam(lowerer, node);
  if (param === null) return null;
  const loc = locOf(node);
  const untyped: IrExpr | null =
    value.type.kind === "dyn"
      ? value
      : value.kind === "unitLit" || lowerer.dynConvertible(value.type)
        ? { kind: "dynFrom", value, type: DYN, loc }
        : null;
  if (untyped === null) return null;
  return {
    kind: "libCall",
    fn: "dyn.validateFsPath",
    args: [untyped, strLit(param.name, loc), boolLit(param.descriptor, loc)],
    type: STRING,
    loc,
  };
}

/** A path argument whose static type is not string, in the calls
 * jsFsPathValue serves: lowered once, untyped. A statically typed string
 * path keeps the direct lowering. */
function jsUntypedFsPath(lowerer: Lowerer, node: ts.Expression): IrExpr | null {
  if (jsSyncPathParam(lowerer, node) === null) return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(node))?.kind === "string") return null;
  const value = lowerer.lowerExpr(node);
  if (value.type.kind === "string") return value;
  return jsFsPathValue(lowerer, node, value) ?? lowerer.coerceInto(node, value, STRING);
}

/** A path argument of an fs.promises call as the dynamic value the call
 * takes: the value lowerFallibleFsUrlCall saved (the validated or converted
 * path) when this call is lowered inside it, else the argument lowered once.
 * A saved path is never lowered again, so a branch that takes the untyped
 * value cannot evaluate the expression a second time. */
export function lowerFsPathValue(lowerer: Lowerer, node: ts.Expression): IrExpr {
  const loc = locOf(node);
  const plan = lowerer.fsPathPlans.get(withoutParentheses(node));
  if (plan?.kind === "value") return varRef(plan.local, DYN, loc);
  return lowerer.lowerExprExpecting(node, DYN);
}

/** An fs path argument as a string: a URL converts with fileURLToPath's
 * conversion (url.fileURLToPathUrl), which throws Node's errors for other
 * schemes, hosts and encoded separators, after the checks its plan names. */
export function lowerFsPath(lowerer: Lowerer, node: ts.Expression): IrExpr {
  const loc = locOf(node);
  const plan = lowerer.fsPathPlans.get(withoutParentheses(node));
  if (plan?.kind === "value")
    return { kind: "dynCheck", value: varRef(plan.local, DYN, loc), type: STRING, loc };
  if (!isUrlArgument(lowerer, node)) {
    if (plan?.kind === "convert" && plan.untypedCheck !== undefined) {
      // Evaluate the path raw, stage the later arguments with effects, then
      // validate (Node validates only after every argument is evaluated).
      const raw = lowerer.lowerExpr(node);
      const untyped: IrExpr | null =
        raw.type.kind === "dyn"
          ? raw
          : raw.kind === "unitLit" ||
              raw.type.kind === "nullT" ||
              raw.type.kind === "undefinedT" ||
              lowerer.dynConvertible(raw.type)
            ? { kind: "dynFrom", value: raw, type: DYN, loc: raw.loc }
            : null;
      if (untyped !== null) {
        const rawSlot = lowerer.declareHiddenLocal("%fsArg", DYN);
        const stmts: IrStmt[] = [{ kind: "varDecl", localId: rawSlot.id, init: untyped, loc }];
        for (const arg of plan.staged) {
          lowerer.stagedArguments.delete(arg);
          const staged = lowerer.lowerExpr(arg);
          const stagedSlot = lowerer.declareHiddenLocal("%fsArg", staged.type);
          stmts.push({ kind: "varDecl", localId: stagedSlot.id, init: staged, loc: locOf(arg) });
          lowerer.stagedArguments.set(arg, { localId: stagedSlot.id, type: staged.type });
        }
        const checked: IrExpr = {
          kind: "libCall",
          fn: "dyn.validateFsPath",
          args: [
            varRef(rawSlot.id, DYN, loc),
            strLit(plan.untypedCheck.name, loc),
            boolLit(plan.untypedCheck.descriptor, loc),
          ],
          type: STRING,
          loc,
        };
        const slot = lowerer.declareHiddenLocal("%fsPath", STRING);
        stmts.push({ kind: "varDecl", localId: slot.id, init: checked, loc });
        return { kind: "seqExpr", stmts, result: varRef(slot.id, STRING, loc), type: STRING, loc };
      }
    }
    const value = jsUntypedFsPath(lowerer, node) ?? lowerer.lowerExprExpecting(node, STRING);
    if (plan?.kind === "convert" && plan.stringCheck !== undefined) {
      const slot = lowerer.declareHiddenLocal("%fsPath", STRING);
      const stmts: IrStmt[] = [{ kind: "varDecl", localId: slot.id, init: value, loc }];
      for (const arg of plan.staged) {
        lowerer.stagedArguments.delete(arg);
        const staged = lowerer.lowerExpr(arg);
        const stagedSlot = lowerer.declareHiddenLocal("%fsArg", staged.type);
        stmts.push({ kind: "varDecl", localId: stagedSlot.id, init: staged, loc: locOf(arg) });
        lowerer.stagedArguments.set(arg, { localId: stagedSlot.id, type: staged.type });
      }
      stmts.push({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "fs.checkPath",
          args: [varRef(slot.id, STRING, loc), strLit(plan.stringCheck, loc)],
          type: VOID,
          loc,
        },
        loc,
      });
      return {
        kind: "seqExpr",
        stmts,
        result: varRef(slot.id, STRING, loc),
        type: STRING,
        loc,
      };
    }
    const check = plan === undefined ? earlierStringPathName(lowerer, node) : null;
    if (check !== null) {
      const slot = lowerer.declareHiddenLocal("%fsPath", STRING);
      return {
        kind: "seqExpr",
        stmts: [
          { kind: "varDecl", localId: slot.id, init: value, loc },
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "fs.checkPath",
              args: [varRef(slot.id, STRING, loc), strLit(check, loc)],
              type: VOID,
              loc,
            },
            loc,
          },
        ],
        result: varRef(slot.id, STRING, loc),
        type: STRING,
        loc,
      };
    }
    if (plan?.kind !== "save") return value;
    const slot = lowerer.declareHiddenLocal("%fsPath", STRING);
    plan.local = slot.id;
    return {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: slot.id, init: value, loc }],
      result: varRef(slot.id, STRING, loc),
      type: STRING,
      loc,
    };
  }
  const url = lowerer.lowerExprExpecting(node, URL_T);
  if (plan?.kind !== "convert")
    return { kind: "libCall", fn: "url.fileURLToPathUrl", args: [url], type: STRING, loc };
  // The URL and the later arguments with effects, in source order, then
  // the checks Node runs first, then the conversion.
  const saved = lowerer.declareHiddenLocal("%fsUrl", URL_T);
  const stmts: IrStmt[] = [{ kind: "varDecl", localId: saved.id, init: url, loc }];
  for (const arg of plan.staged) {
    lowerer.stagedArguments.delete(arg);
    const value = lowerer.lowerExpr(arg);
    const slot = lowerer.declareHiddenLocal("%fsArg", value.type);
    stmts.push({ kind: "varDecl", localId: slot.id, init: value, loc: locOf(arg) });
    lowerer.stagedArguments.set(arg, { localId: slot.id, type: value.type });
  }
  const check = (fn: "fs.checkPath" | "fs.checkReadEncoding", args: IrExpr[]): void => {
    stmts.push({ kind: "exprStmt", expr: { kind: "libCall", fn, args, type: VOID, loc }, loc });
  };
  for (const { path, name } of plan.checks) {
    const saved = lowerer.fsPathPlans.get(path);
    if (saved?.kind !== "save" || saved.local === null)
      throw new InternalCompilerError("an fs path checked before it was lowered");
    check("fs.checkPath", [
      varRef(saved.local, STRING, loc),
      { kind: "strLit", value: name, type: STRING, loc },
    ]);
  }
  if (plan.encoding !== null) {
    const slot = lowerer.stagedArguments.get(plan.encoding);
    if (!slot) throw new InternalCompilerError("an fs encoding checked before it was saved");
    check("fs.checkReadEncoding", [
      lowerer.coerceToExpected(varRef(slot.localId, slot.type, loc), STRING),
    ]);
  }
  return {
    kind: "seqExpr",
    stmts,
    result: {
      kind: "libCall",
      fn: "url.fileURLToPathUrl",
      args: [{ kind: "varRef", localId: saved.id, type: URL_T, loc }],
      type: STRING,
      loc,
    },
    type: STRING,
    loc,
  };
}

/** Whether `index` is a path parameter of the fs or fs.promises function
 * `member`. */
export function isFsPathParam(module: string, member: string, index: number): boolean {
  if (module === "fs/promises") return FSP_PATHS[member]?.paths.includes(index) === true;
  if (module !== "fs") return false;
  return (
    (member === "existsSync" && index === 0) || FS_URL_PATHS[member]?.paths.includes(index) === true
  );
}
