import { keyedHelperName } from "../stable-names.js";
import { dynUndefinedExpr, boolLit, numLit, varRef } from "../../../ir/build.js";
import * as ts from "../../ts7/adapter.js";
import { type Lowerer, ladderFenceExpr } from "../lowerer.js";
import { builtinClassRefOf } from "./class-values.js";
import { lowerFsPath } from "./fs-paths.js";
import { fsStreamOptionsMayHoldSignal } from "./fs-streams.js";
import { isJsSourceFile, locOf } from "../../program.js";
import { withoutParenthesesAssertionsNonNull } from "../../outer-expressions.js";
import {
  builtinModuleFnOf,
  FS_READDIR_DOCUMENTED_OPTIONS,
  FS_WATCH_DOCUMENTED_OPTIONS,
  FS_WATCH_FILE_DOCUMENTED_OPTIONS,
  FS_WATCH_PROMISES_DOCUMENTED_OPTIONS,
  FS_WATCH_PROMISES_OPTION_HINTS,
  fenceOrDropOptionKey,
} from "../surfaces.js";
import { defaultAfterUndefined, lowerStaticallyUndefinedArgument } from "../optional-arguments.js";
import {
  BIGINT_STATS_T,
  BOOL,
  BYTES_U8,
  DIR_T,
  DYN,
  F64,
  FILEHANDLE_T,
  MKDTEMPRESULT_T,
  FSWATCHER_T,
  STATWATCHER_T,
  type IrExpr,
  type IrLibFn,
  type IrStmt,
  type IrType,
  STATS_T,
  STRING,
  WATCHEVENTS_T,
  type SrcLoc,
  VOID,
  arrayOf,
  isUnitType,
  typeEquals,
} from "../../../ir/ir.js";
import { optionMember, lowerBuiltinOptionalDefault } from "./arguments.js";
import { isSafeToDiscard } from "../expressions/evaluation-safety.js";
import { tryLowerExpression } from "../expressions/try-lower-expression.js";

type FsSyncBufferWindowSource =
  | { kind: "options"; node: ts.Expression | undefined }
  | { kind: "offset"; node: ts.Expression };

/** The documented members of a FileHandle read or write options record that
 * have no lowering: `flush` (fsync after the write) and `signal` (an
 * abortable operation). `encoding` selects the codec, and `mode` and `flag`
 * are read and ignored over an already-open handle. Any other key drops like
 * Node drops it. */
const FILE_HANDLE_DATA_FENCED_OPTIONS: ReadonlySet<string> = new Set(["flush", "signal"]);

/** Normalize fs.readSync/fs.writeSync's shorthand and inline-options buffer
 * forms into the existing fixed-width descriptor IR. fd and buffer bind
 * first, option values bind in object-literal order, and only then do the
 * default window expressions read the bound buffer length. */
export function lowerFsSyncBufferWindow(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
  fn: "fs.readSync" | "fs.writeSync",
  source: FsSyncBufferWindowSource,
  supported: string,
): IrExpr {
  const fdValue = lowerer.lowerExprExpecting(expr.arguments.nodes[0]!, F64);
  const bufferValue = lowerer.lowerExprExpecting(expr.arguments.nodes[1]!, BYTES_U8);
  const fdLocal = lowerer.declareHiddenLocal("%fsSyncFd", F64);
  const bufferLocal = lowerer.declareHiddenLocal("%fsSyncBuffer", BYTES_U8);
  const stmts: IrStmt[] = [
    { kind: "varDecl", localId: fdLocal.id, init: fdValue, loc: fdValue.loc },
    { kind: "varDecl", localId: bufferLocal.id, init: bufferValue, loc: bufferValue.loc },
  ];
  const fd = (): IrExpr => varRef(fdLocal.id, fdLocal.type, loc);
  const buffer = (): IrExpr => varRef(bufferLocal.id, bufferLocal.type, loc);
  const number = (value: number): IrExpr => numLit(value, loc);
  const stageNumber = (name: string, node: ts.Expression): IrExpr => {
    const mapped = lowerer.mapTypeOf(lowerer.typeOf(node));
    if (mapped?.kind !== "f64") {
      lowerer.noLowering(
        `${fn} with a '${mapped ? lowerer.fmt(mapped) : lowerer.checker.typeToString(lowerer.typeOf(node))}' ${name}`,
        node,
        supported,
      );
    }
    const value = lowerer.lowerExprExpecting(node, F64);
    const local = lowerer.declareHiddenLocal(`%fsSync${name}`, F64);
    stmts.push({ kind: "varDecl", localId: local.id, init: value, loc: value.loc });
    return varRef(local.id, local.type, loc);
  };
  const isNull = (node: ts.Expression): boolean => {
    let value = node;
    while (ts.isParenthesizedExpression(value)) value = value.expression;
    return value.kind === ts.SyntaxKind.NullKeyword;
  };

  let offset: IrExpr | null = null;
  let length: IrExpr | null = null;
  let position: IrExpr | null = null;
  if (source.kind === "offset") {
    offset = stageNumber("offset", source.node);
  } else if (source.node !== undefined && !isNull(source.node)) {
    if (!ts.isObjectLiteralExpression(source.node)) {
      lowerer.noLowering(`${fn} with a non-literal options argument`, source.node, supported);
    }
    for (const property of (source.node as ts.ObjectLiteralExpression).properties.nodes) {
      const member = optionMember(property);
      if (member === null) {
        lowerer.noLowering(`${fn} with a non-plain options member`, property, supported);
      }
      if (member.name === "offset") {
        offset = stageNumber("offset", member.value);
      } else if (member.name === "length") {
        length = stageNumber("length", member.value);
      } else if (member.name === "position") {
        position = isNull(member.value) ? null : stageNumber("position", member.value);
      } else {
        const effect = lowerer.lowerExpr(member.value);
        stmts.push({ kind: "exprStmt", expr: effect, loc: effect.loc });
      }
    }
  }

  const normalizedOffset = offset ?? number(0);
  const normalizedLength =
    length ??
    ({
      kind: "bin",
      op: "-",
      left: {
        kind: "bytesIntrinsic",
        method: "length",
        receiver: buffer(),
        args: [],
        type: F64,
        loc,
      },
      right: normalizedOffset,
      type: F64,
      loc,
    } satisfies IrExpr);
  const result: IrExpr = {
    kind: "libCall",
    fn,
    args: [fd(), buffer(), normalizedOffset, normalizedLength, position ?? number(-1)],
    type: F64,
    loc,
  };
  return { kind: "seqExpr", stmts, result, type: F64, loc };
}

/** One builtin-module function call → its libCall. Completes the call to
 * the table's exact shape: variadicPack functions (path.join/resolve)
 * accept any arity — or ONE spread of a string[] — and pack the
 * arguments into a single array-literal argument; `defaults` complete
 * omitted trailing arguments. fs.readFileSync keeps its historical
 * per-site checks (the encoding must be the literal "utf8"). */
/** fs._toUnixTimestamp — the (underscore-stable) seconds coercion the
 * utimes family runs on its time arguments: finite numbers pass
 * (negatives answer now/1000, Node's shape), numeric STRINGS coerce
 * through ToNumber's loose-equality gate, everything else throws
 * Node's exact ERR_INVALID_ARG_TYPE. The argument crosses as a dyn
 * value so the runtime renders the Received tail. Null when this is
 * not that call (the table fence stays for other shapes). */
export function lowerFsTimestampValue(
  lowerer: Lowerer,
  node: ts.Expression | undefined,
  loc: SrcLoc,
): IrExpr {
  if (!node) return dynUndefinedExpr(loc);
  const box = (value: IrExpr): IrExpr => {
    if (value.type.kind === "date") {
      const milliseconds: IrExpr = {
        kind: "libCall",
        fn: "date.getTime",
        args: [value],
        type: F64,
        loc,
      };
      return {
        kind: "libCall",
        fn: "date.nativeNew",
        args: [
          {
            kind: "dynArrLit",
            elems: [{ kind: "dynFrom", value: milliseconds, type: DYN, loc }],
            type: DYN,
            loc,
          },
        ],
        type: DYN,
        loc,
      };
    }
    return lowerer.coerceInto(node, value, DYN);
  };
  return box(lowerer.lowerExpr(node));
}

export function lowerFsToUnixTimestampCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  bi: { module: string; member: string },
  loc: SrcLoc,
): IrExpr | null {
  if (bi.module !== "fs" || bi.member !== "_toUnixTimestamp") return null;
  if (expr.arguments.nodes.length !== 1 || ts.isSpreadElement(expr.arguments.nodes[0]!))
    return null;
  return {
    kind: "libCall",
    fn: "fs.toUnixTimestamp",
    args: [lowerFsTimestampValue(lowerer, expr.arguments.nodes[0], loc)],
    type: F64,
    loc,
  };
}

/** True when opendirSync's arguments fit lowerFsOpendirCall: a string
 * path and no options, or an object literal whose members are a numeric
 * bufferSize and a utf8 encoding. */
function opendirLowers(lowerer: Lowerer, args: readonly ts.Expression[]): boolean {
  if (args.length < 1 || args.length > 2) return false;
  if (lowerer.mapTypeOf(lowerer.typeOf(args[0]!))?.kind !== "string") return false;
  const options = args[1];
  if (!options || (ts.isIdentifier(options) && options.text === "undefined")) return true;
  if (!ts.isObjectLiteralExpression(options)) return false;
  return options.properties.nodes.every((property) => {
    const option = optionMember(property);
    if (!option) return false;
    if (option.name === "bufferSize")
      return lowerer.mapTypeOf(lowerer.typeOf(option.value))?.kind === "f64";
    if (option.name !== "encoding") return false;
    const encoding = lowerer.typeOf(option.value);
    return (
      encoding.isStringLiteralType() && (encoding.value === "utf8" || encoding.value === "utf-8")
    );
  });
}

/** The fs validation-ladder spoke (checked-dynamic lane, JS sources
 * only — TypeScript keeps its compile fences): implemented-namespace
 * calls whose misuse Node rejects with typed errors lower to fs.*Chk
 * libCalls that replicate the validation ladder over dyn values and
 * throw Node's exact ERR_INVALID_ARG_TYPE / ERR_INVALID_ARG_VALUE /
 * ERR_OUT_OF_RANGE — the honest tail (the real operation where one
 * exists, the compiler-rendered SC2020 fence otherwise) runs only
 * after every validation passes, exactly Node's order. Null when this
 * is not a claimed member/shape (the table or fence path stands). */
export function lowerFsLadderCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  bi: { module: string; member: string },
  loc: SrcLoc,
): IrExpr | null {
  if (
    bi.module === "fs" &&
    bi.member !== "rename" &&
    builtinModuleFnOf(lowerer, bi.module, bi.member)?.fn === "fs.callbackCall"
  ) {
    return lowerer.lowerBuiltinModuleCall(
      expr,
      bi,
      { fn: "fs.callbackCall", params: [], result: DYN },
      loc,
    );
  }
  if (bi.module !== "fs" && bi.module !== "fs/promises") return null;
  if (!isJsSourceFile(ts.getSourceFileOfNode(expr))) return null;
  const args = expr.arguments.nodes;
  if (args.some(ts.isSpreadElement)) return null;
  // Every ladder argument crosses as a dyn value; an argument that
  // cannot leaves the historical fence in place.
  const dynArg = (node: ts.Expression | undefined): IrExpr | null => {
    if (!node) return dynUndefinedExpr(loc);
    const raw = lowerer.lowerExpr(node);
    if (raw.type.kind === "dyn") return raw;
    if (raw.kind === "unitLit" || lowerer.dynConvertible(raw.type)) {
      return { kind: "dynFrom", value: raw, type: DYN, loc };
    }
    return null;
  };
  const dynArgs = (nodes: (ts.Expression | undefined)[]): IrExpr[] | null => {
    const out: IrExpr[] = [];
    for (const n of nodes) {
      const v = dynArg(n);
      if (v === null) return null;
      out.push(v);
    }
    return out;
  };
  const resultT = lowerer.mapTypeOf(lowerer.typeOf(expr)) ?? DYN;
  const chk = (fn: IrLibFn, chkArgs: IrExpr[], type: IrType): IrExpr => ({
    kind: "libCall",
    fn,
    args: chkArgs,
    type,
    loc,
  });
  if (bi.module === "fs/promises") {
    if (bi.member !== "lchmod" || args.length !== 2) return null;
    const a = dynArgs([args[0], args[1]]);
    return a && chk("fsp.lchmodChk", a, { kind: "promise", inner: VOID });
  }
  switch (bi.member) {
    case "exists": {
      // The REAL deprecated-API shape: the callback validates
      // synchronously (Node's one throwing arm), a path getValidatedPath
      // rejects answers false THROUGH it synchronously, a file: URL converts
      // to its path and probes, and a valid string or Buffer probes in a
      // later loop turn. The runtime (scr_fs_exists_async) decides between
      // those arms, so the path crosses as the value Node sees.
      const pathExpr = dynArg(args[0]);
      const cbExpr = dynArg(args[1]);
      if (pathExpr === null || cbExpr === null) return null;
      return chk("fs.existsChk", [pathExpr, cbExpr], DYN);
    }
    case "mkdtemp": {
      // mkdtemp(prefix[, options], callback) — the callback is the
      // LAST argument (makeCallback runs first, then the prefix).
      const a = dynArgs([args[0], args.length >= 2 ? args[args.length - 1] : undefined]);
      return (
        a && chk("fs.mkdtempChk", [...a, ladderFenceExpr(lowerer, "fs.mkdtemp", expr)], resultT)
      );
    }
    case "mkdtempSync": {
      // The table serves the plain string 1-arg form; the ladder takes
      // every other shape — prefix/encoding validation, then the REAL
      // mkdtemp when the options leave utf8 semantics.
      if (args.length === 1 && lowerer.mapTypeOf(lowerer.typeOf(args[0]!))?.kind === "string")
        return null;
      if (args.length > 2) return null;
      const a = dynArgs([args[0], args[1]]);
      return (
        a &&
        chk(
          "fs.mkdtempSyncChk",
          [...a, ladderFenceExpr(lowerer, "fs.mkdtempSync with these options", expr)],
          STRING,
        )
      );
    }
    case "readFile": {
      // readFile(path[, options], callback): callback, assertEncoding,
      // path — then the async read fences.
      const a = dynArgs([
        args[0],
        args.length >= 3 ? args[1] : undefined,
        args.length >= 2 ? args[args.length - 1] : undefined,
      ]);
      return (
        a && chk("fs.readFileChk", [...a, ladderFenceExpr(lowerer, "fs.readFile", expr)], resultT)
      );
    }
    case "opendirSync": {
      // A string path with no options or a literal { bufferSize, encoding:
      // "utf8" } takes the real lowering; anything else keeps Node's
      // validation ladder and its fence.
      if (opendirLowers(lowerer, args)) return null;
      const a = dynArgs([args[0], args[1]]);
      return (
        a && chk("fs.opendirChk", [...a, ladderFenceExpr(lowerer, "fs.opendirSync", expr)], resultT)
      );
    }
    case "watchFile": {
      // watchFile(filename[, options], listener): the path first, the
      // listener's function contract second; real watching fences.
      const a = dynArgs([args[0], args.length >= 2 ? args[args.length - 1] : undefined]);
      return (
        a && chk("fs.watchFileChk", [...a, ladderFenceExpr(lowerer, "fs.watchFile", expr)], resultT)
      );
    }
    case "lchmod": {
      // lchmod(path, mode, callback): callback, path, mode — macOS
      // shapes (non-APPLE answers Node's not-a-function TypeError).
      const a = dynArgs([args[0], args[1], args[2]]);
      return a && chk("fs.lchmodChk", [...a, ladderFenceExpr(lowerer, "fs.lchmod", expr)], resultT);
    }
    case "lchmodSync": {
      if (args.length > 2) return null;
      const a = dynArgs([args[0], args[1]]);
      return a && chk("fs.lchmodSyncChk", a, DYN);
    }
    case "read": {
      // read(fd, buffer, offset, length, position, callback) — the
      // positional form's full ladder; options-object forms keep the
      // fence (their misuse arms are not in the target set).
      if (args.length < 4) return null;
      const a = dynArgs([
        args[0],
        args[1],
        args[2],
        args[3],
        args.length >= 6 ? args[4] : undefined,
      ]);
      return a && chk("fs.readChk", [...a, ladderFenceExpr(lowerer, "fs.read", expr)], resultT);
    }
    case "createReadStream":
    case "createWriteStream": {
      // The runtime streams (scr_fs_stream.c) run Node's checks; a third
      // argument keeps the ladder's fence.
      const a = dynArgs([args[0], args[1]]);
      if (a && args.length <= 2) {
        const readable = bi.member === "createReadStream";
        const signal = fsStreamOptionsMayHoldSignal(lowerer, args[1]);
        return {
          kind: "libCall",
          fn: readable
            ? signal
              ? "fs.createReadStreamSignal"
              : "fs.createReadStream"
            : signal
              ? "fs.createWriteStreamSignal"
              : "fs.createWriteStream",
          args: a,
          type: { kind: "object", className: readable ? "%Readable" : "%Writable" },
          loc,
        };
      }
      return (
        a &&
        chk("fs.streamOptsChk", [...a, ladderFenceExpr(lowerer, `fs.${bi.member}`, expr)], resultT)
      );
    }
    default:
      return null;
  }
}

/** `x instanceof fs.ReadStream` / `fs.WriteStream`: the runtime marks its
 * own streams, so the test is the native state's side, whichever type the
 * operand has. */
export function lowerFsStreamInstanceOf(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  readable: boolean,
  loc: SrcLoc,
): IrExpr {
  const value = lowerer.lowerExpr(expr.left);
  const side = numLit(readable ? 1 : 0, loc);
  const type = value.type;
  const streamTyped =
    type.kind === "object" && (type.className === "%Readable" || type.className === "%Writable");
  if (streamTyped) {
    return { kind: "libCall", fn: "fs.streamIs", args: [value, side], type: BOOL, loc };
  }
  if (type.kind === "dyn" || type.kind === "union") {
    return {
      kind: "libCall",
      fn: "fs.streamIsDyn",
      args: [lowerer.coerceToExpected(value, DYN), side],
      type: BOOL,
      loc,
    };
  }
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: value, loc }],
    result: boolLit(false, loc),
    type: BOOL,
    loc,
  };
}

/** A valid string/byte overload must select its runtime entry from the live
 * union tag. Coercing the whole argument to the string overload loses bytes. */
export function lowerStringOrBytesWrite(
  lowerer: Lowerer,
  call: ts.CallExpression,
  dataType: Extract<IrType, { kind: "union" }>,
  arms: readonly IrType[],
  append: boolean,
  staged?: { path: IrExpr; data: IrExpr },
): IrExpr {
  const loc = locOf(call);
  const key = `fs.${append ? "append" : "write"}:${dataType.unionId}`;
  let helper = lowerer.valueHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%fs.writeData", key);
    lowerer.valueHelpers.set(key, helper);
    const body: IrStmt[] = [];
    for (let tag = 0; tag < arms.length; tag++) {
      const arm = arms[tag]!;
      const fn: IrLibFn =
        arm.kind === "bytes"
          ? append
            ? "fs.appendFileSyncBytes"
            : "fs.writeFileSyncBytes"
          : append
            ? "fs.appendFileSync"
            : "fs.writeFileSync";
      body.push({
        kind: "if",
        loc,
        cond: {
          kind: "unionIsTag",
          unionId: dataType.unionId,
          tag,
          negated: false,
          value: varRef("data.0", dataType, loc),
          type: BOOL,
          loc,
        },
        then: [
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn,
              args: [
                varRef("path.0", STRING, loc),
                {
                  kind: "unionNarrow",
                  unionId: dataType.unionId,
                  tag,
                  value: varRef("data.0", dataType, loc),
                  type: arm,
                  loc,
                },
              ],
              type: VOID,
              loc,
            },
            loc,
          },
          { kind: "return", value: null, loc },
        ],
        else_: null,
      });
    }
    body.push({ kind: "return", value: null, loc });
    lowerer.liftedFns.push({
      name: helper,
      returnType: VOID,
      loc,
      params: [
        { localId: "path.0", name: "path", type: STRING },
        { localId: "data.0", name: "data", type: dataType },
      ],
      locals: [
        { id: "path.0", name: "path", type: STRING, mutable: false },
        { id: "data.0", name: "data", type: dataType, mutable: false },
      ],
      body,
    });
  }
  return {
    kind: "call",
    callee: helper,
    // A caller that already staged the operands (to evaluate an option
    // expression between them and the write) passes them in.
    args: staged
      ? [staged.path, staged.data]
      : [
          lowerFsPath(lowerer, call.arguments.nodes[0]!),
          lowerer.lowerExprExpecting(call.arguments.nodes[1]!, dataType),
        ],
    type: VOID,
    loc,
  };
}

/** Calls on an fs/promises FileHandle. The promise-returning methods run
 * through the same synchronous descriptor primitives as fs.readSync /
 * writeSync, then settle so failures reject at await. read/write retain
 * the caller's buffer in the Node-shaped result record. */
export function lowerFileHandleMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  // `handle?.close()`: the optional-chain lowering guards the receiver and
  // re-dispatches the member call with the member marked handled and its
  // receiver proven never nullish (chainRecvByNode), so the step is the
  // plain call.
  if (call.questionDotToken || (access.questionDotToken && !lowerer.chainHandled.has(access)))
    return null;
  const recvTs =
    access.questionDotToken !== undefined && lowerer.chainHandled.has(access)
      ? lowerer.checker.getNonNullableType(lowerer.typeOf(access.expression))
      : lowerer.typeOf(access.expression);
  if (lowerer.mapTypeOf(recvTs)?.kind !== "fileHandle") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const name = access.name.text;
  const loc = locOf(call);
  const receiver = (): IrExpr => lowerer.lowerExprExpecting(access.expression, FILEHANDLE_T);
  const promise = (inner: IrType): IrType => ({ kind: "promise", inner });
  if (name === "createReadStream" || name === "createWriteStream" || name === "readLines") {
    return lowerFileHandleStreamCall(lowerer, call, name, receiver(), loc);
  }
  if (name === "readableWebStream") {
    // The handle's content as a checked-dynamic web stream (the stdlib
    // ReadableStream is opaque to the compiler): Node's type: "bytes" stream
    // over the handle's own reads. The options record crosses as one dyn
    // value for the runtime's Node-order checks.
    const args = call.arguments.nodes;
    if (args.length > 1 || args.some(ts.isSpreadElement)) {
      lowerer.noLowering(`FileHandle.readableWebStream with ${args.length} arguments`, call);
    }
    let options: IrExpr = dynUndefinedExpr(loc);
    if (args[0] !== undefined) {
      const raw = lowerer.lowerExpr(args[0]);
      if (raw.type.kind === "dyn") options = raw;
      else if (raw.kind === "unitLit" || lowerer.dynConvertible(raw.type)) {
        options = { kind: "dynFrom", value: raw, type: DYN, loc };
      } else {
        lowerer.noLowering(
          `FileHandle.readableWebStream with a '${lowerer.fmt(raw.type)}' options value`,
          args[0],
          "the options are a plain object",
        );
      }
    }
    return {
      kind: "libCall",
      fn: "fileHandle.readableWebStream",
      args: [receiver(), options],
      type: DYN,
      loc,
    };
  }
  const num = (
    node: ts.Expression | undefined,
    dflt: number,
    lowered?: IrExpr,
  ): { value: IrExpr; defaulted: IrExpr } => {
    const defaultValue: IrExpr = { kind: "numLit", value: dflt, type: F64, loc };
    if (!node && !lowered) return { value: defaultValue, defaulted: boolLit(true, loc) };
    if (lowered && isUnitType(lowered.type)) {
      return { value: defaultAfterUndefined(lowered, defaultValue), defaulted: boolLit(true, loc) };
    }
    const undefinedArg = !lowered && node ? lowerStaticallyUndefinedArgument(lowerer, node) : null;
    if (undefinedArg) {
      return {
        value: defaultAfterUndefined(undefinedArg, defaultValue),
        defaulted: boolLit(true, loc),
      };
    }
    if (!lowered && node && (lowerer.typeOf(node).flags & ts.TypeFlags.Null) !== 0) {
      return {
        value: defaultAfterUndefined(lowerer.lowerExpr(node), defaultValue),
        defaulted: boolLit(true, loc),
      };
    }
    const value = lowered ?? lowerer.lowerExpr(node!);
    if (value.type.kind === "union") {
      const def = lowerer.unions.get(value.type.unionId);
      const units = def?.arms.filter(isUnitType) ?? [];
      if (units.length > 0 && def?.arms.every((arm) => typeEquals(arm, F64) || isUnitType(arm))) {
        // The normalized number and the separate "length was omitted"
        // bit must observe one evaluation of a runtime optional union.
        // Bind it in the numeric argument; the later bool argument reads
        // the same hidden local (libCall arguments evaluate left-to-right).
        const saved = lowerer.declareHiddenLocal("%fhOptNum", value.type);
        const savedRef = (): IrExpr => ({
          kind: "varRef",
          localId: saved.id,
          type: value.type,
          loc: value.loc,
        });
        let defaulted: IrExpr = {
          kind: "unionIsTag",
          unionId: value.type.unionId,
          tag: lowerer.armTag(value.type.unionId, units[0]!),
          negated: false,
          value: savedRef(),
          type: BOOL,
          loc: value.loc,
        };
        for (const unit of units.slice(1)) {
          defaulted = {
            kind: "logical",
            op: "||",
            left: defaulted,
            right: {
              kind: "unionIsTag",
              unionId: value.type.unionId,
              tag: lowerer.armTag(value.type.unionId, unit),
              negated: false,
              value: savedRef(),
              type: BOOL,
              loc: value.loc,
            },
            type: BOOL,
            loc: value.loc,
          };
        }
        return {
          value: {
            kind: "seqExpr",
            stmts: [{ kind: "varDecl", localId: saved.id, init: value, loc: value.loc }],
            result: {
              kind: "nullish",
              left: savedRef(),
              right: defaultValue,
              type: F64,
              loc: value.loc,
            },
            type: F64,
            loc: value.loc,
          },
          defaulted,
        };
      }
    }
    return { value: lowerer.coerceInto(node ?? call, value, F64), defaulted: boolLit(false, loc) };
  };
  /* The encoding a FileHandle read or write names: the bare encoding string,
   * the options record's `encoding` member, or the utf8 default. Node
   * validates the name and decodes with it, and every BufferEncoding is
   * lowered, so any string-valued expression passes. The record's other
   * documented members take Node's own stance over an open handle — mode and
   * flag are ignored there — while flush and signal have no lowering; an
   * undocumented key drops like Node drops it. */
  /* Whether an encoding-valued expression can reach the decoder: every
   * non-nullish constituent is a string (a literal name and the
   * BufferEncoding union both count). */
  const encodingLike = (node: ts.Expression): boolean => {
    const nodeType = lowerer.typeOf(node);
    const parts: readonly ts.Type[] = nodeType.isUnionType()
      ? ts.constituentTypes(nodeType)
      : [nodeType];
    return parts.every(
      (t) =>
        (t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Null)) !== 0 ||
        (t.flags & ts.TypeFlags.StringLike) !== 0,
    );
  };
  const dataEncoding = (node: ts.Expression | undefined): IrExpr => {
    const dflt = { kind: "strLit", value: "utf8", type: STRING, loc } satisfies IrExpr;
    if (!node) return dflt;
    if (!ts.isObjectLiteralExpression(node)) {
      if (!encodingLike(node)) {
        lowerer.noLowering(
          `FileHandle.${name} with this encoding`,
          node,
          "the encoding is a BufferEncoding name",
        );
      }
      return lowerBuiltinOptionalDefault(lowerer, node, STRING, dflt, true);
    }
    let encoding: IrExpr = dflt;
    for (const prop of node.properties.nodes) {
      const member = optionMember(prop);
      if (member === null) {
        lowerer.noLowering(`FileHandle.${name} with a non-plain options member`, prop);
      }
      if (member.name === "encoding") {
        const value = member.value;
        if (!encodingLike(value)) {
          lowerer.noLowering(
            `FileHandle.${name} with this encoding`,
            value,
            "the encoding is a BufferEncoding name",
          );
        }
        // Node reads the member's truthiness: null and undefined name the
        // default codec. The helper evaluates the expression exactly once
        // (its side effects included) and substitutes utf8 for the nullish
        // arms, so a runtime-nullish encoding behaves like Node's.
        encoding = lowerBuiltinOptionalDefault(lowerer, value, STRING, dflt, true);
        continue;
      }
      fenceOrDropOptionKey(
        lowerer,
        prop,
        member.name,
        `FileHandle.${name}`,
        FILE_HANDLE_DATA_FENCED_OPTIONS,
        "the record carries encoding; mode and flag are ignored over an open handle, and flush and signal have no lowering",
      );
    }
    return encoding;
  };

  /* FileHandle.write's string form: the fixed-width write writes the
   * string's utf8 bytes, so any other encoding leaves this lowering and
   * takes the checked-dynamic write, which encodes with the name Node
   * validates. */
  const utf8 = (node: ts.Expression | undefined): IrExpr => {
    const dflt = { kind: "strLit", value: "utf8", type: STRING, loc } satisfies IrExpr;
    if (!node) return dflt;
    const nodeType = lowerer.typeOf(node);
    const parts: readonly ts.Type[] = nodeType.isUnionType()
      ? ts.constituentTypes(nodeType)
      : [nodeType];
    const supported = parts.every(
      (t) =>
        (t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Null)) !== 0 ||
        (t.isStringLiteralType() && (t.value === "utf8" || t.value === "utf-8")),
    );
    if (!supported) {
      lowerer.noLowering(
        `FileHandle.${name} with a non-utf8 encoding`,
        node,
        "the fixed-width string write is utf8; another encoding takes the checked-dynamic write",
      );
    }
    return lowerBuiltinOptionalDefault(lowerer, node, STRING, dflt, true);
  };

  if (name === "sync" || name === "datasync") {
    if (call.arguments.nodes.length !== 0)
      lowerer.noLowering(`FileHandle.${name} with arguments`, call);
    return {
      kind: "libCall",
      fn: name === "sync" ? "fileHandle.sync" : "fileHandle.datasync",
      args: [receiver()],
      type: promise(VOID),
      loc,
    };
  }
  if (name === "truncate" || name === "chmod") {
    if (call.arguments.nodes.length > 1 || (name === "chmod" && call.arguments.nodes.length !== 1))
      lowerer.noLowering(`FileHandle.${name} with ${call.arguments.nodes.length} arguments`, call);
    return {
      kind: "libCall",
      fn: name === "truncate" ? "fileHandle.truncate" : "fileHandle.chmod",
      args: [receiver(), num(call.arguments.nodes[0], 0).value],
      type: promise(VOID),
      loc,
    };
  }
  if (name === "chown") {
    if (call.arguments.nodes.length !== 2)
      lowerer.noLowering(`FileHandle.chown with ${call.arguments.nodes.length} arguments`, call);
    return {
      kind: "libCall",
      fn: "fileHandle.chown",
      args: [
        receiver(),
        lowerer.lowerExprExpecting(call.arguments.nodes[0]!, F64),
        lowerer.lowerExprExpecting(call.arguments.nodes[1]!, F64),
      ],
      type: promise(VOID),
      loc,
    };
  }
  if (name === "utimes") {
    if (call.arguments.nodes.length !== 2 || call.arguments.nodes.some(ts.isSpreadElement))
      lowerer.noLowering("FileHandle.utimes with this argument shape", call);
    return {
      kind: "libCall",
      fn: "fileHandle.utimes",
      args: [
        receiver(),
        lowerFsTimestampValue(lowerer, call.arguments.nodes[0], loc),
        lowerFsTimestampValue(lowerer, call.arguments.nodes[1], loc),
      ],
      type: promise(VOID),
      loc,
    };
  }
  if (name === "readv" || name === "writev") {
    if (call.arguments.nodes.length < 1 || call.arguments.nodes.length > 2)
      lowerer.noLowering(`FileHandle.${name} with ${call.arguments.nodes.length} arguments`, call);
    const type = lowerer.mapTypeOf(lowerer.typeOf(call));
    if (type?.kind !== "promise" || type.inner.kind !== "record")
      lowerer.badType(call, lowerer.typeOf(call));
    return {
      kind: "libCall",
      fn: name === "readv" ? "fileHandle.readv" : "fileHandle.writev",
      args: [
        receiver(),
        lowerer.lowerExprExpecting(call.arguments.nodes[0]!, arrayOf(BYTES_U8)),
        num(call.arguments.nodes[1], -1).value,
      ],
      type,
      loc,
    };
  }
  if (name === "close" || name === "stat") {
    if (name === "stat" && call.arguments.nodes.length === 1) {
      return lowerFileHandleStatOptions(lowerer, call, loc, receiver);
    }
    if (call.arguments.nodes.length !== 0)
      lowerer.noLowering(`FileHandle.${name} with arguments`, call);
    return {
      kind: "libCall",
      fn: name === "close" ? "fileHandle.close" : "fileHandle.stat",
      args: [receiver()],
      type: promise(name === "close" ? VOID : { kind: "stats" }),
      loc,
    };
  }

  if (name === "readFile") {
    if (call.arguments.nodes.length > 1) {
      lowerer.noLowering(`FileHandle.readFile with ${call.arguments.nodes.length} arguments`, call);
    }
    const type = lowerer.mapTypeOf(lowerer.typeOf(call));
    if (type?.kind !== "promise") lowerer.badType(call, lowerer.typeOf(call));
    const encoding = dataEncoding(call.arguments.nodes[0]);
    if (typeEquals(type.inner, BYTES_U8)) {
      return {
        kind: "libCall",
        fn: "fileHandle.readFileBytes",
        args: [receiver(), encoding],
        type,
        loc,
      };
    }
    if (!typeEquals(type.inner, STRING)) lowerer.badType(call, lowerer.typeOf(call));
    return {
      kind: "libCall",
      fn: "fileHandle.readFile",
      args: [receiver(), encoding],
      type,
      loc,
    };
  }

  if (name === "writeFile" || name === "appendFile") {
    if (call.arguments.nodes.length < 1 || call.arguments.nodes.length > 2) {
      lowerer.noLowering(`FileHandle.${name} with ${call.arguments.nodes.length} arguments`, call);
    }
    const dataNode = call.arguments.nodes[0]!;
    const dataT = lowerer.mapTypeOf(lowerer.typeOf(dataNode));
    // Evaluate a supplied utf8 encoding even for Buffer data, matching
    // Node's argument order; it does not affect the bytes.
    const encoding = dataEncoding(call.arguments.nodes[1]);
    if (dataT?.kind === "string") {
      return {
        kind: "libCall",
        fn: "fileHandle.writeFile",
        args: [receiver(), lowerer.lowerExprExpecting(dataNode, STRING), encoding],
        type: promise(VOID),
        loc,
      };
    }
    if (dataT?.kind === "bytes" && dataT.elem === "u8") {
      return {
        kind: "libCall",
        fn: "fileHandle.writeFileBytes",
        args: [receiver(), lowerer.lowerExprExpecting(dataNode, BYTES_U8), encoding],
        type: promise(VOID),
        loc,
      };
    }
    // Data the static type does not pin down — a typed array of another
    // element, the ArrayBufferView alias, a checked-dynamic value — takes
    // the checked-data unit, which validates and writes a string or a view.
    return {
      kind: "libCall",
      fn: "fileHandle.writeFileData",
      args: [receiver(), lowerer.lowerExprExpecting(dataNode, DYN), encoding],
      type: promise(VOID),
      loc,
    };
  }

  if (name === "read" || name === "write") {
    const firstNode = call.arguments.nodes[0];
    const firstT = firstNode ? lowerer.mapTypeOf(lowerer.typeOf(firstNode)) : undefined;
    const secondT = call.arguments.nodes[1]
      ? lowerer.mapTypeOf(lowerer.typeOf(call.arguments.nodes[1]!))
      : undefined;
    const readOptions =
      name === "read" &&
      (!firstNode || firstT?.kind === "record" || (firstT && isUnitType(firstT)));
    const bufferOptions =
      firstT?.kind === "bytes" && firstT.elem === "u8" && secondT?.kind === "record";
    if (readOptions || bufferOptions) {
      if (call.arguments.nodes.length > (bufferOptions ? 2 : 1))
        lowerer.noLowering(`FileHandle.${name} options with extra arguments`, call);
      const type = lowerer.mapTypeOf(lowerer.typeOf(call));
      if (type?.kind !== "promise" || type.inner.kind !== "record")
        lowerer.badType(call, lowerer.typeOf(call));
      const stmts: IrStmt[] = [];
      const stage = (value: IrExpr, label: string): IrExpr => {
        const local = lowerer.declareHiddenLocal(label, value.type);
        stmts.push({ kind: "varDecl", localId: local.id, init: value, loc: value.loc });
        return varRef(local.id, local.type, loc);
      };
      const handle = stage(receiver(), "%fhWindowReceiver");
      let buffer = bufferOptions
        ? stage(lowerer.lowerExprExpecting(firstNode!, BYTES_U8), "%fhWindowBuffer")
        : undefined;
      const optionsNode = bufferOptions ? call.arguments.nodes[1] : firstNode;
      const options = optionsNode
        ? stage(lowerer.lowerExpr(optionsNode), "%fhWindowOptions")
        : undefined;
      const field = (key: string): IrExpr | undefined => {
        if (options?.type.kind !== "record") return undefined;
        const fields = lowerer.shapes.get(options.type.shapeId)?.fields;
        const getter = fields?.find((f) => f.name === `%get:${key}`);
        if (getter?.type.kind === "func") {
          const callee: IrExpr = {
            kind: "recordGet",
            obj: options,
            shapeId: options.type.shapeId,
            field: getter.name,
            type: getter.type,
            loc,
          };
          return { kind: "callValue", callee, args: [], type: getter.type.ret, loc };
        }
        const member = fields?.find((f) => f.name === key);
        return member
          ? {
              kind: "recordGet",
              obj: options,
              shapeId: options.type.shapeId,
              field: key,
              type: member.type,
              loc,
            }
          : undefined;
      };
      if (!buffer) {
        const supplied = field("buffer");
        const fresh: IrExpr = { kind: "bytesNew", source: numLit(16384, loc), type: BYTES_U8, loc };
        if (!supplied || isUnitType(supplied.type))
          buffer = supplied ? defaultAfterUndefined(supplied, fresh) : fresh;
        else if (supplied.type.kind === "union") {
          const arms = lowerer.unions.get(supplied.type.unionId)?.arms;
          if (!arms?.every((arm) => typeEquals(arm, BYTES_U8) || isUnitType(arm)))
            lowerer.noLowering("FileHandle.read with this buffer type", call);
          buffer = { kind: "nullish", left: supplied, right: fresh, type: BYTES_U8, loc };
        } else buffer = lowerer.coerceInto(call, supplied, BYTES_U8);
        buffer = stage(buffer, "%fhWindowBuffer");
      }
      const offset = num(undefined, 0, field("offset"));
      const length = num(undefined, -1, field("length"));
      const position = num(undefined, -1, field("position"));
      const result: IrExpr = {
        kind: "libCall",
        fn: name === "read" ? "fileHandle.read" : "fileHandle.writeBytes",
        args: [handle, buffer, offset.value, length.value, position.value, length.defaulted],
        type,
        loc,
      };
      return { kind: "seqExpr", stmts, result, type, loc };
    }
  }

  if (name === "read") {
    if (call.arguments.nodes.length < 1 || call.arguments.nodes.length > 4) {
      lowerer.noLowering(
        `FileHandle.read with ${call.arguments.nodes.length} arguments`,
        call,
        "use read(buffer[, offset[, length[, position]]])",
      );
    }
    const buffer = lowerer.lowerExprExpecting(call.arguments.nodes[0]!, BYTES_U8);
    const type = lowerer.mapTypeOf(lowerer.typeOf(call));
    if (type?.kind !== "promise" || type.inner.kind !== "record") {
      lowerer.badType(call, lowerer.typeOf(call));
    }
    const offset = num(call.arguments.nodes[1], 0);
    const length = num(call.arguments.nodes[2], -1);
    const position = num(call.arguments.nodes[3], -1);
    return {
      kind: "libCall",
      fn: "fileHandle.read",
      args: [receiver(), buffer, offset.value, length.value, position.value, length.defaulted],
      type,
      loc,
    };
  }

  if (name === "write") {
    if (call.arguments.nodes.length < 1 || call.arguments.nodes.length > 4) {
      lowerer.noLowering(`FileHandle.write with ${call.arguments.nodes.length} arguments`, call);
    }
    const dataNode = call.arguments.nodes[0]!;
    const dataT = lowerer.mapTypeOf(lowerer.typeOf(dataNode));
    const type = lowerer.mapTypeOf(lowerer.typeOf(call));
    if (type?.kind !== "promise" || type.inner.kind !== "record") {
      lowerer.badType(call, lowerer.typeOf(call));
    }
    if (dataT?.kind === "bytes" && dataT.elem === "u8") {
      const offset = num(call.arguments.nodes[1], 0);
      const length = num(call.arguments.nodes[2], -1);
      const position = num(call.arguments.nodes[3], -1);
      return {
        kind: "libCall",
        fn: "fileHandle.writeBytes",
        args: [
          receiver(),
          lowerer.lowerExprExpecting(dataNode, BYTES_U8),
          offset.value,
          length.value,
          position.value,
          length.defaulted,
        ],
        type,
        loc,
      };
    }
    if (dataT?.kind === "string") {
      if (call.arguments.nodes.length > 3) {
        lowerer.noLowering(
          `FileHandle.write(string) with ${call.arguments.nodes.length} arguments`,
          call,
          'use write(string[, position[, "utf8"]])',
        );
      }
      const position = num(call.arguments.nodes[1], -1);
      return {
        kind: "libCall",
        fn: "fileHandle.writeStr",
        args: [
          receiver(),
          lowerer.lowerExprExpecting(dataNode, STRING),
          position.value,
          utf8(call.arguments.nodes[2]),
        ],
        type,
        loc,
      };
    }
    lowerer.noLowering(
      `FileHandle.write of '${dataT ? lowerer.fmt(dataT) : lowerer.checker.typeToString(lowerer.typeOf(dataNode))}' data`,
      dataNode,
      "string and Uint8Array data are supported",
    );
  }

  lowerer.noLowering(
    `FileHandle.${name}`,
    call,
    "fd, close(), read(), write(), readv(), writev(), readFile(), writeFile(), appendFile(), stat(), sync(), datasync(), truncate(), and chmod() are the supported FileHandle members",
    lowerer.checker.getSymbolAtLocation(access.name),
  );
}

/** FileHandle.createReadStream / createWriteStream(options?) and
 * readLines(options?): the options cross as one dyn value (the runtime
 * spreads an options object, as Node's `{ ...options, fd: this }` does).
 * readLines is `new readline.Interface({ input: createReadStream(options),
 * crlfDelay: Infinity })`. */
function lowerFileHandleStreamCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  name: "createReadStream" | "createWriteStream" | "readLines",
  receiver: IrExpr,
  loc: SrcLoc,
): IrExpr {
  const args = call.arguments.nodes;
  if (args.some(ts.isSpreadElement) || args.length > 1) {
    lowerer.noLowering(`FileHandle.${name} with ${args.length} arguments`, call);
  }
  let options: IrExpr = dynUndefinedExpr(loc);
  if (args[0] !== undefined) {
    const raw = lowerer.lowerExpr(args[0]);
    if (raw.type.kind === "dyn") options = raw;
    else if (raw.kind === "unitLit" || lowerer.dynConvertible(raw.type)) {
      options = { kind: "dynFrom", value: raw, type: DYN, loc };
    } else {
      lowerer.noLowering(
        `FileHandle.${name} with a '${lowerer.fmt(raw.type)}' options value`,
        args[0],
        "the options are a plain object",
      );
    }
  }
  const writable = name === "createWriteStream";
  const signal = fsStreamOptionsMayHoldSignal(lowerer, args[0]);
  const stream: IrExpr = {
    kind: "libCall",
    fn: writable
      ? signal
        ? "fileHandle.createWriteStreamSignal"
        : "fileHandle.createWriteStream"
      : signal
        ? "fileHandle.createReadStreamSignal"
        : "fileHandle.createReadStream",
    args: [receiver, options],
    type: { kind: "object", className: writable ? "%Writable" : "%Readable" },
    loc,
  };
  if (name !== "readLines") return stream;
  // rl.create's mode 1: an input stream, no output, then crlfDelay.
  return {
    kind: "libCall",
    fn: "rl.create",
    args: [
      { kind: "numLit", value: 1, type: F64, loc },
      stream,
      { kind: "numLit", value: Infinity, type: F64, loc },
    ],
    type: F64,
    loc,
  };
}

/** fs.Dir's members: path, the sync, promise, and callback read/close
 * forms, and disposal (for-await lowers in lower-async-iteration.ts). */
export const DIR_METHODS = new Set(["readSync", "read", "closeSync", "close"]);
export const DIR_MEMBERS =
  "path, readSync(), read([callback]), closeSync(), close([callback]), disposal, and for-await iteration are the supported Dir members";

/** Method calls on Dir-typed receivers. readSync answers the call site's
 * `Dirent | null` (the emitter builds the row); read is its promise twin;
 * either takes an error-first callback instead. Null for non-Dir
 * receivers. */
export function lowerDirMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "dir") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const name = access.name.text;
  const loc = locOf(call);
  if ((name === "read" || name === "close") && call.arguments.nodes.length === 1) {
    const callback = call.arguments.nodes[0]!;
    if (ts.isSpreadElement(callback)) lowerer.noLowering(`${name} with spread arguments`, call);
    const receiver = lowerer.lowerExprExpecting(access.expression, DIR_T);
    return {
      kind: "libCall",
      fn: name === "read" ? "dir.readCb" : "dir.closeCb",
      args: [receiver, lowerer.lowerExprExpecting(callback, DYN)],
      type: VOID,
      loc,
    };
  }
  if (DIR_METHODS.has(name) && call.arguments.nodes.length === 0) {
    const receiver = lowerer.lowerExprExpecting(access.expression, DIR_T);
    if (name === "closeSync")
      return { kind: "libCall", fn: "dir.closeSync", args: [receiver], type: VOID, loc };
    if (name === "close") {
      return {
        kind: "libCall",
        fn: "dir.close",
        args: [receiver],
        type: { kind: "promise", inner: VOID },
        loc,
      };
    }
    const type = lowerer.mapTypeOf(lowerer.typeOf(call));
    const entry = type?.kind === "promise" ? type.inner : type;
    const arms = entry?.kind === "union" ? lowerer.unions.get(entry.unionId)?.arms : undefined;
    if (
      type &&
      arms?.length === 2 &&
      arms.some((arm) => arm.kind === "record") &&
      arms.some((arm) => arm.kind === "nullT") &&
      (name === "read") === (type.kind === "promise")
    ) {
      return {
        kind: "libCall",
        fn: name === "read" ? "dir.read" : "dir.readSync",
        args: [receiver],
        type,
        loc,
      };
    }
  }
  return lowerer.noLowering(
    `Dir.${name}`,
    call,
    DIR_MEMBERS,
    lowerer.checker.getSymbolAtLocation(access.name),
  );
}

/** `dir[Symbol.dispose]()` closes synchronously; `dir[Symbol.asyncDispose]()`
 * closes through the promise form. Null for other element-access calls. */
export function lowerDirDisposeCall(lowerer: Lowerer, call: ts.CallExpression): IrExpr | null {
  const access = call.expression;
  if (!ts.isElementAccessExpression(access) || access.questionDotToken || call.questionDotToken) {
    return null;
  }
  let key = access.argumentExpression;
  while (ts.isParenthesizedExpression(key)) key = key.expression;
  if (!ts.isPropertyAccessExpression(key)) return null;
  const member = lowerer.stdlibGlobalMember(key, "Symbol");
  if (member !== "dispose" && member !== "asyncDispose") return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "dir") return null;
  if (call.arguments.nodes.length > 0) {
    lowerer.noLowering(`Dir[Symbol.${member}] with arguments`, call);
  }
  const receiver = lowerer.lowerExprExpecting(access.expression, DIR_T);
  const loc = locOf(call);
  return member === "dispose"
    ? { kind: "libCall", fn: "dir.dispose", args: [receiver], type: VOID, loc }
    : {
        kind: "libCall",
        fn: "dir.asyncDispose",
        args: [receiver],
        type: { kind: "promise", inner: VOID },
        loc,
      };
}

/** `filehandle[Symbol.asyncDispose]()`: Node's FileHandle implements it as
 * `await this.close()`, so it is the close promise. Null for other
 * element-access calls. */
export function lowerFileHandleDisposeCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
): IrExpr | null {
  const access = call.expression;
  if (!ts.isElementAccessExpression(access) || access.questionDotToken || call.questionDotToken) {
    return null;
  }
  let key = access.argumentExpression;
  while (ts.isParenthesizedExpression(key)) key = key.expression;
  if (!ts.isPropertyAccessExpression(key)) return null;
  if (lowerer.stdlibGlobalMember(key, "Symbol") !== "asyncDispose") return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "fileHandle") return null;
  if (call.arguments.nodes.length > 0) {
    lowerer.noLowering("FileHandle[Symbol.asyncDispose] with arguments", call);
  }
  return {
    kind: "libCall",
    fn: "fileHandle.close",
    args: [lowerer.lowerExprExpecting(access.expression, FILEHANDLE_T)],
    type: { kind: "promise", inner: VOID },
    loc: locOf(call),
  };
}

/** `fsPromises.mkdtempDisposable(prefix[, options])` and
 * `fs.mkdtempDisposableSync(prefix[, options])`: the created directory plus
 * its removal and disposal hooks. The options name an encoding for the path
 * the call answers; the path is a string here, so utf8 (the default) is the
 * accepted encoding and every other one fences by name. */
export function lowerMkdtempDisposableCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  promiseForm: boolean,
  loc: SrcLoc,
): IrExpr | null {
  const nodes = expr.arguments.nodes;
  if (nodes.length < 1 || nodes.length > 2 || nodes.some(ts.isSpreadElement)) return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(nodes[0]!))?.kind !== "string") return null;
  const prefix = lowerer.lowerExprExpecting(nodes[0]!, STRING);
  if (nodes.length === 2) {
    const options = withoutParenthesesAssertionsNonNull(nodes[1]!);
    let text: string | null = null;
    if (ts.isStringLiteralLike(options)) {
      text = options.text;
    } else if (ts.isObjectLiteralExpression(options)) {
      for (const prop of options.properties.nodes) {
        if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) {
          lowerer.noLowering(
            "mkdtempDisposable options with computed keys or spreads",
            prop,
            'the options record is { encoding: "utf8" }',
          );
        }
        if (!ts.isIdentifier(prop.name) || prop.name.text !== "encoding") {
          lowerer.noLowering(
            "mkdtempDisposable with this option",
            prop,
            'the options record is { encoding: "utf8" }',
          );
        }
        const value = ts.isPropertyAssignment(prop) ? prop.initializer : prop.name;
        const literal = withoutParenthesesAssertionsNonNull(value);
        text = ts.isStringLiteralLike(literal) ? literal.text : null;
      }
    } else {
      lowerer.noLowering(
        "mkdtempDisposable with a runtime options value",
        nodes[1]!,
        'the options are a literal: "utf8" or { encoding: "utf8" }',
      );
    }
    if (text !== "utf8" && text !== "utf-8") {
      lowerer.noLowering(
        "mkdtempDisposable with this encoding",
        nodes[1]!,
        'the created path is a string: encoding: "utf8" is the accepted value',
      );
    }
  }
  return {
    kind: "libCall",
    fn: promiseForm ? "fsp.mkdtempDisposable" : "fs.mkdtempDisposableSync",
    args: [prefix],
    type: promiseForm ? { kind: "promise", inner: MKDTEMPRESULT_T } : MKDTEMPRESULT_T,
    loc,
  };
}

/** Calls on the object mkdtempDisposable answers: `remove()` — the sync
 * form's void removal, the promise form's promise. */
export function lowerMkdtempResultMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.Expression,
): IrExpr | null {
  if (!ts.isPropertyAccessExpression(access) || access.questionDotToken || call.questionDotToken) {
    return null;
  }
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "mkdtempResult") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  if (access.name.text !== "remove") {
    lowerer.noLowering(
      `DisposableTempDir.${access.name.text}`,
      call,
      "path and remove() are the supported members",
      lowerer.checker.getSymbolAtLocation(access.name),
    );
  }
  if (call.arguments.nodes.length > 0) {
    lowerer.noLowering("DisposableTempDir.remove with arguments", call);
  }
  const receiver = lowerer.lowerExprExpecting(access.expression, MKDTEMPRESULT_T);
  const loc = locOf(call);
  const answer = lowerer.mapTypeOf(lowerer.typeOf(call));
  return answer?.kind === "promise"
    ? { kind: "libCall", fn: "mkdtempResult.remove", args: [receiver], type: answer, loc }
    : { kind: "libCall", fn: "mkdtempResult.removeSync", args: [receiver], type: VOID, loc };
}

/** `result[Symbol.dispose]()` (the sync form) and
 * `result[Symbol.asyncDispose]()` (the promise form). Null for other
 * element-access calls. */
export function lowerMkdtempResultDisposeCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
): IrExpr | null {
  const access = call.expression;
  if (!ts.isElementAccessExpression(access) || access.questionDotToken || call.questionDotToken) {
    return null;
  }
  let key = access.argumentExpression;
  while (ts.isParenthesizedExpression(key)) key = key.expression;
  if (!ts.isPropertyAccessExpression(key)) return null;
  const member = lowerer.stdlibGlobalMember(key, "Symbol");
  if (member !== "dispose" && member !== "asyncDispose") return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "mkdtempResult") return null;
  if (call.arguments.nodes.length > 0) {
    lowerer.noLowering(`DisposableTempDir[Symbol.${member}] with arguments`, call);
  }
  const receiver = lowerer.lowerExprExpecting(access.expression, MKDTEMPRESULT_T);
  const loc = locOf(call);
  return member === "dispose"
    ? { kind: "libCall", fn: "mkdtempResult.dispose", args: [receiver], type: VOID, loc }
    : {
        kind: "libCall",
        fn: "mkdtempResult.asyncDispose",
        args: [receiver],
        type: { kind: "promise", inner: VOID },
        loc,
      };
}

/** The Stats type tests, each a read of the snapshot's mode. */
export const STATS_TYPE_TESTS: Record<string, IrLibFn> = {
  isFile: "stats.isFile",
  isDirectory: "stats.isDirectory",
  isSymbolicLink: "stats.isSymbolicLink",
  isBlockDevice: "stats.isBlockDevice",
  isCharacterDevice: "stats.isCharacterDevice",
  isFIFO: "stats.isFIFO",
  isSocket: "stats.isSocket",
};

/** The same type tests on a BigIntStats receiver (statSync with
 * `{ bigint: true }`): one more snapshot read, no bigint arithmetic. */
const BIGINT_STATS_TYPE_TESTS: Record<string, IrLibFn> = {
  isFile: "bigstats.isFile",
  isDirectory: "bigstats.isDirectory",
  isSymbolicLink: "bigstats.isSymbolicLink",
  isBlockDevice: "bigstats.isBlockDevice",
  isCharacterDevice: "bigstats.isCharacterDevice",
  isFIFO: "bigstats.isFIFO",
  isSocket: "bigstats.isSocket",
};

/** Method calls on Stats-typed receivers: the type tests are pure reads on
 * the stat snapshot (a followed statSync snapshot never answers true to
 * isSymbolicLink — take lstatSync's, Node's own split). Anything else
 * fences member-qualified. Null for non-Stats receivers. */
export function lowerStatsMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  // `stat?.isFile()` on a `Stats | undefined` receiver: the optional-chain
  // lowering guards the receiver, then re-enters here with it narrowed.
  if (
    (call.questionDotToken && !lowerer.chainHandled.has(call)) ||
    (access.questionDotToken && !lowerer.chainHandled.has(access))
  ) {
    return null;
  }
  const receiverKind = lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind;
  if (receiverKind !== "stats" && receiverKind !== "bigintStats") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  // A stats-spelled receiver holding a checked-dynamic value: the member is
  // read and called at run time (the dyn call path).
  if (tryLowerExpression(lowerer, access.expression)?.type.kind === "dyn") return null;
  const name = access.name.text;
  // BigIntStats' type tests are the same snapshot mode read; only the kind
  // of the handle differs.
  const table = receiverKind === "bigintStats" ? BIGINT_STATS_TYPE_TESTS : STATS_TYPE_TESTS;
  const fn = Object.hasOwn(table, name) ? table[name] : undefined;
  if (fn && call.arguments.nodes.length === 0) {
    const receiver = lowerer.lowerExpr(access.expression);
    return { kind: "libCall", fn, args: [receiver], type: BOOL, loc: locOf(call) };
  }
  lowerer.noLowering(
    `Stats.${name}`,
    call,
    "isFile(), isDirectory(), isSymbolicLink(), isBlockDevice(), isCharacterDevice(), isFIFO(), isSocket(), dev, mode, nlink, uid, gid, rdev, blksize, ino, size, blocks, atimeMs, mtimeMs, ctimeMs, birthtimeMs, atime, mtime, ctime, and birthtime are the supported Stats members",
    lowerer.checker.getSymbolAtLocation(access.name),
  );
}

/** The watch-listener shapes: () , (eventType: string), and
 * (eventType: string, filename: string | null) — the filename parameter
 * must admit null (Node passes null when the platform names nothing), or
 * be the checked dynamic. Returns the parameter count, or null when the
 * shape has no lowering. */
function watchListenerArity(lowerer: Lowerer, cb: IrExpr): 0 | 1 | 2 | null {
  if (cb.type.kind !== "func" || cb.type.ret.kind !== "void" || cb.type.params.length > 2)
    return null;
  const [event, name] = cb.type.params;
  if (event !== undefined && event.kind !== "string" && event.kind !== "dyn") return null;
  if (name !== undefined && name.kind !== "dyn") {
    const def = name.kind === "union" ? lowerer.unions.get(name.unionId) : undefined;
    if (
      !def ||
      !def.arms.some((a) => a.kind === "nullT") ||
      !def.arms.some((a) => a.kind === "string") ||
      !def.arms.every((a) => a.kind === "nullT" || a.kind === "undefinedT" || a.kind === "string")
    )
      return null;
  }
  return cb.type.params.length as 0 | 1 | 2;
}

/** `fs.watch(path[, options][, listener])` → the fs.watch libCall
 * (scr_watch.c — kqueue EVFILT_VNODE on the opened path; an unopenable
 * path THROWS Node's fs error synchronously, the polling-fallback catch
 * shape). The listener fires with "rename"/"change" and takes zero
 * parameters, the eventType string, or (eventType, filename: string |
 * null) — the filename is the entry name on a directory watch and the
 * watched file's basename otherwise (Linux inotify and the macOS FSEvents
 * arm name both, the directory entry relative to the watched root). The
 * options record follows the options-record
 * stance: persistent (default true) is the watcher's loop liveness and is
 * passed through, recursive is a run-time truthiness read the platform
 * backends honor (a directory subtree on Linux and Windows, the FSEvents
 * arm for a macOS directory), encoding: "utf8" states the
 * lowered behavior and is accepted; signal and non-utf8 encodings fence by
 * name; undocumented keys drop like Node. A reffed watcher keeps the loop
 * alive until watcher.close(). */
export function lowerFsWatchCall(lowerer: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
  if (
    expr.arguments.nodes.length < 1 ||
    expr.arguments.nodes.length > 3 ||
    expr.arguments.nodes.some(ts.isSpreadElement)
  ) {
    lowerer.noLowering(
      "fs.watch with this argument shape",
      expr,
      "the supported forms are watch(path[, options][, listener])",
    );
  }
  const hasOptions =
    expr.arguments.nodes.length >= 2 && ts.isObjectLiteralExpression(expr.arguments.nodes[1]!);
  if (expr.arguments.nodes.length === 3 && !hasOptions) {
    lowerer.noLowering(
      "fs.watch with a non-literal options argument",
      expr.arguments.nodes[1]!,
      "pass the options as an object literal: watch(path, { recursive?, persistent?, encoding? }, listener)",
    );
  }
  let persistent: IrExpr = boolLit(true, loc);
  // Node reads `recursive` for truthiness; a directory subtree is watched
  // on Linux and Windows, and every macOS directory watch uses FSEvents.
  let recursive: IrExpr = boolLit(false, loc);
  if (hasOptions) {
    for (const prop of (expr.arguments.nodes[1] as ts.ObjectLiteralExpression).properties.nodes) {
      if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) {
        lowerer.noLowering(
          "fs.watch options with computed keys or spreads",
          prop,
          "each option must be a plain `name: value` entry with a literal key",
        );
      }
      if (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name)) {
        lowerer.noLowering(
          "fs.watch options with computed keys",
          prop,
          "each option must be a plain `name: value` entry with a literal key",
        );
      }
      const key = prop.name.text;
      const init = ts.isPropertyAssignment(prop) ? prop.initializer : null;
      if (key === "persistent") {
        // The watcher's initial loop liveness: Node reads the option's
        // truthiness (an absent one is true), so any expression lowers.
        const value = init ?? (ts.isShorthandPropertyAssignment(prop) ? prop.name : null);
        if (value === null) {
          lowerer.noLowering("fs.watch with this persistent member", prop);
        }
        persistent = lowerer.lowerExprExpecting(value, BOOL);
        continue;
      }
      if (key === "recursive") {
        if (init === null) lowerer.noLowering("fs.watch with this recursive member", prop);
        recursive = lowerer.lowerExprExpecting(init, BOOL);
        continue;
      }
      if (key === "encoding") {
        const enc = init !== null && ts.isStringLiteralLike(init) ? init.text : null;
        if (enc === "utf8" || enc === "utf-8") continue;
        lowerer.noLowering(
          "fs.watch with a non-utf8 encoding",
          prop,
          "the filename argument is a string — utf8 (the default) is the accepted encoding",
        );
      }
      if (key === "signal") {
        lowerer.noLowering(
          "fs.watch with an abort signal",
          prop,
          "abortable watchers have no lowering — call watcher.close() instead",
        );
      }
      fenceOrDropOptionKey(
        lowerer,
        prop,
        key,
        "fs.watch",
        FS_WATCH_DOCUMENTED_OPTIONS,
        'persistent, recursive: false, and encoding: "utf8" are the accepted options',
      );
      // An undocumented key, dropped like Node drops it.
    }
  }
  const path = lowerer.lowerExprExpecting(expr.arguments.nodes[0]!, STRING);
  const args: IrExpr[] = [path];
  const listenerArg = hasOptions
    ? expr.arguments.nodes.length === 3
      ? expr.arguments.nodes[2]!
      : null
    : expr.arguments.nodes.length === 2
      ? expr.arguments.nodes[1]!
      : null;
  if (listenerArg !== null) {
    const cb = lowerer.lowerExpr(listenerArg);
    if (watchListenerArity(lowerer, cb) === null) {
      lowerer.noLowering(
        "fs.watch with this listener shape",
        listenerArg,
        "the listener takes (), (eventType: string), or (eventType: string, filename: string | null)",
      );
    }
    args.push(cb);
  }
  const hasListener = args.length === 2;
  args.push(persistent); // fs.watch: [path, persistent]; fs.watchCb: [path, cb, persistent]
  args.push(recursive);
  return {
    kind: "libCall",
    fn: hasListener ? "fs.watchCb" : "fs.watch",
    args,
    type: FSWATCHER_T,
    loc,
  };
}

/** `fs.watchFile(path[, options], listener)` and
 * `fs.unwatchFile(path[, listener])` → the polling libCalls
 * (scr_watch_file.c: libuv's uv_fs_poll shape — one poller per RESOLVED
 * path, shared by every listener on it, re-armed every `interval` ms,
 * 5007 by default, persistent by default). The listener takes
 * (current: Stats, previous: Stats) — zero, one or both — and runs when a
 * poll sees a difference; the first poll only records the baseline, and a
 * file that cannot be stat'd polls as all-zero Stats. The options record
 * follows the options-record stance: interval, persistent: true/false and
 * bigint: false are accepted; bigint: true fences (BigIntStats); other
 * documented keys fence by name; undocumented keys drop like Node.
 * watchFile answers the path's StatWatcher (ref/unref lower as
 * statWatcher.ref/statWatcher.unref); unwatchFile with a listener that is
 * not registered on the path removes nothing, as in Node. Returns null for
 * any untyped shape so the checked-dynamic ladder (fs.watchFileChk) keeps
 * its current IR. */
export function lowerFsWatchFileCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
  unwatch: boolean,
): IrExpr | null {
  const nodes = expr.arguments.nodes;
  if (nodes.length < 1 || nodes.length > 3 || nodes.some(ts.isSpreadElement)) return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(nodes[0]!))?.kind !== "string") return null;
  const path = lowerer.lowerExprExpecting(nodes[0]!, STRING);
  if (unwatch) {
    if (nodes.length > 2) return null;
    const args: IrExpr[] = [path];
    if (nodes.length === 2) {
      if (lowerer.mapTypeOf(lowerer.typeOf(nodes[1]!))?.kind !== "func") return null;
      args.push(lowerer.lowerExpr(nodes[1]!));
    }
    return { kind: "libCall", fn: "fs.unwatchFile", args, type: VOID, loc };
  }
  const hasOptions = nodes.length >= 2 && ts.isObjectLiteralExpression(nodes[1]!);
  if (nodes.length === 3 && !hasOptions) return null;
  if (nodes.length === 2 && hasOptions) return null; /* no listener */
  const listenerArg = nodes[nodes.length - 1]!;
  if (lowerer.mapTypeOf(lowerer.typeOf(listenerArg))?.kind !== "func") return null;
  let interval: IrExpr | null = null;
  let persistent: IrExpr | null = null;
  if (hasOptions) {
    for (const prop of (nodes[1] as ts.ObjectLiteralExpression).properties.nodes) {
      if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) {
        lowerer.noLowering(
          "fs.watchFile options with computed keys or spreads",
          prop,
          "each option must be a plain `name: value` entry with a literal key",
        );
      }
      if (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name)) {
        lowerer.noLowering(
          "fs.watchFile options with computed keys",
          prop,
          "each option must be a plain `name: value` entry with a literal key",
        );
      }
      const key = prop.name.text;
      const value = ts.isPropertyAssignment(prop)
        ? prop.initializer
        : ts.isShorthandPropertyAssignment(prop)
          ? prop.name
          : null;
      if (key === "interval" && value !== null) {
        interval = lowerer.lowerExprExpecting(value, F64);
        continue;
      }
      if (key === "persistent" && value !== null) {
        persistent = lowerer.lowerExprExpecting(value, BOOL);
        continue;
      }
      if (key === "bigint") {
        // The fallback's option record declares `bigint: false`, so the
        // false literal (or `false` as a value) states the lowered Stats
        // shape; BigIntStats has no lowering.
        if (value !== null && value.kind === ts.SyntaxKind.FalseKeyword) continue;
        lowerer.noLowering(
          "fs.watchFile with bigint: true",
          prop,
          "the listener receives Stats (double integers); BigIntStats has no lowering",
        );
      }
      fenceOrDropOptionKey(
        lowerer,
        prop,
        key,
        "fs.watchFile",
        FS_WATCH_FILE_DOCUMENTED_OPTIONS,
        "interval, persistent: true/false, and bigint: false are the accepted options",
      );
      // An undocumented key, dropped like Node drops it.
    }
  }
  const cb = lowerer.lowerExpr(listenerArg);
  if (
    cb.type.kind !== "func" ||
    cb.type.ret.kind !== "void" ||
    cb.type.params.length > 2 ||
    !cb.type.params.every((p) => p.kind === "stats")
  ) {
    lowerer.noLowering(
      "fs.watchFile with this listener shape",
      listenerArg,
      "the listener takes (current: Stats, previous: Stats)",
    );
  }
  return {
    kind: "libCall",
    fn: "fs.watchFile",
    args: [path, interval ?? numLit(5007, loc), persistent ?? boolLit(true, loc), cb],
    type: STATWATCHER_T,
    loc,
  };
}

/** `fsPromises.watch(path[, options])` → the async-iterator libCall the
 * `for await` lowering drains (scr_watch_async.c). The options record
 * follows the options-record stance: `persistent: true/false` and
 * `encoding: "utf8"` are accepted, the documented keys this surface cannot
 * model fence by name (recursive's non-native walker, signal's
 * AbortSignal, ignore's matcher, and maxQueue/overflow's overflow policy),
 * and undocumented keys drop like Node. Returns null for any untyped shape
 * so the checked-dynamic ladder keeps its current IR. */
/** True when the call is the iteration expression of a `for await` loop —
 * the one position Node's async generator is consumed in. A standalone
 * `fsPromises.watch(path)` answers an iterator Node never starts (the
 * process exits), so lowering it would open a watch nothing closes. */
function isForAwaitSource(call: ts.CallExpression): boolean {
  let node: ts.Node = call;
  for (;;) {
    const parent: ts.Node | undefined = node.parent;
    if (parent === undefined) return false;
    if (ts.isForOfStatement(parent)) {
      return parent.awaitModifier !== undefined && parent.expression === node;
    }
    if (
      (ts.isParenthesizedExpression(parent) ||
        ts.isAsExpression(parent) ||
        ts.isTypeAssertion(parent) ||
        ts.isSatisfiesExpression(parent) ||
        ts.isNonNullExpression(parent)) &&
      (parent as ts.Expression).expression === node
    ) {
      node = parent;
      continue;
    }
    return false;
  }
}

export function lowerFsPromisesWatchCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
): IrExpr | null {
  if (!isForAwaitSource(expr)) return null;
  const nodes = expr.arguments.nodes;
  if (nodes.length < 1 || nodes.length > 2 || nodes.some(ts.isSpreadElement)) return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(nodes[0]!))?.kind !== "string") return null;
  const path = lowerer.lowerExprExpecting(nodes[0]!, STRING);
  let persistent: IrExpr | null = null;
  let maxQueue: IrExpr | null = null;
  let overflowError: IrExpr | null = null;
  if (nodes.length === 2) {
    const options = nodes[1]!;
    if (!ts.isObjectLiteralExpression(options)) {
      lowerer.noLowering(
        "fsPromises.watch with a non-literal options value",
        options,
        'the options record is a literal: persistent, encoding: "utf8", maxQueue and overflow: "ignore" | "error" are the accepted entries',
      );
    }
    for (const prop of options.properties.nodes) {
      if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) {
        lowerer.noLowering(
          "fsPromises.watch options with computed keys or spreads",
          prop,
          "each option must be a plain `name: value` entry with a literal key",
        );
      }
      if (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name)) {
        lowerer.noLowering(
          "fsPromises.watch options with computed keys",
          prop,
          "each option must be a plain `name: value` entry with a literal key",
        );
      }
      const key = prop.name.text;
      const value = ts.isPropertyAssignment(prop)
        ? prop.initializer
        : ts.isShorthandPropertyAssignment(prop)
          ? prop.name
          : null;
      if (key === "persistent" && value !== null) {
        persistent = lowerer.lowerExprExpecting(value, BOOL);
        continue;
      }
      if (key === "maxQueue" && value !== null) {
        maxQueue = lowerer.lowerExprExpecting(value, F64);
        continue;
      }
      if (key === "overflow" && value !== null) {
        // Node's overflow policy past maxQueue: "error" fails the
        // iteration, "ignore" drops the event with a warning.
        const mode = withoutParenthesesAssertionsNonNull(value);
        const text = mode.kind === ts.SyntaxKind.StringLiteral ? (mode.text ?? null) : null;
        if (text === "error") overflowError = boolLit(true, loc);
        else if (text === "ignore") overflowError = boolLit(false, loc);
        else {
          lowerer.noLowering(
            "fsPromises.watch with this overflow policy",
            value,
            'overflow: "error" and overflow: "ignore" are the two policies',
          );
        }
        continue;
      }
      if (key === "encoding" && value !== null) {
        // Node's `encoding: "utf8"` is the utf8 the record carries; every
        // other codec (and "buffer") would change the entry names.
        const enc = withoutParenthesesAssertionsNonNull(value);
        const text = enc.kind === ts.SyntaxKind.StringLiteral ? (enc.text ?? null) : null;
        if (text !== null && (text.toLowerCase() === "utf8" || text.toLowerCase() === "utf-8")) {
          continue;
        }
        lowerer.noLowering(
          "fsPromises.watch with this encoding",
          value,
          'the entry names are strings: encoding: "utf8" is the accepted value',
        );
      }
      fenceOrDropOptionKey(
        lowerer,
        prop,
        key,
        "fsPromises.watch",
        FS_WATCH_PROMISES_DOCUMENTED_OPTIONS,
        'persistent: true/false, encoding: "utf8", maxQueue and overflow: "ignore" | "error" are the accepted options',
        FS_WATCH_PROMISES_OPTION_HINTS,
      );
      // An undocumented key, dropped like Node drops it.
    }
  }
  return {
    kind: "libCall",
    fn: "fsp.watch",
    args: [
      path,
      persistent ?? boolLit(true, loc),
      maxQueue ?? numLit(2048, loc),
      overflowError ?? boolLit(false, loc),
    ],
    type: WATCHEVENTS_T,
    loc,
  };
}

/** Method calls on FSWatcher receivers: close() (idempotent, statement
 * position — Node returns void there too), ref()/unref() (the loop-liveness
 * toggle, a statement like the bundle's other handles) and the EventEmitter
 * surface for 'change', 'error' and 'close' (on/once/addListener/
 * prependListener/prependOnceListener/off/removeListener, registered as
 * their own statement). Everything else @types/node declares (other events)
 * fences member-qualified. Null for non-watcher receivers. */
export function lowerWatcherMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  const receiverKind = lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind;
  if (receiverKind !== "fsWatcher" && receiverKind !== "statWatcher") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const name = access.name.text;
  const loc = locOf(call);
  if (receiverKind === "statWatcher") {
    /* fs.watchFile's StatWatcher answers ref()/unref() — the registration's
     * loop liveness — and no close(): fs.unwatchFile is the removal API.
     * Node returns the watcher from both; the bundle's handles answer void,
     * like dgram's and the FSWatcher's. */
    if ((name !== "ref" && name !== "unref") || call.arguments.nodes.length !== 0) return null;
    const receiver = lowerer.lowerExpr(access.expression);
    return {
      kind: "libCall",
      fn: name === "ref" ? "statWatcher.ref" : "statWatcher.unref",
      args: [receiver],
      type: VOID,
      loc,
    };
  }
  if (name === "close" && call.arguments.nodes.length === 0) {
    const receiver = lowerer.lowerExpr(access.expression);
    return { kind: "libCall", fn: "watcher.close", args: [receiver], type: VOID, loc };
  }
  if ((name === "ref" || name === "unref") && call.arguments.nodes.length === 0) {
    const receiver = lowerer.lowerExpr(access.expression);
    return {
      kind: "libCall",
      fn: name === "ref" ? "watcher.ref" : "watcher.unref",
      args: [receiver],
      type: VOID,
      loc,
    };
  }
  // The EventEmitter surface for the three events the watcher emits:
  // "change" (the listener shapes fs.watch takes), "error", and "close".
  const ON = ["on", "once", "addListener", "prependListener", "prependOnceListener"];
  if (
    (ON.includes(name) || name === "off" || name === "removeListener") &&
    call.arguments.nodes.length === 2
  ) {
    const evT = lowerer.typeOf(call.arguments.nodes[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    const code = event === "change" ? 0 : event === "error" ? 1 : event === "close" ? 2 : -1;
    if (code < 0) {
      lowerer.noLowering(
        `FSWatcher.${name}(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
        call.arguments.nodes[0]!,
        '"change", "error", and "close" are the supported FSWatcher events (as literals)',
      );
    }
    const parent = call.parent;
    if (
      !ts.isExpressionStatement(parent) &&
      !(ts.isArrowFunction(parent) && parent.body === call)
    ) {
      lowerer.unsupported(
        "SC1090",
        call,
        `using the result of FSWatcher.${name} (register it as its own statement)`,
      );
    }
    const receiver = lowerer.lowerExpr(access.expression);
    const cb = lowerer.lowerExpr(call.arguments.nodes[1]!);
    if (name === "off" || name === "removeListener") {
      return {
        kind: "libCall",
        fn: "watcher.off",
        args: [receiver, numLit(code, loc), cb],
        type: VOID,
        loc,
      };
    }
    const ok =
      code === 0
        ? watchListenerArity(lowerer, cb) !== null
        : code === 1
          ? cb.type.kind === "func" &&
            cb.type.ret.kind === "void" &&
            cb.type.params.length <= 1 &&
            (cb.type.params[0] === undefined ||
              cb.type.params[0].kind === "dyn" ||
              (cb.type.params[0].kind === "object" && cb.type.params[0].className === "%Error"))
          : cb.type.kind === "func" && cb.type.ret.kind === "void" && cb.type.params.length === 0;
    if (!ok) {
      lowerer.noLowering(
        `FSWatcher.${name}("${event}", ...) with this listener shape`,
        call.arguments.nodes[1]!,
        code === 0
          ? "the listener takes (), (eventType: string), or (eventType: string, filename: string | null)"
          : code === 1
            ? "the listener takes () or (error: Error)"
            : "the listener takes ()",
      );
    }
    const flags =
      (name === "once" || name === "prependOnceListener" ? 1 : 0) |
      (name.startsWith("prepend") ? 2 : 0);
    return {
      kind: "libCall",
      fn: "watcher.on",
      args: [receiver, numLit(code, loc), numLit(flags, loc), cb],
      type: VOID,
      loc,
    };
  }
  lowerer.noLowering(
    `FSWatcher.${name}`,
    call,
    'close(), ref(), unref(), and on/once/addListener/prependListener/prependOnceListener/off/removeListener for "change", "error", and "close" are the supported FSWatcher members',
    lowerer.checker.getSymbolAtLocation(access.name),
  );
}

/** `os.networkInterfaces()` — getifaddrs(3) behind Node's exact result
 * type. The libCall's type is the CALL SITE's mapped
 * `NodeJS.Dict<NetworkInterfaceInfo[]>`: a pure index-signature record
 * whose value is `Info[] | undefined`, Info the two-record union
 * @types/node declares (IPv4: `scopeid?: number` — the undefined-armed
 * union — and IPv6: `scopeid: number`; family literal types collapse to
 * string in both). The emitter derives every shape/union/tag from that
 * type, so the structure is verified HERE and anything else (an older
 * @types/node, a user alias reshaping the result) fences honestly. Key
 * and row order follow getifaddrs enumeration — Node itself guarantees
 * no order (compare structurally). */
/** `fs.readdirSync` / `fs.promises.readdir` with `{ withFileTypes: true }`
 * — Dirent rows: name + parentPath (the path argument as given, Node's
 * own rule) + the hidden %dtype entry kind (libuv's UV_DIRENT encoding;
 * DT_UNKNOWN falls back to lstat, Node's getDirents rule). The options
 * literal is checked member-by-member; the result type must carry the
 * interned Dirent record array from type-mapper.ts — anything else
 * (encoding: 'buffer', a user alias reshaping Dirent) fences honestly. */
export function lowerFsReaddirTypesCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  loc: SrcLoc,
  promiseForm: boolean,
): IrExpr {
  const operation = promiseForm ? "fs.promises.readdir" : "readdirSync";
  const spelling = promiseForm ? "readdir" : "readdirSync";
  const optsNode = call.arguments.nodes[1]!;
  // The encoding the options name: the bare spelling Node accepts as the
  // whole argument, or the record's `encoding` member. null is the utf8
  // default; "buffer" asks for the raw entry bytes.
  let encodingNode: ts.Expression | null = null;
  let encodingLiteral: string | null = null;
  const noteEncoding = (node: ts.Expression): void => {
    const t = lowerer.typeOf(node);
    if (t.isStringLiteralType()) encodingLiteral = t.value;
    else {
      // A runtime-selected name decodes at run time; a nullish value is
      // Node's default, as getOptions reads it.
      const parts: readonly ts.Type[] = t.isUnionType() ? ts.constituentTypes(t) : [t];
      const nameLike = parts.every(
        (part) =>
          (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Null)) !== 0 ||
          (part.flags & ts.TypeFlags.StringLike) !== 0,
      );
      if (!nameLike) {
        lowerer.noLowering(
          `${operation} with this encoding`,
          node,
          "the encoding is a BufferEncoding name",
        );
      }
    }
    encodingNode = node;
  };
  if (!ts.isObjectLiteralExpression(optsNode)) {
    const bare = lowerer.mapTypeOf(lowerer.typeOf(optsNode));
    if (bare?.kind !== "string") {
      lowerer.noLowering(
        `${operation} with a non-literal options argument`,
        optsNode,
        `pass the options inline so each member can be checked: ${spelling}(path, { withFileTypes: true })`,
      );
    }
    noteEncoding(optsNode);
    return lowerFsReaddirNamesByEncoding(
      lowerer,
      call,
      promiseForm,
      encodingNode,
      encodingLiteral,
      loc,
    );
  }
  let sawWithFileTypes = false;
  let recursive: ts.Expression | null = null;
  for (const p of optsNode.properties.nodes) {
    const m = optionMember(p);
    if (!m) {
      lowerer.noLowering(
        `${operation} with this options shape`,
        p,
        "spreads and computed keys have no lowering — write each member inline",
      );
    }
    if (m.name === "withFileTypes") {
      const t = lowerer.typeOf(m.value);
      if (!(t.flags & ts.TypeFlags.BooleanLiteral) || lowerer.checker.typeToString(t) !== "true") {
        lowerer.noLowering(
          `${operation} with a non-literal-true withFileTypes`,
          m.value,
          "withFileTypes: true is the Dirent form; omit the options for plain names",
        );
      }
      sawWithFileTypes = true;
    } else if (m.name === "encoding") {
      noteEncoding(m.value);
    } else if (m.name === "recursive") {
      recursive = m.value;
    } else {
      // The options-record stance: a documented knob with no lowering here
      // fences by name; undocumented keys drop like Node.
      fenceOrDropOptionKey(
        lowerer,
        p,
        m.name,
        operation,
        FS_READDIR_DOCUMENTED_OPTIONS,
        "withFileTypes: true (and the default encoding) is the supported options surface — recursive listings want an explicit walk",
      );
    }
  }
  if (recursive !== null) {
    // Only the `true`/`false` keywords fold; any other expression, even one
    // typed as a literal, evaluates at run time for its effects.
    let flag = recursive;
    while (ts.isParenthesizedExpression(flag)) flag = flag.expression;
    const literal =
      flag.kind === ts.SyntaxKind.TrueKeyword
        ? "true"
        : flag.kind === ts.SyntaxKind.FalseKeyword
          ? "false"
          : null;
    if (sawWithFileTypes) {
      if (literal === "true") {
        if (encodingLiteral !== null && encodingLiteral !== "utf8" && encodingLiteral !== "utf-8") {
          lowerer.noLowering(
            `${operation} with recursive and this encoding`,
            encodingNode ?? recursive,
            "the recursive Dirent form decodes its names as utf8; drop the encoding",
          );
        }
        return lowerFsReaddirTypesRecursive(lowerer, call, promiseForm, encodingNode, loc);
      }
      if (literal !== "false") {
        lowerer.noLowering(
          `${operation} with withFileTypes and a recursive flag that is not a literal`,
          recursive,
          "recursive: true and recursive: false pick different listings; spell one",
        );
      }
    }
    if (!sawWithFileTypes) {
      // recursive: false is the one-directory listing, so it keeps whatever
      // encoding the options name; a recursive walk decodes its relative
      // names as utf8.
      if (literal === "false") {
        return lowerFsReaddirNamesByEncoding(
          lowerer,
          call,
          promiseForm,
          encodingNode,
          encodingLiteral,
          loc,
        );
      }
      if (encodingLiteral !== null && encodingLiteral !== "utf8" && encodingLiteral !== "utf-8") {
        lowerer.noLowering(
          `${operation} with recursive and this encoding`,
          encodingNode ?? recursive,
          "a recursive listing decodes its relative names as utf8; drop the encoding",
        );
      }
      return lowerFsReaddirRecursive(
        lowerer,
        call,
        recursive,
        literal,
        promiseForm,
        encodingNode,
        loc,
      );
    }
  }
  if (!sawWithFileTypes) {
    return lowerFsReaddirNamesByEncoding(
      lowerer,
      call,
      promiseForm,
      encodingNode,
      encodingLiteral,
      loc,
    );
  }
  if (encodingLiteral !== null && encodingLiteral !== "utf8" && encodingLiteral !== "utf-8") {
    lowerer.noLowering(
      `${operation} with withFileTypes and this encoding`,
      encodingNode ?? call,
      "Dirent names are strings; a Buffer-named entry has no lowering",
    );
  }
  const fence: () => never = () =>
    lowerer.noLowering(
      `${operation}(path, { withFileTypes: true }) where the result is not the Dirent array`,
      call,
      "{ name, parentPath, isFile(), isDirectory(), isSymbolicLink() } rows are the supported result shape",
    );
  const callType = lowerer.mapTypeOf(lowerer.typeOf(call));
  if (!callType) fence();
  let result = callType;
  if (promiseForm) {
    if (callType.kind !== "promise") fence();
    result = callType.inner;
  }
  if (result?.kind !== "array" || result.elem.kind !== "record") fence();
  const shape = lowerer.shapes.get(result.elem.shapeId);
  if (
    !shape ||
    shape.tuple ||
    shape.indexValue ||
    shape.fields.length !== 3 ||
    !shape.fields.some((f) => f.name === "%dtype")
  ) {
    fence();
  }
  const path = lowerFsPath(lowerer, call.arguments.nodes[0]!);
  return withReaddirEncodingEffects(
    lowerer,
    path,
    encodingNode,
    (pathArg) => ({
      kind: "libCall",
      fn: promiseForm ? "fsp.readdirTypes" : "fs.readdirTypesSync",
      args: [pathArg],
      type: callType,
      loc,
    }),
    loc,
  );
}

/** `fs.readdirSync(path, { recursive })` without withFileTypes: the
 * relative names of every entry below the path when `recursive` is true
 * (scr_fs_readdir_recursive, Node's queue order), the directory's own names
 * when it is false. A recursive flag that is not a boolean literal selects
 * between the two at run time, after the path is evaluated. */
function lowerFsReaddirRecursive(
  lowerer: Lowerer,
  call: ts.CallExpression,
  recursive: ts.Expression,
  literal: string | null,
  promiseForm: boolean,
  encodingNode: ts.Expression | null,
  loc: SrcLoc,
): IrExpr {
  const names = arrayOf(STRING);
  const expected: IrType = promiseForm ? { kind: "promise", inner: names } : names;
  // @types/node types the call `string[] | Buffer[]` when the options name
  // no encoding; the names are strings, so the call is the string[] arm.
  const callType = lowerer.mapTypeOf(lowerer.typeOf(call));
  const namesArm = (t: IrType | null | undefined): boolean =>
    t !== null &&
    t !== undefined &&
    (typeEquals(t, expected) ||
      (!promiseForm && t.kind === "union" && lowerer.armTag(t.unionId, names) >= 0));
  if (!namesArm(callType)) {
    lowerer.noLowering(
      "readdirSync(path, { recursive }) where the result is not a string array",
      call,
      "names decode as utf8 strings (the default encoding)",
    );
  }
  return lowerFsReaddirNames(
    lowerer,
    call,
    recursive,
    literal,
    names,
    promiseForm,
    encodingNode,
    loc,
  );
}

/** `fs.readdirSync(path, { recursive: true, withFileTypes: true })` and the
 * fs/promises spelling: a Dirent row for every entry below the path, each
 * name its basename, each parentPath the directory holding it relative to
 * the path (the path as given at the top level), in Node's queue order. The
 * result must be the interned Dirent record array, as for the one-directory
 * form. */
function lowerFsReaddirTypesRecursive(
  lowerer: Lowerer,
  call: ts.CallExpression,
  promiseForm: boolean,
  encodingNode: ts.Expression | null,
  loc: SrcLoc,
): IrExpr {
  const callType = lowerer.mapTypeOf(lowerer.typeOf(call));
  let result = callType;
  if (promiseForm && callType?.kind === "promise") result = callType.inner;
  const shape =
    result?.kind === "array" && result.elem.kind === "record"
      ? lowerer.shapes.get(result.elem.shapeId)
      : undefined;
  if (
    !callType ||
    !shape ||
    shape.tuple ||
    shape.indexValue ||
    shape.fields.length !== 3 ||
    !shape.fields.some((f) => f.name === "%dtype")
  ) {
    lowerer.noLowering(
      "readdir with recursive and withFileTypes where the result is not the Dirent array",
      call,
      "{ name, parentPath, isFile(), isDirectory(), isSymbolicLink() } rows are the supported result shape",
    );
  }
  return withReaddirEncodingEffects(
    lowerer,
    lowerFsPath(lowerer, call.arguments.nodes[0]!),
    encodingNode,
    (pathArg) => ({
      kind: "libCall",
      fn: promiseForm ? "fsp.readdirTypesRecursive" : "fs.readdirTypesRecursiveSync",
      args: [pathArg],
      type: callType!,
      loc,
    }),
    loc,
  );
}

/** A listing whose names always decode as utf8 still evaluates the options
 * record's `encoding` expression when Node would: the path binds first, the
 * expression runs next (its side effects and exceptions included), and the
 * call reads the binding. A literal encoding has nothing to run. */
function withReaddirEncodingEffects(
  lowerer: Lowerer,
  path: IrExpr,
  encodingNode: ts.Expression | null,
  build: (path: IrExpr) => IrExpr,
  loc: SrcLoc,
): IrExpr {
  if (encodingNode === null || ts.isStringLiteralLike(encodingNode)) return build(path);
  const pathLocal = lowerer.declareHiddenLocal("%readdirPath", STRING);
  const pathRef = varRef(pathLocal.id, STRING, loc);
  const effect = lowerer.lowerExpr(encodingNode);
  const result = build(pathRef);
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: pathLocal.id, init: path, loc },
      { kind: "exprStmt", expr: effect, loc },
    ],
    result,
    type: result.type,
    loc,
  };
}

/** `readdirSync(path[, encoding])` and `fs.promises.readdir` without
 * withFileTypes: the directory's own names. The declared result type picks
 * the family — Buffer[] (encoding: "buffer") answers each entry's raw
 * bytes, string[] decodes them with the named encoding (utf8, the default,
 * is the plain listing; every other name decodes at run time). */
function lowerFsReaddirNamesByEncoding(
  lowerer: Lowerer,
  call: ts.CallExpression,
  promiseForm: boolean,
  encodingNode: ts.Expression | null,
  encodingLiteral: string | null,
  loc: SrcLoc,
): IrExpr {
  const buffers = arrayOf(BYTES_U8);
  const names = arrayOf(STRING);
  const expectedBuffers: IrType = promiseForm ? { kind: "promise", inner: buffers } : buffers;
  const expectedNames: IrType = promiseForm ? { kind: "promise", inner: names } : names;
  const callType = lowerer.mapTypeOf(lowerer.typeOf(call));
  const path = lowerFsPath(lowerer, call.arguments.nodes[0]!);
  if (callType && typeEquals(callType, expectedBuffers)) {
    // The names are Buffers, but Node still evaluates the encoding
    // expression: its side effects and exceptions run in argument order.
    return withReaddirEncodingEffects(
      lowerer,
      path,
      encodingNode,
      (pathArg) => ({
        kind: "libCall",
        fn: promiseForm ? "fsp.readdirBytes" : "fs.readdirBytesSync",
        args: [pathArg],
        type: expectedBuffers,
        loc,
      }),
      loc,
    );
  }
  const namesArm =
    callType !== null &&
    callType !== undefined &&
    (typeEquals(callType, expectedNames) ||
      (!promiseForm && callType.kind === "union" && lowerer.armTag(callType.unionId, names) >= 0));
  if (!namesArm) {
    lowerer.noLowering(
      "readdir with this result type",
      call,
      "the names are strings, or Buffers with encoding: 'buffer'",
    );
  }
  // No encoding argument at all, or the literal utf8 default, is the plain
  // listing. Every other name — another literal, or one the program picks
  // at run time — decodes the entry bytes at run time, so its expression is
  // still evaluated (a nullish one is Node's default).
  const plain = encodingNode === null || encodingLiteral === "utf8" || encodingLiteral === "utf-8";
  if (plain) {
    return withReaddirEncodingEffects(
      lowerer,
      path,
      encodingNode,
      (pathArg) => ({
        kind: "libCall",
        fn: promiseForm ? "fsp.readdir" : "fs.readdirSync",
        args: [pathArg],
        type: expectedNames,
        loc,
      }),
      loc,
    );
  }
  const utf8Default = { kind: "strLit", value: "utf8", type: STRING, loc } satisfies IrExpr;
  return {
    kind: "libCall",
    fn: promiseForm ? "fsp.readdirEncoded" : "fs.readdirEncodedSync",
    args: [path, lowerBuiltinOptionalDefault(lowerer, encodingNode!, STRING, utf8Default, true)],
    type: expectedNames,
    loc,
  };
}

function lowerFsReaddirNames(
  lowerer: Lowerer,
  call: ts.CallExpression,
  recursive: ts.Expression,
  literal: string | null,
  names: IrType,
  promiseForm: boolean,
  encodingNode: ts.Expression | null,
  loc: SrcLoc,
): IrExpr {
  const path = lowerFsPath(lowerer, call.arguments.nodes[0]!);
  const resultType: IrType = promiseForm ? { kind: "promise", inner: names } : names;
  const listing = (fn: IrLibFn, arg: IrExpr): IrExpr => ({
    kind: "libCall",
    fn,
    args: [arg],
    type: resultType,
    loc,
  });
  const recursiveFn: IrLibFn = promiseForm ? "fsp.readdirRecursive" : "fs.readdirRecursiveSync";
  const plainFn: IrLibFn = promiseForm ? "fsp.readdir" : "fs.readdirSync";
  if (literal !== null) {
    return withReaddirEncodingEffects(
      lowerer,
      path,
      encodingNode,
      (pathArg) => listing(literal === "true" ? recursiveFn : plainFn, pathArg),
      loc,
    );
  }
  // A flag only the run time knows: the path binds first, then the options
  // record's own expressions in the order the literal spells them (each
  // with its side effects and exceptions), and the call reads all of them —
  // JavaScript's argument order, which a ternary over the flag would
  // reverse by reading it before the path.
  const pathLocal = lowerer.declareHiddenLocal("%readdirPath", STRING);
  const pathRef = varRef(pathLocal.id, STRING, loc);
  const stmts: IrStmt[] = [{ kind: "varDecl", localId: pathLocal.id, init: path, loc }];
  const encodingEffect =
    encodingNode !== null && !ts.isStringLiteralLike(encodingNode)
      ? ({ kind: "exprStmt", expr: lowerer.lowerExpr(encodingNode), loc } satisfies IrStmt)
      : null;
  const encodingFirst = encodingEffect !== null && encodingNode!.pos < recursive.pos;
  if (encodingFirst) stmts.push(encodingEffect!);
  const flagLocal = lowerer.declareHiddenLocal("%readdirRecursive", BOOL);
  stmts.push({
    kind: "varDecl",
    localId: flagLocal.id,
    init: lowerer.lowerExprExpecting(recursive, BOOL),
    loc,
  });
  if (encodingEffect !== null && !encodingFirst) stmts.push(encodingEffect);
  const flagRef = varRef(flagLocal.id, BOOL, loc);
  const result: IrExpr = {
    kind: "ternary",
    cond: flagRef,
    then: listing(recursiveFn, pathRef),
    else_: listing(plainFn, pathRef),
    type: resultType,
    loc,
  };
  return { kind: "seqExpr", stmts, result, type: result.type, loc };
}

/** fs.statSync / fs.lstatSync's documented option keys. */
const FS_STAT_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set(["bigint", "throwIfNoEntry"]);
/** fs.fstatSync's: an open descriptor never misses, so there is no
 * throwIfNoEntry. */
const FS_FSTAT_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set(["bigint"]);

/** The boolean literal an expression is typed as ("true"/"false"), or null
 * for any wider type: only a literal pins the member table statically. */
function statBoolLiteral(lowerer: Lowerer, value: ts.Expression): "true" | "false" | null {
  const t = lowerer.typeOf(value);
  if (!(t.flags & ts.TypeFlags.BooleanLiteral)) return null;
  return lowerer.checker.typeToString(t) === "true" ? "true" : "false";
}

/** The same literalness for a stored record's member, read off the checker
 * through the options expression's own type. */
function recordBoolLiteral(
  lowerer: Lowerer,
  node: ts.Expression,
  name: string,
): "true" | "false" | null {
  const prop = lowerer.checker.getPropertyOfType(lowerer.typeOf(node), name);
  if (!prop) return null;
  const t = lowerer.checker.getTypeOfSymbol(prop);
  if (!(t.flags & ts.TypeFlags.BooleanLiteral)) return null;
  return lowerer.checker.typeToString(t) === "true" ? "true" : "false";
}

/** The stat representation a mapped result type carries: BigIntStats and
 * `BigIntStats | undefined` read the bigint member table, Stats and
 * `Stats | undefined` the number one; anything else is neither. */
function statRepresentation(
  callType: IrType | undefined | null,
  arms: readonly IrType[] | undefined,
): "bigint" | "number" | null {
  const kindOf = (t: IrType): "bigint" | "number" | null =>
    t.kind === "bigintStats" ? "bigint" : t.kind === "stats" ? "number" : null;
  if (callType === undefined || callType === null) return null;
  const own = kindOf(callType);
  if (own !== null) return own;
  if (arms !== undefined) {
    for (const arm of arms) {
      const repr = kindOf(arm);
      if (repr !== null) return repr;
    }
  }
  return null;
}

/** The `bigint` option member. The literal picks the representation —
 * BigIntStats for true, Stats for false — and the call's own type must
 * already agree with it, because a `Stats | BigIntStats`-valued flag has no
 * static member table. Answers the member's lowered value when evaluating
 * it can have an effect (`bigint: (count++, true)`), which the call then
 * runs in its place among the options; null when it can be dropped. */
function checkStatBigintOption(
  lowerer: Lowerer,
  value: ts.Expression,
  spelling: string,
  representation: "bigint" | "number" | null,
): IrExpr | null {
  const t = lowerer.typeOf(value);
  const literal = t.flags & ts.TypeFlags.BooleanLiteral ? lowerer.checker.typeToString(t) : null;
  if (literal === null) {
    lowerer.noLowering(
      `${spelling} with a runtime-valued bigint option`,
      value,
      "pass the literal true or false: the result's representation is chosen statically",
    );
  }
  if (representation === null || (literal === "true") !== (representation === "bigint")) {
    lowerer.noLowering(
      `${spelling} with bigint: ${literal} where the result is not ${literal === "true" ? "BigIntStats" : "Stats"}`,
      value,
      "pass bigint: true to receive BigIntStats, or omit it to receive Stats",
    );
  }
  const lowered = lowerer.lowerExprExpecting(value, BOOL);
  return isSafeToDiscard(lowered) ? null : lowered;
}

/** fs.statSync / fs.lstatSync(path, options). The options are an object
 * literal, where throwIfNoEntry takes any boolean and bigint is the literal
 * true (BigIntStats) or false (Stats), a stored record whose members the
 * checker pinned the same way, or any other value, where Node's whole member
 * ladder runs at run time: bigint selects the member table, throwIfNoEntry
 * the missing-entry answer, so the call answers a checked-dynamic Stats,
 * BigIntStats or undefined. When the call's type is `Stats | undefined` (or
 * `BigIntStats | undefined`), the call lowers to the probe, which answers
 * undefined for a missing entry without building the error. An explicitly
 * undefined options argument is the one-argument form. */
export function lowerFsStatOptionsCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  loc: SrcLoc,
  noFollow: boolean,
): IrExpr {
  const spelling = noFollow ? "lstatSync" : "statSync";
  const plainFn: IrLibFn = noFollow ? "fs.lstatSync" : "fs.statSync";
  const dynFn: IrLibFn = noFollow ? "fs.lstatSyncDyn" : "fs.statSyncDyn";
  const optsNode = call.arguments.nodes[1]!;
  const path = lowerFsPath(lowerer, call.arguments.nodes[0]!);
  // `{ bigint: true }` selects Node's BigIntStats: the SAME snapshot handle,
  // read through the bigint member table. The checker's answer for the call
  // already names the variant, so the mapped call type is the source of
  // truth and the option member below has to agree with it.
  const callType = lowerer.mapTypeOf(lowerer.typeOf(call));
  const def = callType?.kind === "union" ? lowerer.unions.get(callType.unionId) : undefined;
  const representation = statRepresentation(callType, def?.arms);
  // Node's ladder over a value the compiler did not pin down: the member
  // table (bigint) and the missing-entry policy (throwIfNoEntry) are read
  // off the options at the call, so the answer is checked-dynamic.
  // A stored options record the runtime must read (`JSON.parse(...) as
  // StatOptions`) reaches the ladder boxed: the call reads its members off
  // the checked-dynamic object, not off a copied struct.
  const boxDyn = (options: IrExpr): IrExpr =>
    options.type.kind === "dyn" ? options : lowerer.coerceToExpected(options, DYN);
  const dynamicCall = (options: IrExpr): IrExpr => {
    lowerer.dynStatCalls.add(call);
    return { kind: "libCall", fn: dynFn, args: [path, boxDyn(options)], type: DYN, loc };
  };
  // The path binds first, then the options' effects, then the stat runs.
  const plainAfter = (
    effect: IrExpr | null,
    repr: "bigint" | "number" = representation === "bigint" ? "bigint" : "number",
  ): IrExpr => {
    const statsType: IrType = repr === "bigint" ? BIGINT_STATS_T : STATS_T;
    if (effect === null)
      return { kind: "libCall", fn: plainFn, args: [path], type: statsType, loc };
    const pathLocal = lowerer.declareHiddenLocal("%statPath", STRING);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: pathLocal.id, init: path, loc: path.loc },
        { kind: "exprStmt", expr: effect, loc: effect.loc },
      ],
      result: {
        kind: "libCall",
        fn: plainFn,
        args: [varRef(pathLocal.id, STRING, loc)],
        type: statsType,
        loc,
      },
      type: statsType,
      loc,
    };
  };
  const undefinedOptions = lowerStaticallyUndefinedArgument(lowerer, optsNode);
  if (undefinedOptions !== null) {
    return plainAfter(isSafeToDiscard(undefinedOptions) ? null : undefinedOptions);
  }
  let throwIfNoEntry: IrExpr | null = null;
  // The options expression itself, when reading its members does not
  // already evaluate it: Node evaluates the argument before the stat, so
  // the call runs as an effect in front of the result.
  let optionsEffect: IrExpr | null = null;
  // The representation the call's own members pin, when they differ from the
  // call type's (a stored record's literal member).
  let pinned: "bigint" | "number" | null = representation;
  if (!ts.isObjectLiteralExpression(optsNode)) {
    // A stored options record (`const statSyncOptions = { throwIfNoEntry:
    // false } as const`): every member the call reads is pinned by the
    // record's own type, so the lowering reads like the literal it spells.
    // A record whose bigint member is a widened boolean has no static member
    // table and takes the run-time ladder, and so does a JavaScript binding
    // held as a dynamic value: Node reads its members at the call.
    const opts = lowerer.lowerExpr(optsNode);
    const shape = opts.type.kind === "record" ? lowerer.shapes.get(opts.type.shapeId) : undefined;
    const fields = shape && !shape.tuple && !shape.indexValue ? shape.fields : undefined;
    const member = (name: string) => fields?.find((f) => f.name === name);
    const bigintField = member("bigint");
    const throwsField = member("throwIfNoEntry");
    if (
      !fields ||
      !fields.every((f) => f.name === "bigint" || f.name === "throwIfNoEntry") ||
      (bigintField !== undefined && bigintField.type.kind !== "bool") ||
      (throwsField !== undefined && throwsField.type.kind !== "bool")
    )
      return dynamicCall(opts);
    const bigintLiteral = bigintField ? recordBoolLiteral(lowerer, optsNode, "bigint") : null;
    if (bigintField !== undefined && bigintLiteral === null) return dynamicCall(opts);
    if (bigintField !== undefined) pinned = bigintLiteral === "true" ? "bigint" : "number";
    if (throwsField !== undefined) {
      const literal = recordBoolLiteral(lowerer, optsNode, "throwIfNoEntry");
      throwIfNoEntry =
        literal === "true"
          ? boolLit(true, loc)
          : literal === "false"
            ? boolLit(false, loc)
            : {
                kind: "recordGet",
                obj: opts,
                shapeId: opts.type.kind === "record" ? opts.type.shapeId : "",
                field: "throwIfNoEntry",
                type: BOOL,
                loc,
              };
    }
    if (pinned !== null && representation !== null && pinned !== representation) {
      lowerer.noLowering(
        `${spelling} with bigint: ${pinned === "bigint"} where the result is not ${pinned === "bigint" ? "BigIntStats" : "Stats"}`,
        optsNode,
        "pass bigint: true to receive BigIntStats, or omit it to receive Stats",
      );
    }
    // Every member the call reads is pinned, so only the expression's own
    // effects remain: evaluate it before the stat, once. A runtime
    // throwIfNoEntry is read off the lowered record in the result, which
    // evaluates it there instead.
    const readsOptions = throwIfNoEntry !== null && throwIfNoEntry.kind !== "boolLit";
    if (!readsOptions && !isSafeToDiscard(opts)) optionsEffect = opts;
  }
  // An object literal whose bigint member is a value only the runtime knows
  // selects the member table at the call: the whole literal takes the ladder.
  // A literal whose members are not plain property assignments (a getter, a
  // method, a computed key, a spread) also takes it: Node reads bigint and
  // throwIfNoEntry off the constructed object, exactly as the ladder does.
  if (ts.isObjectLiteralExpression(optsNode)) {
    for (const p of optsNode.properties.nodes) {
      const m = optionMember(p);
      if (!m) return dynamicCall(lowerer.lowerExprExpecting(optsNode, DYN));
      if (m.name === "bigint" && statBoolLiteral(lowerer, m.value) === null) {
        return dynamicCall(lowerer.lowerExprExpecting(optsNode, DYN));
      }
    }
  }
  // The members in source order, when a bigint member has an effect: the
  // throwIfNoEntry value ("throwIfNoEntry") and each effect.
  const members: (IrExpr | "throwIfNoEntry")[] = [];
  let bigintEffect = false;
  for (const p of ts.isObjectLiteralExpression(optsNode) ? optsNode.properties.nodes : []) {
    const m = optionMember(p);
    if (!m) {
      lowerer.noLowering(
        `${spelling} with this options shape`,
        p,
        "spreads and computed keys have no lowering — write each member inline",
      );
    }
    if (m.name === "throwIfNoEntry") {
      throwIfNoEntry = lowerer.lowerExprExpecting(m.value, BOOL);
      members.push("throwIfNoEntry");
    } else if (m.name === "bigint") {
      const effect = checkStatBigintOption(lowerer, m.value, spelling, representation);
      if (effect !== null) {
        members.push(effect);
        bigintEffect = true;
      }
    } else {
      fenceOrDropOptionKey(
        lowerer,
        p,
        m.name,
        spelling,
        FS_STAT_DOCUMENTED_OPTIONS,
        "throwIfNoEntry and bigint are the supported options",
      );
    }
  }
  // With a bigint member's effect or an options expression the result does
  // not read, the path binds first, then the options run in source order (a
  // runtime throwIfNoEntry into a local), then the stat; a literal without
  // either lets the call evaluate its operands in that order itself.
  const ordered = (stat: (pathArg: IrExpr, flag: IrExpr | null) => IrExpr): IrExpr => {
    if (!bigintEffect && optionsEffect === null && ts.isObjectLiteralExpression(optsNode))
      return stat(path, throwIfNoEntry);
    const pathLocal = lowerer.declareHiddenLocal("%statPath", STRING);
    const stmts: IrStmt[] = [{ kind: "varDecl", localId: pathLocal.id, init: path, loc: path.loc }];
    if (optionsEffect !== null)
      stmts.push({ kind: "exprStmt", expr: optionsEffect, loc: optionsEffect.loc });
    let flag = throwIfNoEntry;
    for (const member of members) {
      if (member !== "throwIfNoEntry") {
        stmts.push({ kind: "exprStmt", expr: member, loc: member.loc });
      } else if (flag !== null && flag.kind !== "boolLit") {
        const flagLocal = lowerer.declareHiddenLocal("%statThrowIfNoEntry", BOOL);
        stmts.push({ kind: "varDecl", localId: flagLocal.id, init: flag, loc: flag.loc });
        flag = varRef(flagLocal.id, BOOL, flag.loc);
      }
    }
    const result = stat(varRef(pathLocal.id, STRING, loc), flag);
    return { kind: "seqExpr", stmts, result, type: result.type, loc };
  };
  const statsType: IrType = pinned === "bigint" ? BIGINT_STATS_T : STATS_T;
  if (callType?.kind === "stats" || callType?.kind === "bigintStats") {
    // A runtime flag that is false answers undefined, which a Stats result
    // cannot hold.
    if (throwIfNoEntry !== null && !(throwIfNoEntry.kind === "boolLit" && throwIfNoEntry.value)) {
      lowerer.noLowering(
        `${spelling} with a runtime-valued throwIfNoEntry where the result is typed Stats`,
        call,
        "the result must be Stats | undefined when throwIfNoEntry may be false",
      );
    }
    if (!bigintEffect && optionsEffect === null && ts.isObjectLiteralExpression(optsNode))
      return plainAfter(null);
    return ordered((pathArg) => ({
      kind: "libCall",
      fn: plainFn,
      args: [pathArg],
      type: statsType,
      loc,
    }));
  }
  if (
    !def ||
    def.arms.length !== 2 ||
    !def.arms.some((a) => a.kind === "stats" || a.kind === "bigintStats") ||
    !def.arms.some((a) => a.kind === "undefinedT")
  ) {
    lowerer.noLowering(
      `${spelling}(path, options) where the result is not Stats or Stats | undefined`,
      call,
      `${spelling}(path, { throwIfNoEntry: false }) answers Stats | undefined`,
    );
  }
  return ordered((pathArg, flag) => ({
    kind: "libCall",
    fn: noFollow ? "fs.lstatProbeSync" : "fs.statProbeSync",
    args: [pathArg, flag ?? boolLit(true, loc)],
    type: callType!,
    loc,
  }));
}

/** fs.fstatSync(fd, options): the descriptor form of the same snapshot.
 * Node documents only `bigint` here — an open descriptor cannot miss, so the
 * result is Stats or BigIntStats, never undefined. A descriptor or options
 * value the compiler did not pin down takes the run-time ladder: Node reads
 * options.bigint before the binding validates the descriptor. */
/** fs.promises.stat / fs.promises.lstat(path, options). Node's promise
 * bindings differ from the synchronous ones: stat reads throwIfNoEntry and
 * resolves undefined for a missing entry with false, while lstat never reads
 * it and always rejects ENOENT. The result type names the member table
 * (Stats or BigIntStats) and whether the undefined arm can answer; the
 * runtime ladder fills the nullable pointer. A union of both tables would
 * need a tagged box the promise payload cannot carry, so a bigint option
 * only the runtime knows is refused by name. */
export function lowerFspStatOptionsCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  loc: SrcLoc,
  noFollow: boolean,
): IrExpr {
  const spelling = noFollow ? "lstat" : "stat";
  const optsNode = call.arguments.nodes[1]!;
  const path = lowerFsPath(lowerer, call.arguments.nodes[0]!);
  const callType = lowerer.mapTypeOf(lowerer.typeOf(call));
  if (callType?.kind !== "promise") {
    lowerer.noLowering(
      `fs.promises.${spelling} at this result type`,
      call,
      "the promise form answers a Promise: annotate the call or its binding",
    );
  }
  const inner = callType.inner;
  const arms = inner.kind === "union" ? lowerer.unions.get(inner.unionId)?.arms : undefined;
  let representation: "number" | "bigint" | null =
    inner.kind === "stats" ? "number" : inner.kind === "bigintStats" ? "bigint" : null;
  let nullable = false;
  if (arms !== undefined && arms.length === 2) {
    const statsArms = arms.filter((arm) => arm.kind === "stats" || arm.kind === "bigintStats");
    if (statsArms.length === 1 && arms.some((arm) => arm.kind === "undefinedT")) {
      representation = statsArms[0]!.kind === "stats" ? "number" : "bigint";
      nullable = true;
    }
  }
  if (representation === null) {
    lowerer.noLowering(
      `fs.promises.${spelling} where the result is not Stats, BigIntStats, Stats | undefined or BigIntStats | undefined`,
      call,
      "the bigint option must be the literal true or false: a runtime-valued flag chooses the member table at the call, and a union of both has no static member table",
    );
  }
  if (ts.isObjectLiteralExpression(optsNode)) {
    for (const property of optsNode.properties.nodes) {
      const member = optionMember(property);
      if (!member) continue; // the runtime ladder reads spreads and computed keys
      if (member.name === "bigint") {
        const literal = statBoolLiteral(lowerer, member.value);
        if (literal === null) {
          lowerer.noLowering(
            `${spelling} with a bigint option only the runtime knows`,
            member.value,
            "pass the literal true or false: a runtime-valued flag chooses the member table at the call, which the result type cannot carry",
          );
        }
        const pinned = literal === "true" ? "bigint" : "number";
        if (pinned !== representation) {
          lowerer.noLowering(
            `${spelling} with bigint: ${literal} where the result is not ${literal === "true" ? "BigIntStats" : "Stats"}`,
            member.value,
            "pass bigint: true to receive BigIntStats, or omit it to receive Stats",
          );
        }
      } else if (member.name === "throwIfNoEntry" && !noFollow) {
        // lstat ignores the member entirely, as Node's binding does.
        const literal = statBoolLiteral(lowerer, member.value);
        if (literal !== "true" && !nullable) {
          lowerer.noLowering(
            `${spelling} with a throwIfNoEntry that may be false where the result is not Stats | undefined`,
            member.value,
            "the result must be Stats | undefined when throwIfNoEntry may be false",
          );
        }
      }
    }
  }
  const options = lowerer.lowerExprExpecting(optsNode, DYN);
  return {
    kind: "libCall",
    fn: noFollow ? "fsp.lstatOpts" : "fsp.statOpts",
    args: [path, options],
    type: callType,
    loc,
  };
}

/** FileHandle.stat(options). Node reads only `bigint` here: a descriptor
 * cannot miss, so throwIfNoEntry is not part of StatOptions. An inline
 * literal is pinned against the call's own result type (Stats or
 * BigIntStats); the runtime reads the member for its effects, exactly the
 * synchronous fstat ladder's split. */
function lowerFileHandleStatOptions(
  lowerer: Lowerer,
  call: ts.CallExpression,
  loc: SrcLoc,
  receiver: () => IrExpr,
): IrExpr {
  const optsNode = call.arguments.nodes[0]!;
  const callType = lowerer.mapTypeOf(lowerer.typeOf(call));
  const inner = callType?.kind === "promise" ? callType.inner : undefined;
  if (inner === undefined || (inner.kind !== "stats" && inner.kind !== "bigintStats")) {
    lowerer.noLowering(
      "FileHandle.stat at this result type",
      call,
      "the promise answers Stats or BigIntStats: annotate the call or its binding",
    );
  }
  const representation = inner.kind === "stats" ? "number" : "bigint";
  // A type-asserted options value is read through the dynamic slot itself:
  // lowering the CAST would materialize a record view, running its member
  // getters before the runtime's descriptor check (Node validates the
  // handle first, so a closed handle never reads them). An object literal
  // (the checked shape below) keeps its own lowering.
  let optionsNode = optsNode;
  while (
    ts.isParenthesizedExpression(optionsNode) ||
    ts.isAsExpression(optionsNode) ||
    ts.isTypeAssertion(optionsNode)
  )
    optionsNode = optionsNode.expression;
  const options = lowerer.lowerExprExpecting(
    ts.isObjectLiteralExpression(optionsNode) ? optionsNode : optionsNode,
    DYN,
  );
  // The member checks run on the literal even when the call site wrapped it
  // in a type assertion: a cast must not smuggle a runtime-valued bigint or
  // an extra option past them.
  if (ts.isObjectLiteralExpression(optionsNode)) {
    for (const property of optionsNode.properties.nodes) {
      const member = optionMember(property);
      if (!member || member.name !== "bigint") {
        lowerer.noLowering(
          "FileHandle.stat with this options shape",
          property,
          "bigint is the supported option",
        );
      }
      // A SYNTACTIC literal: `flag as true` has the checker's literal type
      // but is a runtime value, which would pick the member table at the
      // call.
      let boolNode: ts.Expression = member.value;
      while (ts.isParenthesizedExpression(boolNode)) boolNode = boolNode.expression;
      const literal =
        boolNode.kind === ts.SyntaxKind.TrueKeyword
          ? "true"
          : boolNode.kind === ts.SyntaxKind.FalseKeyword
            ? "false"
            : null;
      if (literal === null) {
        lowerer.noLowering(
          "FileHandle.stat with a bigint option only the runtime knows",
          member.value,
          "pass the literal true or false: it selects the member table the result type names",
        );
      }
      const pinned = literal === "true" ? "bigint" : "number";
      if (pinned !== representation) {
        lowerer.noLowering(
          `FileHandle.stat with bigint: ${literal} where the result is not ${literal === "true" ? "BigIntStats" : "Stats"}`,
          member.value,
          "pass bigint: true to receive BigIntStats, or omit it to receive Stats",
        );
      }
    }
  }
  return {
    kind: "libCall",
    fn: "fileHandle.statOpts",
    args: [receiver(), options],
    type: { kind: "promise", inner },

    loc,
  };
}

export function lowerFsStatFdOptionsCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  loc: SrcLoc,
): IrExpr {
  const spelling = "fstatSync";
  const fdNode = call.arguments.nodes[0]!;
  const optsNode = call.arguments.nodes[1]!;
  const callType = lowerer.mapTypeOf(lowerer.typeOf(call));
  const representation = statRepresentation(callType, undefined);
  const dynamicCall = (fd: IrExpr, options: IrExpr): IrExpr => {
    lowerer.dynStatCalls.add(call);
    const boxed = options.type.kind === "dyn" ? options : lowerer.coerceToExpected(options, DYN);
    return { kind: "libCall", fn: "fs.fstatSyncDyn", args: [fd, boxed], type: DYN, loc };
  };
  // The descriptor is validated in the binding, after options.bigint is read.
  const dynamicOptions = (): IrExpr =>
    dynamicCall(lowerer.lowerExprExpecting(fdNode, DYN), lowerer.lowerExprExpecting(optsNode, DYN));
  if (lowerer.mapTypeOf(lowerer.typeOf(fdNode))?.kind !== "f64") return dynamicOptions();
  const fd = lowerer.lowerExprExpecting(fdNode, F64);
  const plain = (
    repr: "bigint" | "number" = representation === "bigint" ? "bigint" : "number",
    fdArg: IrExpr = fd,
  ): IrExpr => ({
    kind: "libCall",
    fn: "fs.fstatSync",
    args: [fdArg],
    type: repr === "bigint" ? BIGINT_STATS_T : STATS_T,
    loc,
  });
  const undefinedOptions = lowerStaticallyUndefinedArgument(lowerer, optsNode);
  if (undefinedOptions !== null) {
    if (isSafeToDiscard(undefinedOptions)) return plain();
    // The descriptor binds first, then the options' effects, then the stat.
    const fdLocal = lowerer.declareHiddenLocal("%fstatFd", F64);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: fdLocal.id, init: fd, loc: fd.loc },
        { kind: "exprStmt", expr: undefinedOptions, loc: undefinedOptions.loc },
      ],
      result: {
        kind: "libCall",
        fn: "fs.fstatSync",
        args: [varRef(fdLocal.id, F64, loc)],
        type: plain().type,
        loc,
      },
      type: plain().type,
      loc,
    };
  }
  if (!ts.isObjectLiteralExpression(optsNode)) {
    // A stored record the checker pinned (`const fstatOptions = { bigint:
    // true } as const`): the member table is static. Every other value is
    // read at the call.
    const opts = lowerer.lowerExpr(optsNode);
    const shape = opts.type.kind === "record" ? lowerer.shapes.get(opts.type.shapeId) : undefined;
    const fields = shape && !shape.tuple && !shape.indexValue ? shape.fields : undefined;
    const pinned =
      fields &&
      fields.every((f) => f.name === "bigint") &&
      fields.length === 1 &&
      fields[0]!.type.kind === "bool"
        ? recordBoolLiteral(lowerer, optsNode, "bigint")
        : null;
    if (pinned === null) return dynamicCall(lowerer.lowerExprExpecting(fdNode, DYN), opts);
    const repr = pinned === "true" ? "bigint" : "number";
    if (representation !== null && repr !== representation) {
      lowerer.noLowering(
        `${spelling} with bigint: ${repr === "bigint"} where the result is not ${repr === "bigint" ? "BigIntStats" : "Stats"}`,
        optsNode,
        "pass bigint: true to receive BigIntStats, or omit it to receive Stats",
      );
    }
    // Node evaluates the descriptor argument first, then the options
    // expression; only the record's type was read, so its own effects run
    // before the stat.
    if (isSafeToDiscard(opts)) return plain(repr);
    const fdLocal = lowerer.declareHiddenLocal("%fstatFd", F64);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: fdLocal.id, init: fd, loc: fd.loc },
        { kind: "exprStmt", expr: opts, loc: opts.loc },
      ],
      result: plain(repr, varRef(fdLocal.id, F64, loc)),
      type: plain(repr).type,
      loc,
    };
  }
  for (const p of optsNode.properties.nodes) {
    const m = optionMember(p);
    // A member the table cannot enumerate (a getter, a method, a computed
    // key, a spread) and a bigint value only the runtime knows both take
    // the run-time ladder, which reads bigint off the object.
    if (!m) return dynamicOptions();
    if (m.name === "bigint" && statBoolLiteral(lowerer, m.value) === null) return dynamicOptions();
  }
  const effects: IrExpr[] = [];
  for (const p of optsNode.properties.nodes) {
    const m = optionMember(p);
    if (!m) {
      lowerer.noLowering(
        `${spelling} with this options shape`,
        p,
        "spreads and computed keys have no lowering — write each member inline",
      );
    }
    if (m.name === "bigint") {
      const effect = checkStatBigintOption(lowerer, m.value, spelling, representation);
      if (effect !== null) effects.push(effect);
    } else {
      fenceOrDropOptionKey(
        lowerer,
        p,
        m.name,
        spelling,
        FS_FSTAT_DOCUMENTED_OPTIONS,
        "bigint is the supported option",
      );
    }
  }
  if (effects.length === 0) return plain();
  // The descriptor binds first, then the bigint member's effect, then the stat.
  const fdLocal = lowerer.declareHiddenLocal("%fstatFd", F64);
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: fdLocal.id, init: fd, loc: fd.loc },
      ...effects.map((expr): IrStmt => ({ kind: "exprStmt", expr, loc: expr.loc })),
    ],
    result: {
      kind: "libCall",
      fn: "fs.fstatSync",
      args: [varRef(fdLocal.id, F64, loc)],
      type: plain().type,
      loc,
    },
    type: plain().type,
    loc,
  };
}

/** The `d.is*()` probes on a Dirent-typed receiver: one read of the hidden
 * %dtype field compared against libuv's UV_DIRENT code. */
export function lowerDirentMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const recvSym = lowerer.typeOf(access.expression).getSymbol();
  if (recvSym === undefined || ts.symbolName(recvSym) !== "Dirent") return null;
  const receiver = lowerer.lowerExpr(access.expression);
  if (receiver.type.kind !== "record") return null;
  const shape = lowerer.shapes.get(receiver.type.shapeId);
  if (!shape?.fields.some((f) => f.name === "%dtype")) return null;
  const name = access.name.text;
  const loc = locOf(call);
  // libuv's UV_DIRENT encoding (scr_fs_scandir answers it).
  const code =
    name === "isFile"
      ? 1
      : name === "isDirectory"
        ? 2
        : name === "isSymbolicLink"
          ? 3
          : name === "isFIFO"
            ? 4
            : name === "isSocket"
              ? 5
              : name === "isCharacterDevice"
                ? 6
                : name === "isBlockDevice"
                  ? 7
                  : -1;
  if (code < 0) {
    lowerer.noLowering(
      `Dirent.${name}`,
      call,
      "name, parentPath, and the seven entry-type probes are the supported Dirent members",
      lowerer.checker.getSymbolAtLocation(access.name),
    );
  }
  if (call.arguments.nodes.length !== 0) lowerer.noLowering(`Dirent.${name} with arguments`, call);
  const dtype: IrExpr = {
    kind: "recordGet",
    obj: receiver,
    shapeId: receiver.type.shapeId,
    field: "%dtype",
    type: F64,
    loc,
  };
  return {
    kind: "bin",
    op: "===",
    left: dtype,
    right: { kind: "numLit", value: code, type: F64, loc },
    type: BOOL,
    loc,
  };
}

/** `fs.openAsBlob(path[, options])`: Node's Blob over a file's bytes. The
 * runtime opens and fstats the file when the call is made (its errors
 * throw then, as Node's do) and reads the bytes per read, so a file that
 * changed after the call rejects the read with NotReadableError. The path
 * and the options record cross as dyn values for the runtime's Node-order
 * checks; the result is a promise of the Blob. */
export function lowerFsOpenAsBlobCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
): IrExpr {
  const nodes = expr.arguments.nodes;
  if (nodes.length < 1 || nodes.length > 2 || nodes.some(ts.isSpreadElement)) {
    lowerer.noLowering(
      `fs.openAsBlob with ${nodes.length} arguments`,
      expr,
      "the call is fs.openAsBlob(path[, options])",
    );
  }
  const toDyn = (node: ts.Expression): IrExpr => {
    const raw = lowerer.lowerExpr(node);
    if (raw.type.kind === "dyn") return raw;
    if (raw.kind === "unitLit" || lowerer.dynConvertible(raw.type)) {
      return { kind: "dynFrom", value: raw, type: DYN, loc };
    }
    lowerer.noLowering(
      `fs.openAsBlob with a '${lowerer.fmt(raw.type)}' argument`,
      node,
      "the path is a string, Buffer or file: URL and the options are a plain object",
    );
    return raw;
  };
  const args: IrExpr[] = [toDyn(nodes[0]!)];
  args.push(nodes[1] !== undefined ? toDyn(nodes[1]) : dynUndefinedExpr(loc));
  return { kind: "libCall", fn: "fs.openAsBlob", args, type: { kind: "promise", inner: DYN }, loc };
}

/** True when `expr` names the fs module's Stats class: `fs.Stats`, a named
 * import of it, or a `const` alias of either. */
export function isFsStatsRef(lowerer: Lowerer, expr: ts.Expression): boolean {
  return builtinClassRefOf(lowerer, expr)?.kind === "stats";
}

/** `new fs.Stats(dev, mode, nlink, uid, gid, rdev, blksize, ino, size,
 * blocks, atimeMs, mtimeMs, ctimeMs, birthtimeMs)`: Node's deprecated
 * constructor, which builds a snapshot from the numbers it is given
 * (scr_fs_stats_built). */
export function lowerFsStatsNew(
  lowerer: Lowerer,
  expr: ts.NewExpression,
  loc: SrcLoc,
): IrExpr | null {
  if (!isFsStatsRef(lowerer, expr.expression)) return null;
  const args = expr.arguments?.nodes ?? [];
  if (args.length !== 14 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering(
      `new fs.Stats with ${args.length} arguments`,
      expr,
      "the constructor is new fs.Stats(dev, mode, nlink, uid, gid, rdev, blksize, ino, size, blocks, atimeMs, mtimeMs, ctimeMs, birthtimeMs)",
    );
  }
  const nums = args.map((arg) => lowerer.coerceToExpected(lowerer.lowerExpr(arg), F64));
  return { kind: "libCall", fn: "stats.built", args: nums, type: STATS_T, loc };
}

/** `x instanceof fs.Stats`: true for a Stats snapshot and false for a
 * BigIntStats one (Node's BigIntStats is a class of its own), folded on the
 * operand's static type — a snapshot has no dynamic representation, so a
 * union with a stats arm tests its tag and every other value answers false. */
export function lowerFsStatsInstanceOf(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  loc: SrcLoc,
): IrExpr | null {
  if (!isFsStatsRef(lowerer, expr.right)) return null;
  const leftT = lowerer.mapTypeOf(lowerer.typeOf(expr.left));
  if (leftT?.kind === "stats") {
    const value = lowerer.lowerExpr(expr.left);
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: value, loc }],
      result: { kind: "boolLit", value: true, type: BOOL, loc },
      type: BOOL,
      loc,
    };
  }
  const left = lowerer.lowerExpr(expr.left);
  if (leftT?.kind === "union") {
    const def = lowerer.unions.get(leftT.unionId);
    const tag = def ? def.arms.findIndex((arm) => arm.kind === "stats") : -1;
    if (tag >= 0 && left.type.kind === "union" && left.type.unionId === leftT.unionId) {
      return {
        kind: "unionIsTag",
        unionId: leftT.unionId,
        tag,
        negated: false,
        value: left,
        type: BOOL,
        loc,
      };
    }
  }
  if (left.type.kind === "dyn") {
    return { kind: "libCall", fn: "stats.isDyn", args: [left], type: BOOL, loc };
  }
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: left, loc }],
    result: { kind: "boolLit", value: false, type: BOOL, loc },
    type: BOOL,
    loc,
  };
}
