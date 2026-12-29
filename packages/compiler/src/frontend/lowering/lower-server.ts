import { keyedHelperName } from "./stable-names.js";
import { lowerTlsCertificateCall } from "./builtins/x509.js";
import { knownBufEncoding } from "./containers/bytes.js";
import { dynUndefinedExpr, boolLit, numLit, strLit, varRef } from "../../ir/build.js";

import * as ts from "../ts7/adapter.js";
import {
  withoutParentheses,
  withoutParenthesesAsSatisfiesNonNull,
  withoutParenthesesAssertions,
  withoutParenthesesAssertionsNonNull,
} from "../outer-expressions.js";
import type { Lowerer } from "./lowerer.js";
import { ladderFenceExpr } from "./lowerer.js";
import { nullishExprUnitOf } from "./binding-analysis.js";
import { streamSidesOf } from "./lower-stream.js";
import type { FnCtx } from "./function-context.js";
import { isJsSourceFile, locOf } from "../program.js";
import {
  arrayOf,
  BOOL,
  BYTES_U8,
  canBoxFuncIntoDyn,
  canConvertToDyn,
  DYN,
  DYN_HANDLE_KINDS,
  F64,
  funcOf,
  HTTP2SESSION_T,
  HTTP2STREAM_T,
  HTTPCLIENTREQ_T,
  HTTPREQ_T,
  HTTPRES_T,
  type IrExpr,
  type IrLibFn,
  type IrLocal,
  type IrStmt,
  type IrType,
  NETSERVER_T,
  NETSOCKET_T,
  NULL_T,
  SECURECTX_T,
  STRING,
  UNDEFINED_T,
  type SrcLoc,
  sortArms,
  typeKey,
  VOID,
} from "../../ir/ir.js";
import {
  AGENT_DOCUMENTED_OPTIONS,
  HTTPS_AGENT_DOCUMENTED_OPTIONS,
  builtinFenceHintOf,
  builtinModuleFnOf,
  fenceOrDropOptionKey,
  HTTP_CLIENT_DOCUMENTED_OPTIONS,
  HTTP_SERVER_DOCUMENTED_OPTIONS,
  HTTP2_SECURE_SERVER_DOCUMENTED_OPTIONS,
  HTTPS_CLIENT_DOCUMENTED_OPTIONS,
  sideEffectFreeOptionValue,
  TLS_SERVER_DOCUMENTED_OPTIONS,
} from "./surfaces.js";
import {
  conditionalSpreadOf,
  foldedStringKeyOf,
  lowerDynObjectLiteral,
} from "./expressions/object-literals.js";
import { resultIsDiscarded } from "./call-position.js";
import { lowerCallbackArg as lowerCallbackArgShared } from "./callback-arg.js";
import { pairsSnapshotHelper } from "./pairs-snapshot.js";
import { netBoundSocketValue } from "./builtins/net-address.js";
import { sharedDynConversion } from "./expressions/narrowing.js";

const NARROW_DATA_HINT =
  "write/end take one string or one Uint8Array/Buffer value (narrow unions first)";

/** The writable numeric http.Server timeout fields. The selector is an
 * internal runtime ABI shared by the get/set libCalls (kept here beside
 * the only two construction/lowering paths that can mint the accesses). */
function httpServerTimeoutField(name: string): number | null {
  switch (name) {
    case "timeout":
      return 0;
    case "keepAliveTimeout":
      return 1;
    case "headersTimeout":
      return 2;
    case "requestTimeout":
      return 3;
    case "keepAliveTimeoutBuffer":
      return 4;
    default:
      return null;
  }
}

/** VOID-result server/socket calls are usable as statements and as concise
 * arrow bodies (`socket.on("error", () => socket.destroy())` — the shape
 * portless is made of); anything that would CONSUME the result (Node
 * returns `this`/a boolean where this surface returns void) is fenced. */
function requireStatementPosition(lowerer: Lowerer, call: ts.CallExpression, what: string): void {
  if (resultIsDiscarded(call)) return;
  lowerer.unsupported(
    "SC1090",
    call,
    `using the result of ${what} (the result is void here — call it as its own statement)`,
  );
}

/** Whether a chaining call's receiver answer is thrown away at this site.
 * A plain statement is; a concise arrow body is only when the arrow itself
 * answers void/undefined — `() => server.close(cb)` can hand the server to
 * the caller that returns it (store.run's R), and then the value is used. */
function chainingResultDiscarded(lowerer: Lowerer, call: ts.CallExpression): boolean {
  if (ts.isExpressionStatement(call.parent)) return true;
  if (!ts.isArrowFunction(call.parent)) return false;
  const arrowT = lowerer.mapTypeOf(lowerer.typeOf(call.parent));
  if (arrowT === null || arrowT.kind !== "func") return true;
  return arrowT.ret.kind === "void" || arrowT.ret.kind === "undefinedT";
}

/** The event argument of off/removeListener is read from its literal type,
 * but Node still evaluates it before the removal: `req.off(next(), cb)` runs
 * next(), and a throw there stops the call with the listener still
 * registered. The selector is lowered ahead of the removal, with the
 * receiver staged first so evaluation keeps source order (receiver, event,
 * listener). Only literal syntax is dropped from that evaluation: a binding
 * read can still be in its temporal dead zone, and Node throws the catchable
 * ReferenceError for it. */
function withEvaluatedEventSelector(
  lowerer: Lowerer,
  eventNode: ts.Expression,
  receiver: IrExpr,
  build: (receiver: IrExpr) => IrExpr,
): IrExpr {
  const literal = withoutParenthesesAsSatisfiesNonNull(eventNode);
  if (ts.isStringLiteral(literal) || ts.isNoSubstitutionTemplateLiteral(literal)) {
    return build(receiver);
  }
  const staged = lowerer.declareHiddenLocal("%offReceiver", receiver.type);
  const selector = lowerer.lowerExpr(eventNode);
  const stmts: IrStmt[] = [
    { kind: "varDecl", localId: staged.id, init: receiver, loc: receiver.loc },
  ];
  // A bare unitLit is not a valid IR expression statement (SC9001), and it
  // has no effect to keep either.
  if (selector.kind !== "unitLit") {
    stmts.push({ kind: "exprStmt", expr: selector, loc: selector.loc });
  }
  const result = build(varRef(staged.id, receiver.type, receiver.loc));
  return { kind: "seqExpr", stmts, result, type: result.type, loc: result.loc };
}

function lowerExactReusePort(lowerer: Lowerer, value: IrExpr, node: ts.Node): IrExpr {
  const loc = locOf(node);
  const falseValue = (): IrExpr => boolLit(false, loc);

  if (value.type.kind === "bool") return value;
  if (value.type.kind === "dyn") {
    return {
      kind: "dynScalarEq",
      left: value,
      right: boolLit(true, loc),
      type: BOOL,
      loc,
    };
  }

  if (value.type.kind === "union") {
    const def = lowerer.unions.get(value.type.unionId);
    const boolTag = def?.arms.findIndex((arm) => arm.kind === "bool") ?? -1;
    if (boolTag >= 0) {
      const local = lowerer.declareHiddenLocal("%listenReusePort", value.type);
      const ref = (): IrExpr => ({ kind: "varRef", localId: local.id, type: value.type, loc });
      return {
        kind: "seqExpr",
        stmts: [{ kind: "varDecl", localId: local.id, init: value, loc }],
        result: {
          kind: "ternary",
          cond: {
            kind: "unionIsTag",
            unionId: value.type.unionId,
            tag: boolTag,
            negated: false,
            value: ref(),
            type: BOOL,
            loc,
          },
          then: {
            kind: "unionNarrow",
            unionId: value.type.unionId,
            tag: boolTag,
            value: ref(),
            type: BOOL,
            loc,
          },
          else_: falseValue(),
          type: BOOL,
          loc,
        },
        type: BOOL,
        loc,
      };
    }
  }

  // Static non-boolean values cannot equal true, but their initializer may
  // have observable effects (for example, a getter-backed expression).
  // Keep that evaluation in the IR while disabling the kernel option.
  if (value.type.kind === "void") {
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: value, loc }],
      result: falseValue(),
      type: BOOL,
      loc,
    };
  }
  if (value.kind === "unitLit") return falseValue();
  const local = lowerer.declareHiddenLocal("%listenReusePort", value.type);
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: local.id, init: value, loc }],
    result: falseValue(),
    type: BOOL,
    loc,
  };
}

const isUnitType = (t: IrType): boolean =>
  t.kind === "undefinedT" || t.kind === "nullT" || t.kind === "void";

/** What a listen argument can be, read from its static type as Node's
 * normalizeArgs reads the value: a host (`typeof === 'string'`), the
 * callback (`typeof === 'function'`), a backlog (a number after the
 * port), or nothing (undefined and null). A union whose other arms are
 * undefined or null takes the role of its one value arm, decided at run
 * time. */
type ListenArgRole = "string" | "func" | "number" | "unit" | "other";

function listenArgRole(lowerer: Lowerer, node: ts.Expression): ListenArgRole {
  const t = lowerer.mapTypeOf(lowerer.typeOf(node));
  if (t === null) return "other";
  const roleOfValue = (v: IrType): ListenArgRole =>
    v.kind === "string"
      ? "string"
      : v.kind === "func"
        ? "func"
        : v.kind === "f64"
          ? "number"
          : isUnitType(v)
            ? "unit"
            : "other";
  if (t.kind !== "union") return roleOfValue(t);
  const roles = new Set(
    (lowerer.unions.get(t.unionId)?.arms ?? []).map(roleOfValue).filter((r) => r !== "unit"),
  );
  if (roles.size === 0) return "unit";
  return roles.size === 1 ? [...roles][0]! : "other";
}

/** `result` after `value`, an argument Node reads nothing from, has been
 * evaluated. */
function afterIgnoredListenArg(lowerer: Lowerer, value: IrExpr, result: IrExpr): IrExpr {
  if (value.kind === "unitLit" || value.kind === "varRef") return result;
  const loc = value.loc;
  if (value.type.kind === "void") {
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: value, loc }],
      result,
      type: result.type,
      loc,
    };
  }
  const local = lowerer.declareHiddenLocal("%listenArg", value.type);
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: local.id, init: value, loc }],
    result,
    type: result.type,
    loc,
  };
}

/** `value ?? absent` for a union-typed listen argument whose one value
 * arm is `arm` (the other arms are undefined and null), or null for a
 * union of another shape. */
function listenUnionArmOr(
  lowerer: Lowerer,
  value: IrExpr,
  arm: IrType,
  absent: IrExpr,
): IrExpr | null {
  if (value.type.kind !== "union") return null;
  const valueArms = (lowerer.unions.get(value.type.unionId)?.arms ?? []).filter(
    (a) => !isUnitType(a),
  );
  if (valueArms.length === 0) return afterIgnoredListenArg(lowerer, value, absent);
  if (valueArms.length !== 1 || valueArms[0]!.kind !== arm.kind) return null;
  return { kind: "nullish", left: value, right: absent, type: arm, loc: value.loc };
}

const LISTEN_BACKLOG_HINT =
  "the listen queue length is fixed at Node's default (511) — leave the backlog out";

/** The host of listen(port, host, ...) and of the options form's `host`.
 * Node binds the host when the value is a string (`typeof args[1] ===
 * 'string'`) and non-empty (`if (options.host)`), and every interface for
 * any other value: this answers the string, or "" (the runtime's spelling
 * of every interface) for a value that is not one. */
function listenHostOf(lowerer: Lowerer, value: IrExpr, node: ts.Node): IrExpr {
  const loc = value.loc;
  const any = (): IrExpr => strLit("", loc);
  if (value.type.kind === "string") return value;
  if (isUnitType(value.type)) return afterIgnoredListenArg(lowerer, value, any());
  const picked = listenUnionArmOr(lowerer, value, STRING, any());
  if (picked !== null) return picked;
  if (value.type.kind === "dyn" || value.type.kind === "jsval") {
    const local = lowerer.declareHiddenLocal("%listenArg", DYN);
    const ref = (): IrExpr => varRef(local.id, DYN, loc);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: local.id, init: lowerer.coerceToExpected(value, DYN), loc },
      ],
      // An untyped host: undefined and null are the absent host. Any
      // other value must be a string: Node reads a number here as the
      // backlog and rejects a non-string `options.host`, neither of which
      // has a lowering, so the checked conversion throws instead of
      // binding an address Node would not.
      result: {
        kind: "ternary",
        cond: { kind: "dynTest", test: "nullish", value: ref(), type: BOOL, loc },
        then: any(),
        else_: { kind: "dynCheck", value: ref(), type: STRING, loc },
        type: STRING,
        loc,
      },
      type: STRING,
      loc,
    };
  }
  if (value.type.kind === "f64") {
    lowerer.noLowering("listen with a backlog", node, LISTEN_BACKLOG_HINT);
  }
  lowerer.noLowering(
    `a listen host of '${lowerer.fmt(value.type)}' values`,
    node,
    "the host is a string; undefined, or no host, binds every interface",
  );
}

/** The port of a listen call: a number; undefined and null bind an unused
 * port (Node sets `options.port = 0`); a value that may also be a string
 * takes Node's validatePort at run time through `untypedPort`. Null for a
 * value that is none of these. */
function listenPortOf(
  lowerer: Lowerer,
  value: IrExpr,
  untypedPort: (value: IrExpr) => IrExpr,
): IrExpr | null {
  const loc = value.loc;
  if (value.type.kind === "f64") return value;
  if (isUnitType(value.type)) return afterIgnoredListenArg(lowerer, value, numLit(0, loc));
  if (value.type.kind === "dyn") return untypedPort(value);
  const picked = listenUnionArmOr(lowerer, value, F64, numLit(0, loc));
  if (picked !== null) return picked;
  // `string | number` (process.env.PORT || 3000): validatePort's two
  // kinds. A union with any other arm (a callback, an options record) is
  // not a port.
  if (
    value.type.kind === "union" &&
    (lowerer.unions.get(value.type.unionId)?.arms ?? []).every(
      (arm) => arm.kind === "f64" || arm.kind === "string" || isUnitType(arm),
    )
  ) {
    return untypedPort(lowerer.coerceToExpected(value, DYN));
  }
  return null;
}

/** A listen callback that may be an OPTIONAL binding — `(() => void) |
 * undefined`, portless's listenOnProxyInterface pass-through: the emitter
 * unwraps the union (the SNICallback conditional-spread pattern) and the
 * runtime takes NULL for the undefined arm. A checked-dynamic callback (a
 * JS wrapper value) adapts through the dynCheck function boundary. */
function lowerOptionalListenCallback(lowerer: Lowerer, node: ts.Expression, loc: SrcLoc): IrExpr {
  let cbV = lowerer.lowerExpr(node);
  if (cbV.type.kind === "dyn") {
    cbV = { kind: "dynCheck", value: cbV, type: funcOf([], VOID), loc };
  }
  const cbFuncOk = (t: IrType): boolean =>
    t.kind === "func" && t.params.length === 0 && t.ret.kind === "void";
  const cbOk =
    cbFuncOk(cbV.type) ||
    (cbV.type.kind === "union" &&
      (() => {
        const def = lowerer.unions.get((cbV.type as IrType & { kind: "union" }).unionId);
        return (
          !!def &&
          def.arms.length === 2 &&
          def.arms.some(cbFuncOk) &&
          def.arms.some((a) => a.kind === "undefinedT")
        );
      })());
  if (!cbOk) {
    lowerer.unsupported(
      "SC1090",
      node,
      `listen callbacks of type '${lowerer.fmt(cbV.type)}' (use () — an optional \`(() => void) | undefined\` binding also flows)`,
    );
  }
  return cbV;
}

/** The %Error param shape the error-listener slots carry. */
const ERROR_T: IrType = { kind: "object", className: "%Error" };

/** Node ignores listener/handler return values. A value-returning
 * callback rides an interned cast-and-discard adapter (the stream lane's
 * bare-expression-body discard, generalized to closure VALUES): same
 * parameters, void return, the underlying result discarded unread. */
/** `outgoingMessage.pipe(...args)`: Node evaluates every argument of the
 * call and then ignores them, so the arguments must still run (side effects,
 * throws) before the runtime answers ERR_STREAM_CANNOT_PIPE. They ride an
 * interned lifted helper whose body ignores them and makes the one runtime
 * call. */
function pipeWithArguments(
  lowerer: Lowerer,
  prefix: string,
  fn: IrLibFn,
  receiver: IrExpr,
  evaluated: readonly IrExpr[],
  loc: SrcLoc,
): IrExpr {
  const direct: IrExpr = { kind: "libCall", fn, args: [receiver], type: VOID, loc };
  if (evaluated.length === 0) return direct;
  const all = [receiver, ...evaluated];
  const key = `${prefix}:${all.map((arg) => typeKey(arg.type)).join(",")}`;
  const existing = lowerer.arrHofHelpers.get(key);
  const name = existing ?? keyedHelperName(lowerer, prefix, key);
  if (!existing) {
    lowerer.arrHofHelpers.set(key, name);
    const params = all.map((arg, i) => ({ localId: `p${i}.0`, name: `p${i}`, type: arg.type }));
    lowerer.liftedFns.push({
      name,
      params,
      returnType: VOID,
      locals: params.map((param) => ({
        id: param.localId,
        name: param.name,
        type: param.type,
        mutable: false,
      })),
      body: [
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn,
            args: [varRef(params[0]!.localId, params[0]!.type, loc)],
            type: VOID,
            loc,
          },
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "call", callee: name, args: all, type: VOID, loc };
}

export function voidizedCallback(lowerer: Lowerer, cb: IrExpr, loc: SrcLoc): IrExpr {
  if (cb.type.kind !== "func" || cb.type.ret.kind === "void") return cb;
  const fromT = cb.type;
  const toT = funcOf([...fromT.params], VOID);
  const key = `server.voidcb:${typeKey(fromT)}`;
  const existing = lowerer.arrHofHelpers.get(key);
  const name = existing ?? keyedHelperName(lowerer, "%server.voidcb", key);
  if (!existing) {
    lowerer.arrHofHelpers.set(key, name);
    const impl = `${name}.impl`;
    const params = fromT.params.map((p, i) => ({ localId: `p${i}.0`, name: `p${i}`, type: p }));
    lowerer.liftedFns.push({
      name: impl,
      params,
      returnType: VOID,
      captures: [{ localId: "f.0", name: "f", type: fromT }],
      locals: [
        { id: "f.0", name: "f", type: fromT, mutable: false, boxed: true },
        ...params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
      ],
      body: [
        {
          kind: "exprStmt",
          expr: {
            kind: "callValue",
            callee: { kind: "varRef", localId: "f.0", type: fromT, loc },
            args: params.map((p): IrExpr => ({
              kind: "varRef",
              localId: p.localId,
              type: p.type,
              loc,
            })),
            type: fromT.ret,
            loc,
          },
          loc,
        },
      ],
      loc,
    });
    lowerer.liftedFns.push({
      name,
      params: [{ localId: "f.0", name: "f", type: fromT }],
      returnType: toT,
      locals: [{ id: "f.0", name: "f", type: fromT, mutable: false, boxed: true }],
      body: [
        {
          kind: "return",
          value: { kind: "closure", fnName: impl, captures: ["f.0"], type: toT, adapts: true, loc },
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "call", callee: name, args: [cb], type: toT, loc };
}

/** A socket or server listener with parameters that the runtime calls
 * through the checked-dynamic boundary (close(hadError), write's
 * cb(err), 'drop', getConnections): a dyn function value as is, or a
 * typed function boxed with per-argument checks. */
function lowerSocketDynListener(lowerer: Lowerer, node: ts.Expression, what: string): IrExpr {
  const cb = lowerer.lowerExpr(node);
  if (cb.type.kind === "dyn") return cb;
  if (
    cb.type.kind === "func" &&
    canBoxFuncIntoDyn(
      cb.type,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  ) {
    return { kind: "dynFrom", value: cb, type: DYN, loc: locOf(node) };
  }
  lowerer.noLowering(
    `${what} that cannot cross the checked-dynamic boundary`,
    node,
    "the callback's parameters and return value must have checked-dynamic conversions",
  );
}

/** A registration/side-effect libCall re-shaped to answer its RECEIVER —
 * Node's `return this` chaining (server.listen(...), res.writeHead(...)):
 * an interned helper runs the void call and returns its first argument.
 * `prefix` calls (the writeHead statusMessage form's resStatusMsgSet)
 * run first, sharing the same parameter refs. */
function receiverReturningCall(
  lowerer: Lowerer,
  fn: IrLibFn,
  callArgs: IrExpr[],
  recvT: IrType,
  loc: SrcLoc,
  opts?: {
    prefix?: { fn: IrLibFn; argIndices: number[] };
    /** The main libCall's parameter indices (default: all, in order) —
     * the writeHead statusMessage form's msg slot feeds only the prefix. */
    mainArgIndices?: number[];
  },
): IrExpr {
  const key = `server.recvret:${fn}:${opts?.prefix?.fn ?? ""}:${(opts?.mainArgIndices ?? []).join(".")}:${callArgs.map((a) => typeKey(a.type)).join(",")}`;
  const existing = lowerer.arrHofHelpers.get(key);
  const name = existing ?? keyedHelperName(lowerer, "%server.recvret", key);
  if (!existing) {
    lowerer.arrHofHelpers.set(key, name);
    const params = callArgs.map((a, i) => ({ localId: `p${i}.0`, name: `p${i}`, type: a.type }));
    const body: IrStmt[] = [];
    if (opts?.prefix) {
      body.push({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: opts.prefix.fn,
          args: opts.prefix.argIndices.map((i) => varRef(params[i]!.localId, params[i]!.type, loc)),
          type: VOID,
          loc,
        },
        loc,
      });
    }
    const mainIdx = opts?.mainArgIndices ?? params.map((_, i) => i);
    body.push({
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn,
        args: mainIdx.map((i) => varRef(params[i]!.localId, params[i]!.type, loc)),
        type: VOID,
        loc,
      },
      loc,
    });
    body.push({ kind: "return", value: varRef(params[0]!.localId, params[0]!.type, loc), loc });
    lowerer.liftedFns.push({
      name,
      params,
      returnType: recvT,
      locals: params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
      body,
      loc,
    });
  }
  return { kind: "call", callee: name, args: callArgs, type: recvT, loc };
}

/** Lowers a listener/callback argument, pinning the exact closure shape:
 * at most `maxParams` parameters and (when present) the parameter's IR
 * kind must satisfy `paramOk`. A value-returning closure adapts through
 * the cast-and-discard helper (Node ignores listener results). When
 * `dynTuple` is given (the event's payload types, every one
 * dyn-convertible) a CHECKED-DYNAMIC callback — a JS wrapper value like
 * test/common's mustCall result — adapts through the dynCheck function
 * boundary instead of fencing; handle-carrying events pass no tuple and
 * keep their fences. Returns the lowered closure and its param count. */
function lowerCallbackArg(
  lowerer: Lowerer,
  node: ts.Expression,
  what: string,
  maxParams: number,
  paramOk: (p: IrExpr["type"], index: number) => boolean,
  paramHint: string,
  dynTuple?: readonly IrType[],
): { cb: IrExpr; nparams: number } {
  return lowerCallbackArgShared(lowerer, node, what, maxParams, paramOk, paramHint, {
    ...(dynTuple !== undefined ? { dynTuple } : {}),
    adapt: (cb) => voidizedCallback(lowerer, cb, locOf(node)),
  });
}
/** Lowers a handle-kind method receiver. The checker's control flow can
 * narrow an untyped binding to the handle class (`let server; server =
 * createServer(...)` — the keep-alive shape) so the STATIC lowering
 * claims the call while the binding's IR type is dyn: the receiver then
 * rides a dynCheck unwrap (a tag-checked reference extraction, identity
 * preserved — DYN_HANDLE_KINDS) onto the same entry points. */
/** True iff `t` is the {address: string, family: string, port: number}
 * record — server.address()'s materialized shape (lower-dgram's
 * AddressInfo check, another receiver). */
function isAddressInfoRecord(lowerer: Lowerer, t: IrType): boolean {
  if (t.kind !== "record") return false;
  const shape = lowerer.shapes.get(t.shapeId);
  if (!shape || shape.tuple || shape.indexValue || shape.fields.length !== 3) return false;
  const want: [string, string][] = [
    ["address", "string"],
    ["family", "string"],
    ["port", "f64"],
  ];
  return shape.fields.every((f, i) => f.name === want[i]![0] && f.type.kind === want[i]![1]);
}

function coerceToHandle(lowerer: Lowerer, node: ts.Expression, want: IrType): IrExpr {
  const recv = lowerer.lowerExpr(node);
  if (recv.type.kind === "dyn" && DYN_HANDLE_KINDS.has(want.kind)) {
    return { kind: "dynCheck", value: recv, type: want, loc: locOf(node) };
  }
  return recv;
}

/** Statements that build a header record `out` (a pre-declared local of
 * the pure-index record `shapeId`) from a flat [name, value, ...] pairs
 * local: every value wraps at the slot's string arm, and — when
 * `statusLocal` is given — the ":status" key is overwritten with the f64
 * arm (the response record's numeric :status, the byte-exact assert
 * target). `set-cookie` takes the string[] arm with every value the pairs
 * hold for it, as Node's headers object does. Mirrors
 * headersSnapshotHelper's loop, sourced from a pairs array instead of
 * reqHeaderPairs. Null when the shape is not a pure-index record whose
 * slot has the string and string[] arms. */
function h2HeaderRecordStmts(
  lowerer: Lowerer,
  shapeId: string,
  pairsLocal: string,
  outLocal: string,
  statusLocal: string | null,
  loc: SrcLoc,
): IrStmt[] | null {
  const shape = lowerer.shapes.get(shapeId);
  if (!shape || shape.tuple || shape.fields.length > 0 || !shape.indexValue) return null;
  const iv = shape.indexValue;
  if (iv.kind !== "union") return null;
  const strTag = lowerer.armTag(iv.unionId, STRING);
  if (strTag < 0) return null;
  // set-cookie is an array of every field in Node, also when there is one;
  // a record whose slot has no string[] arm cannot hold it.
  const listTag = lowerer.armTag(iv.unionId, arrayOf(STRING));
  if (listTag < 0) return null;
  const recT: IrType = { kind: "record", shapeId };
  const pairsT = arrayOf(STRING);

  const pairAt = (offset: number): IrExpr => ({
    kind: "arrayGet",
    arr: varRef(pairsLocal, pairsT, loc),
    index:
      offset === 0
        ? varRef("i.0", F64, loc)
        : {
            kind: "bin",
            op: "+",
            left: varRef("i.0", F64, loc),
            right: numLit(offset, loc),
            type: F64,
            loc,
          },
    type: STRING,
    loc,
  });
  const stmts: IrStmt[] = [
    {
      kind: "varDecl",
      localId: outLocal,
      init: { kind: "recordLit", fields: [], type: recT, loc },
      loc,
    },
    {
      kind: "for",
      init: { kind: "varDecl", localId: "i.0", init: numLit(0, loc), loc },
      cond: {
        kind: "bin",
        op: "<",
        left: varRef("i.0", F64, loc),
        right: {
          kind: "arrIntrinsic",
          method: "length",
          receiver: varRef(pairsLocal, pairsT, loc),
          args: [],
          type: F64,
          loc,
        },
        type: BOOL,
        loc,
      },
      update: {
        kind: "assign",
        localId: "i.0",
        value: {
          kind: "bin",
          op: "+",
          left: varRef("i.0", F64, loc),
          right: numLit(2, loc),
          type: F64,
          loc,
        },
        loc,
      },
      body: [
        {
          kind: "if",
          cond: {
            kind: "strEq",
            negated: false,
            left: pairAt(0),
            right: { kind: "strLit", value: "set-cookie", type: STRING, loc },
            type: BOOL,
            loc,
          },
          then: [
            {
              kind: "recordKeySet",
              obj: varRef(outLocal, recT, loc),
              shapeId,
              key: pairAt(0),
              value: {
                kind: "unionWrap",
                unionId: iv.unionId,
                tag: listTag,
                value: {
                  kind: "libCall",
                  fn: "http2.pairsValues",
                  args: [varRef(pairsLocal, pairsT, loc), pairAt(0)],
                  type: arrayOf(STRING),
                  loc,
                },
                type: iv,
                loc,
              },
              loc,
            },
            { kind: "continue", loc },
          ],
          else_: null,
          loc,
        },
        {
          kind: "recordKeySet",
          obj: varRef(outLocal, recT, loc),
          shapeId,
          key: pairAt(0),
          value: {
            kind: "unionWrap",
            unionId: iv.unionId,
            tag: strTag,
            value: pairAt(1),
            type: iv,
            loc,
          },
          loc,
        },
      ],
      loc,
    },
  ];
  if (statusLocal !== null) {
    const f64Tag = lowerer.armTag(iv.unionId, F64);
    if (f64Tag < 0) return null;
    stmts.push({
      kind: "recordKeySet",
      obj: varRef(outLocal, recT, loc),
      shapeId,
      key: { kind: "strLit", value: ":status", type: STRING, loc },
      value: {
        kind: "unionWrap",
        unionId: iv.unionId,
        tag: f64Tag,
        value: varRef(statusLocal, F64, loc),
        type: iv,
        loc,
      },
      loc,
    });
  }
  return stmts;
}

/** The record shapeId of a callback parameter that must be the canonical
 * header record (a pure-index string-armed record). Null when the param
 * is absent or not such a record. */
function headerParamShapeId(cbT: IrType, idx: number): string | null {
  if (cbT.kind !== "func") return null;
  const p = cbT.params[idx];
  if (!p || p.kind !== "record") return null;
  return p.shapeId;
}

/** Adapts a user 'stream'/'response' listener to the runtime thunk ABI,
 * building the header record from the pairs the runtime hands over. The
 * runtime ABI's leading param is the STREAM handle (kind === handleKind,
 * or absent for 'response'); a trailing f64 status feeds the record's
 * :status when `withStatus`. Returns the adapter closure (VOID-returning,
 * runtime ABI) to pass into the libCall. */
/** The canonical header record type — a pure-index record over the
 * header slot `f64 | string | string[] | undefined` (type-mapper.ts's
 * HEADER-FAMILY canonicalization, rebuilt here for dyn-callback headers
 * with no static param type to read the shape from). */
function canonicalHeaderRecord(lowerer: Lowerer): { type: IrType; shapeId: string } {
  const arms = [F64, STRING, arrayOf(STRING), UNDEFINED_T];
  sortArms(arms);
  const slot: IrType = { kind: "union", unionId: lowerer.unions.intern(arms) };
  const shapeId = lowerer.shapes.intern([], false, slot, []);
  return { type: { kind: "record", shapeId }, shapeId };
}

function h2HeadersCallbackAdapter(
  lowerer: Lowerer,
  node: ts.Expression,
  what: string,
  handleKind: "http2Stream" | null,
  withStatus: boolean,
  loc: SrcLoc,
): IrExpr {
  let cb = lowerer.lowerExpr(node);
  const maxParams = (handleKind ? 1 : 0) + 1 /* headers */ + 1; /* flags */
  // A checked-dynamic listener (test/common's mustCall wrapper — a dyn
  // value or an arguments-reading rest function of dyn params): wrap it
  // in a dynCheck to the CANONICAL event signature, then build the header
  // record and invoke through that typed boundary (handles box by
  // reference, the record boxes to a dyn object — the net server-callbacks
  // precedent). The synthesized record IS the shape the adapter builds.
  const handleT = handleKind === "http2Stream" ? HTTP2STREAM_T : null;
  const isDynCb =
    cb.type.kind === "dyn" ||
    (cb.type.kind === "func" &&
      (cb.type.rest === true || cb.type.params.every((p) => p.kind === "dyn")) &&
      canBoxFuncIntoDyn(
        cb.type,
        (id) => lowerer.shapes.get(id),
        (id) => lowerer.unions.get(id),
      ));
  if (isDynCb) {
    const rec = canonicalHeaderRecord(lowerer);
    const tuple: IrType[] = [];
    if (handleT) tuple.push(handleT);
    tuple.push(rec.type);
    tuple.push(F64);
    const toT = funcOf(tuple, VOID);
    const boxed: IrExpr =
      cb.type.kind === "dyn" ? cb : { kind: "dynFrom", value: cb, type: DYN, loc };
    cb = { kind: "dynCheck", value: boxed, type: toT, loc };
  }
  if (cb.type.kind !== "func" || cb.type.ret.kind !== "void" || cb.type.params.length > maxParams) {
    lowerer.unsupported(
      "SC1090",
      node,
      `${what} with more than ${maxParams} parameters or returning a value`,
    );
  }
  const fromT = cb.type;
  const headersIdx = handleT ? 1 : 0;
  const shapeId = fromT.params.length > headersIdx ? headerParamShapeId(fromT, headersIdx) : null;
  if (fromT.params.length > headersIdx && shapeId === null) {
    lowerer.unsupported(
      "SC1090",
      node,
      `${what} whose headers parameter is not a header record (type it IncomingHttpHeaders)`,
    );
  }
  // Runtime ABI params, in order.
  const abiParams: { localId: string; name: string; type: IrType }[] = [];
  if (handleT) abiParams.push({ localId: "h.0", name: "h", type: handleT });
  abiParams.push({ localId: "ps.0", name: "ps", type: arrayOf(STRING) });
  if (withStatus) abiParams.push({ localId: "st.0", name: "st", type: F64 });
  abiParams.push({ localId: "fl.0", name: "fl", type: F64 });
  const toT = funcOf(
    abiParams.map((p) => p.type),
    VOID,
  );
  const key = `h2.hdrcb:${handleKind}:${withStatus}:${typeKey(fromT)}:${shapeId ?? ""}`;
  const existing = lowerer.arrHofHelpers.get(key);
  const name = existing ?? keyedHelperName(lowerer, "%h2.hdrcb", key);
  if (!existing) {
    lowerer.arrHofHelpers.set(key, name);
    const impl = `${name}.impl`;
    const locals: import("../../ir/ir.js").IrLocal[] = [
      { id: "f.0", name: "f", type: fromT, mutable: false, boxed: true },
      ...abiParams.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
    ];
    const body: IrStmt[] = [];
    let recordRef: IrExpr | null = null;
    if (shapeId !== null) {
      locals.push({ id: "out.0", name: "out", type: { kind: "record", shapeId }, mutable: false });
      locals.push({ id: "i.0", name: "i", type: F64, mutable: true });
      const stmts = h2HeaderRecordStmts(
        lowerer,
        shapeId,
        "ps.0",
        "out.0",
        withStatus ? "st.0" : null,
        loc,
      );
      if (stmts === null)
        lowerer.unsupported(
          "SC1090",
          node,
          `${what} whose headers parameter is not a supported header record`,
        );
      body.push(...stmts!);
      recordRef = varRef("out.0", { kind: "record", shapeId }, loc);
    }
    // Assemble the user-call arguments in the user's declared order.
    const callArgs: IrExpr[] = [];
    const push = (e: IrExpr) => {
      if (callArgs.length < fromT.params.length) callArgs.push(e);
    };
    if (handleT) push(varRef("h.0", handleT, loc));
    if (recordRef) push(recordRef);
    else if (fromT.params.length > headersIdx) push(varRef("ps.0", arrayOf(STRING), loc));
    push(varRef("fl.0", F64, loc));
    body.push({
      kind: "exprStmt",
      expr: {
        kind: "callValue",
        callee: varRef("f.0", fromT, loc),
        args: callArgs.slice(0, fromT.params.length),
        type: fromT.ret,
        loc,
      },
      loc,
    });
    lowerer.liftedFns.push({
      name: impl,
      params: abiParams,
      returnType: VOID,
      captures: [{ localId: "f.0", name: "f", type: fromT }],
      locals,
      body,
      loc,
    });
    lowerer.liftedFns.push({
      name,
      params: [{ localId: "f.0", name: "f", type: fromT }],
      returnType: toT,
      locals: [{ id: "f.0", name: "f", type: fromT, mutable: false, boxed: true }],
      body: [
        {
          kind: "return",
          value: { kind: "closure", fnName: impl, captures: ["f.0"], type: toT, loc },
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "call", callee: name, args: [cb], type: toT, loc };
}

/** Builds the flat [name, value, ...] pairs array from an OutgoingHttp
 * Headers argument (an object literal with literal/pseudo keys, or a
 * header Record). Reuses lowerClientHeadersOption's shape. */
function lowerH2HeadersArg(
  lowerer: Lowerer,
  node: ts.Expression,
): { pairs: IrExpr; sensitive: IrExpr; given: boolean } {
  const loc = locOf(node);
  const sensitive: { value: IrExpr | null } = { value: null };
  const pairs = lowerClientHeadersOption(lowerer, node, false, sensitive);
  return {
    pairs,
    sensitive: sensitive.value ?? h2EmptySensitiveArg(loc),
    given: sensitive.value !== null,
  };
}

function h2NoHeaders(loc: SrcLoc): { pairs: IrExpr; sensitive: IrExpr; given: boolean } {
  return { pairs: h2EmptySensitiveArg(loc), sensitive: h2EmptySensitiveArg(loc), given: false };
}

function h2EmptySensitiveArg(loc: SrcLoc): IrExpr {
  return { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc };
}

function isH2SensitiveRead(lowerer: Lowerer, expr: ts.Expression): boolean {
  let value = expr;
  for (let hop = 0; hop < 8; hop++) {
    value = withoutParenthesesAssertionsNonNull(value);
    if (ts.isPropertyAccessExpression(value) && !value.questionDotToken) {
      if (value.name.text !== "sensitiveHeaders") return false;
      const bi = lowerer.builtinMemberOf(value);
      return bi !== null && bi.module === "http2" && bi.member === "sensitiveHeaders";
    }
    if (!ts.isIdentifier(value)) return false;
    const imported = lowerer.builtinImportOf(value);
    if (imported !== null) {
      return imported.module === "http2" && imported.member === "sensitiveHeaders";
    }
    const symbol = lowerer.checker.getSymbolAtLocation(value);
    const decl = symbol?.declarations?.[0];
    if (
      decl === undefined ||
      !ts.isVariableDeclaration(decl) ||
      decl.initializer === undefined ||
      (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) === 0
    )
      return false;
    value = decl.initializer;
  }
  return false;
}

function h2SensitiveEntry(
  lowerer: Lowerer,
  prop: ts.ObjectLiteralElementLike,
): { key: ts.Expression; value: ts.Expression } | null {
  if (!ts.isPropertyAssignment(prop) || !ts.isComputedPropertyName(prop.name)) return null;
  if (!isH2SensitiveRead(lowerer, prop.name.expression)) return null;
  let value = prop.initializer;
  while (ts.isAsExpression(value) || ts.isSatisfiesExpression(value)) value = value.expression;
  return { key: prop.name.expression, value };
}

/** The STATICALLY-KNOWN key text of a header-object property: literal
 * identifier/string keys, plus COMPUTED keys that are a bare identifier
 * of string-literal type — `[PORTLESS_HEADER]: "1"` over a module const
 * (the portless proxy shape) is as static as spelling the name out, and
 * an identifier read has no side effects to drop. Null for genuinely
 * dynamic keys (the caller fences). */
function staticHeaderKeyOf(lowerer: Lowerer, prop: ts.PropertyAssignment): string | null {
  if (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) return prop.name.text;
  if (ts.isComputedPropertyName(prop.name) && ts.isIdentifier(prop.name.expression)) {
    const t = lowerer.typeOf(prop.name.expression);
    if (t.isStringLiteralType()) return t.value;
  }
  return null;
}

/** The header pairs an object literal or a `Record<string, string>` value
 * holds — the informational-response argument shape (writeEarlyHints,
 * writeInformation). */
function h2HeaderPairsArg(lowerer: Lowerer, node: ts.Expression, what: string): IrExpr {
  const loc = locOf(node);
  if (ts.isObjectLiteralExpression(node)) {
    const elems: IrExpr[] = [];
    for (const prop of node.properties.nodes) {
      const key = ts.isPropertyAssignment(prop) ? staticHeaderKeyOf(lowerer, prop) : null;
      if (!ts.isPropertyAssignment(prop) || key === null) {
        lowerer.noLowering(
          `${what} with dynamic keys, spreads, or shorthand entries`,
          prop,
          "use literal header keys and string values",
        );
      }
      const value = lowerer.lowerExpr(prop.initializer);
      if (value.type.kind !== "string") {
        lowerer.noLowering(
          `${what} of type '${lowerer.fmt(value.type)}'`,
          prop.initializer,
          "header values must be strings here",
        );
      }
      elems.push({ kind: "strLit", value: key, type: STRING, loc }, value);
    }
    return { kind: "arrayLit", elems, type: arrayOf(STRING), loc };
  }
  const value = lowerer.lowerExpr(node);
  if (value.type.kind !== "record") {
    lowerer.noLowering(
      `${what} of '${lowerer.fmt(value.type)}'`,
      node,
      "pass an object literal or a Record<string, string>",
    );
  }
  const helper = lowerer.envToPairsHelper(value.type.shapeId, loc);
  if (helper === null) {
    lowerer.noLowering(`${what} values`, node, "use a Record<string, string> with string values");
  }
  return { kind: "call", callee: helper, args: [value], type: arrayOf(STRING), loc };
}

/** Module-function calls on net import bindings: createServer(handler?),
 * connect/createConnection(port[, host][, cb]). Null for other modules
 * (the caller falls through to the ordinary builtin tables); every net
 * member lands here — unlowered ones fence with their module-qualified
 * name. */
/** net.connect / net.createConnection's argument dispatch — Node's
 * normalizeArgs ladder over the typed, literal-options, Unix-path and
 * checked-dynamic lanes. Also the Agent's createConnection rewrite: Node's
 * default dialer IS net.createConnection, and a compiled program cannot
 * install an Agent override (subclassing is refused, an instance assignment
 * hits the Agent setter's fence), so the two calls lower identically. If
 * Agent hook overrides ever become reachable, this must become the
 * instance-dispatching libCall so an override wins. */
export function lowerNetConnectCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  member: string,
  loc: SrcLoc,
): IrExpr {
  const args = expr.arguments.nodes;
  // A JavaScript call site reads its arguments at run time: Node's
  // normalizeArgs and Socket.prototype.connect ladder walk the values
  // (the checked-dynamic lane), so a port, host, path, options bag, or
  // callback whose shape only the run time knows behaves as Node does.
  // An options literal that spells out a `lookup` keeps the typed lookup
  // lane, which calls the program's resolver through a compiler-emitted
  // thunk and dials its answers.
  if (isJsSourceFile(ts.getSourceFileOfNode(expr))) {
    if (args.length >= 1 && ts.isObjectLiteralExpression(args[0]!)) {
      const props = (args[0] as ts.ObjectLiteralExpression).properties.nodes;
      const plainKey = (p: ts.Node): string | null =>
        (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
        (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
          ? p.name.text
          : null;
      const typedLookup =
        props.some((p) => plainKey(p) === "lookup") &&
        props.some(
          (p) =>
            plainKey(p) === "autoSelectFamily" &&
            ts.isPropertyAssignment(p) &&
            p.initializer.kind === ts.SyntaxKind.TrueKeyword,
        ) &&
        props.some((p) => {
          if (plainKey(p) !== "port") return false;
          const value = ts.isPropertyAssignment(p)
            ? p.initializer
            : ((p as ts.ShorthandPropertyAssignment).name as ts.Expression);
          return lowerer.mapTypeOf(lowerer.typeOf(value))?.kind === "f64";
        });
      if (typedLookup) return lowerNetConnectOptions(lowerer, expr, member, loc);
    }
    // A first argument the checker calls a string is Node's path-or-port
    // form even in a JavaScript source: the runtime decides which one the
    // string is (isPipeName), exactly like the typed lane.
    // Only a lone string, or a string followed by the connect listener,
    // is the path-or-port form of the typed lane; a host (or any other
    // second argument) is Node's (port, host[, listener]) shape, which the
    // checked-dynamic ladder reads — including a numeric-string port.
    if (
      args.length >= 1 &&
      args.length <= 2 &&
      lowerer.mapTypeOf(lowerer.typeOf(args[0]!))?.kind === "string" &&
      (args.length === 1 || lowerer.mapTypeOf(lowerer.typeOf(args[1]!))?.kind === "func")
    ) {
      return lowerNetConnectPath(lowerer, expr, member, lowerer.lowerExpr(args[0]!), true, args[1]);
    }
    return lowerNetConnectDyn(lowerer, expr, member, args, loc);
  }
  // The options-object form — connect({ port, host?, autoSelectFamily?,
  // lookup? }): portless's createLoopbackConnection. A `lookup` function
  // OVERRIDES resolution: the runtime invokes it as Node does —
  // lookup(hostname, options, callback) with callback(err, addresses)
  // — and dials the answered addresses IN ORDER, each connect failure
  // trying the next (the fixed-list autoSelectFamily behavior;
  // autoSelectFamily must be the literal `true` alongside it, portless's
  // spelling — without it Node would dial only the first address). The
  // no-lookup form is connect(port, host) with the option spellings.
  if (args.length >= 1 && ts.isObjectLiteralExpression(args[0]!)) {
    return lowerNetConnectOptions(lowerer, expr, member, loc);
  }
  // A first argument whose shape only the run time can read — a dynamic
  // value, a record that may be the options, a union, or a checker
  // `any`: Node's normalizeArgs reads it (the checked-dynamic lane).
  const firstT = args.length > 0 ? lowerer.mapTypeOf(lowerer.typeOf(args[0]!)) : null;
  if (
    args.length === 0 ||
    firstT === null ||
    firstT.kind === "dyn" ||
    firstT.kind === "jsval" ||
    firstT.kind === "record" ||
    firstT.kind === "union" ||
    (lowerer.typeOf(args[0]!).flags & ts.TypeFlags.Any) !== 0
  ) {
    return lowerNetConnectDyn(lowerer, expr, member, args, loc);
  }
  if (args.length > 3) {
    lowerer.noLowering(
      `${member} with ${args.length} arguments`,
      expr,
      `the supported form is ${member}(port, host?, connectListener?)`,
    );
  }
  // connect(path[, connectListener]): a string first argument names a
  // Unix socket, or a localhost port when it reads as a non-negative
  // number (Node's isPipeName, decided at run time).
  if (firstT.kind === "string") {
    return lowerNetConnectPath(lowerer, expr, member, lowerer.lowerExpr(args[0]!), true, args[1]);
  }
  const port = lowerer.lowerExprExpecting(args[0]!, F64);
  // The optional middle host: a 2-arg call's second argument is the
  // host when string-typed, the connect listener when func-typed.
  let hostNode: ts.Expression | undefined;
  let cbNode: ts.Expression | undefined;
  if (args.length === 2) {
    if (lowerer.mapTypeOf(lowerer.typeOf(args[1]!))?.kind === "string") hostNode = args[1];
    else cbNode = args[1];
  } else if (args.length === 3) {
    hostNode = args[1];
    cbNode = args[2];
  }
  const host: IrExpr = hostNode
    ? lowerer.lowerExprExpecting(hostNode, STRING)
    : { kind: "strLit", value: "localhost", type: STRING, loc };
  if (!cbNode) {
    return { kind: "libCall", fn: "net.connect", args: [port, host], type: NETSOCKET_T, loc };
  }
  const { cb } = lowerCallbackArg(
    lowerer,
    cbNode,
    "connect listeners",
    0,
    () => false,
    "use ()",
    [],
  );
  return { kind: "libCall", fn: "net.connectCb", args: [port, host, cb], type: NETSOCKET_T, loc };
}

export function lowerNetModuleCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  bi: { module: string; member: string },
  loc: SrcLoc,
): IrExpr | null {
  if (bi.module === "http") return lowerHttpModuleCall(lowerer, expr, bi, loc);
  if (bi.module === "https") return lowerHttpsModuleCall(lowerer, expr, bi, loc);
  if (bi.module === "tls") return lowerTlsModuleCall(lowerer, expr, bi, loc);
  if (bi.module === "http2") return lowerHttp2ModuleCall(lowerer, expr, bi, loc);
  if (bi.module !== "net") return null;
  // Members with ordinary surfaces.ts table entries (the autoselect
  // budget pair) ride the generic path — null hands the dispatch back.
  if (builtinModuleFnOf(lowerer, "net", bi.member)) return null;
  const args = expr.arguments.nodes;
  if (bi.member === "createServer") {
    if (args.length === 0) {
      return { kind: "libCall", fn: "net.createServer", args: [], type: NETSERVER_T, loc };
    }
    if (args.length === 1) {
      // createServer(options): any non-function argument is Node's options
      // argument — an object literal (including the empty `{}`), a record,
      // an annotated ServerOpts value (checked-dynamic), or null/undefined —
      // and crosses as a checked-dynamic value the runtime reads
      // allowHalfOpen, pauseOnConnect, noDelay, keepAlive,
      // keepAliveInitialDelay, highWaterMark and blockList from. A value
      // that is a function at run time is the connection listener
      // (Node's `typeof options === 'function'` rule).
      const optionsType = lowerer.mapTypeOf(lowerer.typeOf(args[0]!));
      if (optionsType === null || optionsType.kind !== "func") {
        // A provably-primitive argument (the invalid-input probes:
        // createServer('path'), createServer(0)) throws Node's
        // ERR_INVALID_ARG_TYPE on 'options' before any server exists. DYN
        // result — the checked-dynamic lane's concise arrows box it, and
        // the throw means it never materializes.
        const primitive =
          optionsType !== null &&
          (optionsType.kind === "string" ||
            optionsType.kind === "f64" ||
            optionsType.kind === "bool");
        if (primitive && isJsSourceFile(ts.getSourceFileOfNode(expr))) {
          const raw = lowerer.lowerExpr(args[0]!);
          return {
            kind: "libCall",
            fn: "error.argTypeThrow",
            args: [
              { kind: "strLit", value: "options", type: STRING, loc },
              { kind: "strLit", value: "of type object", type: STRING, loc },
              { kind: "dynFrom", value: raw, type: DYN, loc },
            ],
            type: NETSERVER_T,
            loc,
          };
        }
        const options = lowerer.coerceToExpected(lowerer.lowerExpr(args[0]!), DYN);
        return {
          kind: "libCall",
          fn: "net.createServerOpts",
          args: [options],
          type: NETSERVER_T,
          loc,
        };
      }
      const { cb } = lowerCallbackArg(
        lowerer,
        args[0]!,
        "connection handlers",
        1,
        (p) => p.kind === "netSocket",
        "use (socket) or ()",
        [NETSOCKET_T],
      );
      return { kind: "libCall", fn: "net.createServerCb", args: [cb], type: NETSERVER_T, loc };
    }
    if (args.length === 2) {
      // createServer(options, listener): the ServerOpts record plus the
      // connection handler (the two-argument form Node documents).
      const options = lowerer.coerceToExpected(lowerer.lowerExpr(args[0]!), DYN);
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "connection handlers",
        1,
        (p) => p.kind === "netSocket",
        "use (socket) or ()",
        [NETSOCKET_T],
      );
      return {
        kind: "libCall",
        fn: "net.createServerOptsCb",
        args: [options, cb],
        type: NETSERVER_T,
        loc,
      };
    }
    lowerer.noLowering(
      `createServer with ${args.length} arguments`,
      expr,
      "the supported forms are createServer([options][, socket => ...])",
    );
  }
  if (bi.member === "connect" || bi.member === "createConnection") {
    return lowerNetConnectCall(lowerer, expr, bi.member, loc);
  }
  lowerer.noLowering(
    `net.${bi.member}`,
    expr,
    "createServer, connect, and createConnection are the lowered net module functions",
    lowerer.resolveValueSymbol(expr.expression as ts.Identifier),
  );
}

/** A trailing argument of a dynamic net call as Node's normalizeArgs reads
 * it: a statically function-typed value is the callback. Node calls these
 * listeners with no arguments, so a zero-parameter closure rides the
 * native callback slot; a JavaScript closure whose parameters are all
 * dynamic crosses as a dynamic function value (invoked argument-less, so
 * each parameter reads undefined, as under Node). Any other function type
 * stays positional for the run time's own reading. Null when the value is
 * not statically a function. */
function peelDynCallListener(lowerer: Lowerer, node: ts.Expression, what: string): IrExpr | null {
  const t = lowerer.mapTypeOf(lowerer.typeOf(node));
  if (t === null || t.kind !== "func") return null;
  if (t.params.length === 0) {
    return lowerCallbackArg(lowerer, node, what, 0, () => false, "use ()", []).cb;
  }
  if (t.params.every((p) => p.kind === "dyn")) {
    return lowerSocketDynListener(lowerer, node, what);
  }
  return null;
}

/** net.connect / net.createConnection over arguments whose shape only the
 * run time can read: Node's normalizeArgs and Socket.prototype.connect
 * ladder walk the values in the runtime (the checked-dynamic lane). A last
 * argument that is statically a function is the connect listener, and the
 * runtime reads any other positional function the same way — but a lone
 * function argument is the port, as normalizeArgs reads it. The
 * compiler-rendered fence is the post-validation tail: port, host,
 * autoSelectFamily, autoSelectFamilyAttemptTimeout, and lookup are the
 * supported options. */
function lowerNetConnectDyn(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  member: string,
  nodes: readonly ts.Expression[],
  loc: SrcLoc,
): IrExpr {
  const positional: IrExpr[] = [];
  let cb: IrExpr | null = null;
  let count = nodes.length;
  if (count >= 2) {
    cb = peelDynCallListener(lowerer, nodes[count - 1]!, "connect listeners");
    if (cb !== null) count--;
  }
  for (let i = 0; i < count; i++) positional.push(lowerer.lowerExprExpecting(nodes[i]!, DYN));
  while (positional.length < 3) positional.push(dynUndefinedExpr(loc));
  const fence = ladderFenceExpr(
    lowerer,
    `${member} with these arguments`,
    expr,
    "port, host, localAddress, localPort, family, hints, lookup, noDelay, keepAlive, keepAliveInitialDelay, autoSelectFamily, autoSelectFamilyAttemptTimeout, blockList, signal and timeout are the supported options",
  );
  return {
    kind: "libCall",
    fn: cb === null ? "net.connectDyn" : "net.connectDynCb",
    args: cb === null ? [...positional, fence] : [...positional, cb, fence],
    type: NETSOCKET_T,
    loc,
  };
}

/** net.connect / net.createConnection of a Unix socket path (a string
 * argument or the `path` option) with an optional connect listener. Node
 * ignores any other argument between them for a path, so only a listener
 * may follow. */
function lowerNetConnectPath(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  member: string,
  path: IrExpr,
  pipeNameRule: boolean,
  listener: ts.Expression | undefined,
): IrExpr {
  const loc = locOf(expr);
  const rule: IrExpr = { kind: "boolLit", value: pipeNameRule, type: BOOL, loc };
  if (expr.arguments.nodes.length > 2) {
    lowerer.noLowering(
      `${member} of a path with ${expr.arguments.nodes.length} arguments`,
      expr,
      `the supported form is ${member}(path[, connectListener])`,
    );
  }
  if (listener === undefined)
    return { kind: "libCall", fn: "net.connectPath", args: [path, rule], type: NETSOCKET_T, loc };
  const { cb } = lowerCallbackArg(
    lowerer,
    listener,
    "connect listeners",
    0,
    () => false,
    "use ()",
    [],
  );
  return {
    kind: "libCall",
    fn: "net.connectPathCb",
    args: [path, rule, cb],
    type: NETSOCKET_T,
    loc,
  };
}

/** True when `t` is the lookup-function shape the connect lowering
 * accepts: (hostname: string, options: unknown, callback) => void where
 * callback is (err: <union with a null arm>, addresses: { address:
 * string, ... }[]) => void — Node's net.LookupFunction as portless
 * declares it. */
function lookupFnShapeOk(lowerer: Lowerer, t: IrType): boolean {
  if (t.kind !== "func" || t.ret.kind !== "void" || t.params.length !== 3) return false;
  if (t.params[0]!.kind !== "string") return false;
  if (t.params[1]!.kind !== "dyn") return false;
  const cbT = t.params[2]!;
  if (cbT.kind !== "func" || cbT.ret.kind !== "void" || cbT.params.length !== 2) return false;
  const errT = cbT.params[0]!;
  if (errT.kind !== "union") return false;
  const errDef = lowerer.unions.get(errT.unionId);
  if (!errDef || !errDef.arms.some((a) => a.kind === "nullT")) return false;
  // Every non-null arm must be the Error root: the emitted answer thunk
  // reads .message off a non-null payload.
  if (
    !errDef.arms.every(
      (a) => a.kind === "nullT" || (a.kind === "object" && a.className === "%Error"),
    )
  ) {
    return false;
  }
  const addrsT = cbT.params[1]!;
  if (addrsT.kind !== "array" || addrsT.elem.kind !== "record") return false;
  const shape = lowerer.shapes.get(addrsT.elem.shapeId);
  return !!shape && shape.fields.some((f) => f.name === "address" && f.type.kind === "string");
}

/** net.connect / net.createConnection with an OPTIONS OBJECT: { port,
 * host?, autoSelectFamily?, lookup? }. Without `lookup` this is the
 * (port, host) form in option spelling; with it the runtime drives the
 * caller's resolver and dials its answered addresses in order (the
 * fixed-list autoSelectFamily behavior — the literal `true` is required
 * alongside, portless's createLoopbackConnection). Other keys fence by
 * name; a connect listener argument is supported on the no-lookup form
 * only. */
function lowerNetConnectOptions(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  member: string,
  loc: SrcLoc,
): IrExpr {
  const args = expr.arguments.nodes;
  const optsNode = args[0] as ts.ObjectLiteralExpression;
  // connect({ path }[, connectListener]): the Unix-socket form.
  {
    const keys = optsNode.properties.nodes.map((p) =>
      (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
      (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
        ? p.name.text
        : null,
    );
    if (keys.length === 1 && keys[0] === "path") {
      const prop = optsNode.properties.nodes[0]!;
      const path = ts.isPropertyAssignment(prop)
        ? lowerer.lowerExpr(prop.initializer)
        : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
      if (path.type.kind !== "string") {
        lowerer.noLowering(
          `a ${member} 'path' option of '${lowerer.fmt(path.type)}' values`,
          prop,
          "the path is a string here",
        );
      }
      return lowerNetConnectPath(lowerer, expr, member, path, false, args[1]);
    }
  }
  // A literal carrying any option the static walk does not handle routes to
  // the runtime lane, whose normalization reads the rest of Node's
  // TcpNetConnectOpts (localAddress/localPort, family, hints, noDelay,
  // keepAlive/keepAliveInitialDelay, blockList, signal and timeout). Unknown
  // members then follow Node's drop rule instead of a compile-time fence.
  {
    const staticKeys = new Set([
      "port",
      "host",
      "autoSelectFamily",
      "autoSelectFamilyAttemptTimeout",
      "lookup",
    ]);
    const allStatic = optsNode.properties.nodes.every((p) => {
      const named = ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p);
      const key =
        named && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null;
      return key !== null && staticKeys.has(key);
    });
    if (!allStatic) return lowerNetConnectDyn(lowerer, expr, member, args, loc);
  }
  let port: IrExpr | null = null;
  let host: IrExpr | null = null;
  let lookup: IrExpr | null = null;
  let dynLookup: IrExpr | null = null;
  let autoSelect = false;
  let attempt: IrExpr | null = null;
  let optionThrow: IrExpr | null = null;
  const propThrow = (name: string, expected: string, got: IrExpr): IrExpr => ({
    kind: "libCall",
    fn: "error.propTypeThrow",
    args: [
      { kind: "strLit", value: name, type: STRING, loc },
      { kind: "strLit", value: expected, type: STRING, loc },
      got.type.kind === "dyn" ? got : { kind: "dynFrom", value: got, type: DYN, loc },
    ],
    type: NETSOCKET_T,
    loc,
  });
  for (const prop of optsNode.properties.nodes) {
    let initializer: ts.Expression | null;
    if (
      ts.isPropertyAssignment(prop) &&
      (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
    ) {
      initializer = prop.initializer;
    } else if (ts.isShorthandPropertyAssignment(prop)) {
      initializer = null;
    } else {
      lowerer.noLowering(
        `${member} options with computed keys or spreads`,
        prop,
        "each option must be a plain `name: value` (or shorthand) entry with a literal key",
      );
    }
    const key = (prop.name as ts.Identifier | ts.StringLiteral).text;
    const lowerVal = (): IrExpr =>
      initializer !== null
        ? lowerer.lowerExpr(initializer)
        : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
    if (key === "port") {
      port = lowerVal();
      if (port.type.kind !== "f64") {
        lowerer.noLowering(
          `a ${member} 'port' option of '${lowerer.fmt(port.type)}' values`,
          prop,
          "the port is a number here",
        );
      }
    } else if (key === "host") {
      host = lowerVal();
      if (host.type.kind !== "string") {
        // A provably-non-string host (the invalid-input probes): Node's
        // lookupAndConnect throws ERR_INVALID_ARG_TYPE at connect time.
        if (host.type.kind === "dyn" || lowerer.dynConvertible(host.type)) {
          optionThrow ??= propThrow("options.host", "of type string", host);
          host = null;
          continue;
        }
        lowerer.noLowering(
          `a ${member} 'host' option of '${lowerer.fmt(host.type)}' values`,
          prop,
          "the host is a string here",
        );
      }
    } else if (key === "autoSelectFamily") {
      // The literal `true` only: it is what licenses the try-each-address
      // dial below (false/dynamic would mean Node's single-address dial,
      // which the lookup form does not implement).
      if (initializer === null || initializer.kind !== ts.SyntaxKind.TrueKeyword) {
        // A provably-non-boolean value throws Node's validateBoolean
        // ladder instead of fencing.
        const raw = initializer !== null ? lowerer.lowerExpr(initializer) : null;
        if (
          raw !== null &&
          raw.type.kind !== "bool" &&
          (raw.type.kind === "dyn" || lowerer.dynConvertible(raw.type))
        ) {
          optionThrow ??= propThrow("options.autoSelectFamily", "of type boolean", raw);
          continue;
        }
        lowerer.noLowering(
          `${member} with a non-literal autoSelectFamily option`,
          prop,
          "the lowered form is autoSelectFamily: true beside a lookup function",
        );
      }
      autoSelect = true;
    } else if (key === "autoSelectFamilyAttemptTimeout") {
      // The attempt budget validates at runtime (Node's validateInt32-
      // from-1 ladder, then the sub-10ms floor) and arms the per-address
      // deadline of a multi-address dial.
      const raw = lowerVal();
      if (
        !(raw.type.kind === "dyn" || raw.kind === "unitLit" || lowerer.dynConvertible(raw.type))
      ) {
        lowerer.noLowering(
          `a ${member} 'autoSelectFamilyAttemptTimeout' option of '${lowerer.fmt(raw.type)}' values`,
          prop,
          "the budget is a number here",
        );
      }
      attempt = raw.type.kind === "dyn" ? raw : { kind: "dynFrom", value: raw, type: DYN, loc };
    } else if (key === "lookup") {
      if (initializer === null) {
        lowerer.noLowering(
          `${member} with a shorthand lookup option`,
          prop,
          "spell it out: lookup: theResolver",
        );
      }
      lookup = lowerer.lowerExpr(initializer);
      // A lookup of Node's own type (net.LookupFunction: options and a
      // callback taking an address string or list) crosses as a checked-
      // dynamic function the runtime calls the way Node's dial does.
      if (
        !lookupFnShapeOk(lowerer, lookup.type) &&
        lookup.type.kind === "func" &&
        lookup.type.params.length === 3 &&
        canBoxFuncIntoDyn(
          lookup.type,
          (id) => lowerer.shapes.get(id),
          (id) => lowerer.unions.get(id),
        )
      ) {
        dynLookup = { kind: "dynFrom", value: lookup, type: DYN, loc: locOf(initializer) };
      } else if (lookup.type.kind === "dyn") {
        dynLookup = lookup;
      } else if (!lookupFnShapeOk(lowerer, lookup.type)) {
        lowerer.noLowering(
          `a ${member} 'lookup' option of '${lowerer.fmt(lookup.type)}' values`,
          prop,
          "the lowered resolver is (hostname: string, options: unknown, callback: (err: NodeJS.ErrnoException | null, addresses: { address: string; family: number }[]) => void) => void",
        );
      }
    } else {
      lowerer.noLowering(
        `${member} option '${key}'`,
        prop,
        "port, host, localAddress, localPort, family, hints, lookup, noDelay, keepAlive, keepAliveInitialDelay, autoSelectFamily, autoSelectFamilyAttemptTimeout, blockList, signal and timeout are the supported options",
      );
    }
  }
  // A collected option-contract violation replaces the whole call: Node
  // throws it from Socket.connect before dialing (port validation held —
  // the port arm above fenced non-number ports already).
  if (optionThrow !== null) return optionThrow;
  if (port === null) {
    lowerer.noLowering(
      `${member} options without a port`,
      optsNode,
      "the supported options object is { port, host?, autoSelectFamily?, lookup? }",
    );
  }
  host ??= { kind: "strLit", value: "localhost", type: STRING, loc };
  if (attempt !== null && lookup === null && dynLookup === null) {
    if (args.length !== 1) {
      lowerer.noLowering(
        `${member} with an autoSelectFamilyAttemptTimeout and a connect listener`,
        expr,
        "register the listener separately: socket.once('connect', ...)",
      );
    }
    return {
      kind: "libCall",
      fn: "net.connectAttempt",
      args: [port, host, attempt],
      type: NETSOCKET_T,
      loc,
    };
  }
  // A dial that may try several addresses carries its per-attempt budget
  // (`autoSelectFamilyAttemptTimeout`) into the runtime; absent, the
  // process-wide default stands.
  const budget: IrExpr = attempt ?? dynUndefinedExpr(loc);
  if (dynLookup !== null) {
    if (args.length !== 1) {
      lowerer.noLowering(
        `${member} with a lookup and a connect listener`,
        expr,
        "register the listener separately: socket.once('connect', ...)",
      );
    }
    return {
      kind: "libCall",
      fn: "net.connectLookupDyn",
      args: [port, host, dynLookup, budget],
      type: NETSOCKET_T,
      loc,
    };
  }
  if (lookup !== null) {
    if (!autoSelect) {
      lowerer.noLowering(
        `${member} with a lookup but no autoSelectFamily: true`,
        optsNode,
        "the lookup form dials every answered address in order — Node does that under autoSelectFamily: true, so spell it",
      );
    }
    if (args.length !== 1) {
      lowerer.noLowering(
        `${member} with a lookup and a connect listener`,
        expr,
        "register the listener separately: socket.once('connect', ...)",
      );
    }
    return {
      kind: "libCall",
      fn: "net.connectLookup",
      args: [port, host, lookup, budget],
      type: NETSOCKET_T,
      loc,
    };
  }
  if (args.length === 1) {
    return { kind: "libCall", fn: "net.connect", args: [port, host], type: NETSOCKET_T, loc };
  }
  if (args.length !== 2) {
    lowerer.noLowering(
      `${member} with ${args.length} arguments`,
      expr,
      `the supported form is ${member}(options[, connectListener])`,
    );
  }
  const { cb } = lowerCallbackArg(
    lowerer,
    args[1]!,
    "connect listeners",
    0,
    () => false,
    "use ()",
    [],
  );
  return { kind: "libCall", fn: "net.connectCb", args: [port, host, cb], type: NETSOCKET_T, loc };
}

/** `wrapper.close.bind(wrapper)` — the bound REAL close as a VALUE (the
 * portless close-proxy idiom, paired with the `wrapper.close = fn`
 * override assignment): a compiler-emitted closure over the server whose
 * invocation closes DIRECTLY (never through the override, so the
 * override body's `origClose(cb)` cannot recurse) and answers the server
 * (Node's chaining return). The bind argument must be the same server
 * binding as the method receiver — any other `this` would be a
 * different close. Null when the shape doesn't match (generic fences
 * name `.bind` otherwise). */
function lowerServerCloseBind(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (access.name.text !== "bind") return null;
  const closeAccess = access.expression;
  if (!ts.isPropertyAccessExpression(closeAccess) || closeAccess.name.text !== "close") return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(closeAccess.expression))?.kind !== "netServer") return null;
  if (!lowerer.isStdlibMember(closeAccess)) return null;
  const loc = locOf(call);
  const recvNode = closeAccess.expression;
  const thisArg = call.arguments.nodes[0];
  if (
    call.arguments.nodes.length !== 1 ||
    !thisArg ||
    !ts.isIdentifier(recvNode) ||
    !ts.isIdentifier(thisArg) ||
    lowerer.resolveValueSymbol(recvNode) !== lowerer.resolveValueSymbol(thisArg)
  ) {
    lowerer.noLowering(
      "close.bind with this argument shape",
      call,
      "the supported form is server.close.bind(server) — the same server binding on both sides",
    );
  }
  const server = lowerer.lowerExpr(thisArg);
  const t = lowerer.mapTypeOf(lowerer.typeOf(call));
  const cbUnion = t?.kind === "func" && t.params.length === 1 ? t.params[0]! : null;
  const cbOk =
    cbUnion?.kind === "union" &&
    (() => {
      const def = lowerer.unions.get(cbUnion.unionId);
      return (
        !!def &&
        def.arms.some((a) => a.kind === "func" && a.params.length <= 1 && a.ret.kind === "void") &&
        def.arms.some((a) => a.kind === "undefinedT")
      );
    })();
  // Both type worlds pass: @types/node spells (callback?: (err?: Error)
  // => void) => Server; the shipped fallback (callback?: () => void) =>
  // void — the emitted adapter follows the mapped shape either way.
  if (!t || t.kind !== "func" || !cbOk || (t.ret.kind !== "netServer" && t.ret.kind !== "void")) {
    lowerer.noLowering(
      "close.bind with this signature",
      call,
      "the bound close is (callback?: (err?: Error) => void) => Server",
    );
  }
  return { kind: "libCall", fn: "net.serverCloseBind", args: [server], type: t, loc };
}

/** `wrapper.close = fn` (the close-override assignment — lower-stmts
 * routes property-assignment statements here before its generic fence):
 * the function value MOVES into the server's override slot behind an
 * emitted zero-arg wrapper; server.close() runs it instead of closing,
 * and the override reaches the real close through its bound origClose.
 * Null when the target isn't a net.Server close member. */
export function lowerServerCloseOverrideAssignment(
  lowerer: Lowerer,
  left: ts.Expression,
  right: ts.Expression,
  loc: SrcLoc,
): IrStmt | null {
  if (!ts.isPropertyAccessExpression(left) || left.questionDotToken) return null;
  if (left.name.text !== "close") return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(left.expression))?.kind !== "netServer") return null;
  const server = lowerer.lowerExpr(left.expression);
  const value = lowerer.lowerExpr(right);
  const t = value.type;
  const cbUnion = t.kind === "func" && t.params.length === 1 ? t.params[0]! : null;
  const shapeOk =
    cbUnion?.kind === "union" &&
    t.kind === "func" &&
    (t.ret.kind === "netServer" || t.ret.kind === "void") &&
    (() => {
      const def = lowerer.unions.get(cbUnion.unionId);
      return (
        !!def &&
        def.arms.some((a) => a.kind === "func" && a.params.length <= 1 && a.ret.kind === "void") &&
        def.arms.some((a) => a.kind === "undefinedT")
      );
    })();
  if (!shapeOk) {
    lowerer.noLowering(
      "assigning this value to server.close",
      right,
      "the override must be a (callback?: (err?: Error) => void) => Server function",
    );
  }
  return {
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "net.serverSetCloseOverride",
      args: [server, value],
      type: VOID,
      loc,
    },
    loc,
  };
}

/** Writable ServerResponse properties consulted by the implicit head and
 * the strict body-length check. Null when the target isn't one of them. */
export function lowerHttpResPropertyAssignment(
  lowerer: Lowerer,
  left: ts.Expression,
  right: ts.Expression,
  loc: SrcLoc,
): IrStmt | null {
  if (!ts.isPropertyAccessExpression(left) || left.questionDotToken) return null;
  const name = left.name.text;
  if (
    name !== "statusCode" &&
    name !== "statusMessage" &&
    name !== "sendDate" &&
    name !== "strictContentLength" &&
    name !== "shouldKeepAlive"
  )
    return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(left.expression))?.kind !== "httpRes") return null;
  if (!lowerer.isStdlibMember(left)) return null;
  if (name === "shouldKeepAlive") {
    // Node's plain property: the value is stored as-is (0 reads back 0) and
    // the head writer reads its truthiness when it decides Connection and
    // the close (the read twin lives in the member-read lowering).
    const recvLocal = lowerer.declareHiddenLocal("%res", HTTPRES_T);
    const recv = (): IrExpr => varRef(recvLocal.id, HTTPRES_T, loc);
    return {
      kind: "exprStmt",
      expr: {
        kind: "seqExpr",
        stmts: [
          {
            kind: "varDecl",
            localId: recvLocal.id,
            init: coerceToHandle(lowerer, left.expression, HTTPRES_T),
            loc,
          },
        ],
        result: {
          kind: "libCall",
          fn: "dyn.keySet",
          args: [
            lowerer.coerceToExpected(recv(), DYN),
            { kind: "strLit", value: "shouldKeepAlive", type: STRING, loc },
            lowerer.coerceToExpected(lowerer.lowerExpr(right), DYN),
          ],
          type: VOID,
          loc,
        },
        type: VOID,
        loc,
      },
      loc,
    };
  }
  if (
    name === "statusMessage" &&
    ts.symbolNameOf(lowerer.typeOf(left.expression).getSymbol()) === "Http2ServerResponse"
  ) {
    // HTTP/2 ignores a reason phrase; the receiver and value are still
    // evaluated and the runtime reports Node's one-time UnsupportedWarning.
    const receiver = coerceToHandle(lowerer, left.expression, HTTPRES_T);
    const value = lowerer.coerceToExpected(lowerer.lowerExpr(right), DYN);
    return {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "http2.statusMessageUnsupported",
        args: [receiver, value],
        type: VOID,
        loc,
      },
      loc,
    };
  }
  const receiver = coerceToHandle(lowerer, left.expression, HTTPRES_T);
  const value =
    name === "statusCode"
      ? lowerer.lowerExprExpecting(right, F64)
      : lowerer.lowerExprExpecting(right, name === "statusMessage" ? STRING : BOOL);
  const fn: IrLibFn =
    name === "statusCode"
      ? "http.resStatusSet"
      : name === "statusMessage"
        ? "http.resStatusMsgSet"
        : name === "sendDate"
          ? "http.resSendDateSet"
          : "http.resStrictContentLengthSet";
  return {
    kind: "exprStmt",
    expr: { kind: "libCall", fn, args: [receiver, value], type: VOID, loc },
    loc,
  };
}

/** Writes to IncomingMessage's own data properties. Node's constructor
 * assigns method, url and headers, and a program may assign them again
 * (util/dev/server.ts builds a request this way and hands it on): later
 * reads, the server's processing and the checked-dynamic view answer the
 * assigned value. Null when the target isn't one of them. */
export function lowerHttpReqPropertyAssignment(
  lowerer: Lowerer,
  left: ts.Expression,
  right: ts.Expression,
  loc: SrcLoc,
): IrStmt | null {
  if (!ts.isPropertyAccessExpression(left) || left.questionDotToken) return null;
  // A JavaScript source's request value is checked-dynamic: its writes keep
  // the dynamic path (which stores the same three properties at run time).
  if (isJsSourceFile(ts.getSourceFileOfNode(left))) return null;
  const name = left.name.text;
  if (name !== "method" && name !== "url" && name !== "headers") return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(left.expression))?.kind !== "httpReq") return null;
  if (!lowerer.isStdlibMember(left)) return null;
  const receiver = coerceToHandle(lowerer, left.expression, HTTPREQ_T);
  // A JavaScript receiver may lower to a checked-dynamic value even where
  // the checker names IncomingMessage: that write keeps the dynamic path.
  if (receiver.type.kind !== "httpReq") return null;
  if (name === "headers") {
    const value = lowerer.lowerExprExpecting(right, DYN);
    return {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "http.reqSetHeaders",
        args: [receiver, value],
        type: VOID,
        loc,
      },
      loc,
    };
  }
  const fn: IrLibFn = name === "url" ? "http.reqSetUrl" : "http.reqSetMethod";
  const value = lowerer.lowerExprExpecting(right, STRING);
  return {
    kind: "exprStmt",
    expr: { kind: "libCall", fn, args: [receiver, value], type: VOID, loc },
    loc,
  };
}

/** `req.headers[name] = value`: Node mutates the headers object itself, so
 * the write lands where later reads (typed and checked-dynamic) answer,
 * while rawHeaders and headersDistinct keep the parsed lines. Null when
 * the target isn't one of those writes. */
export function lowerHttpReqHeaderWrite(
  lowerer: Lowerer,
  left: ts.ElementAccessExpression,
  right: ts.Expression,
  loc: SrcLoc,
): IrStmt | null {
  const collection = httpReqFieldCollection(lowerer, left.expression);
  if (collection !== "headers") return null;
  if (isJsSourceFile(ts.getSourceFileOfNode(left))) return null;
  const recv = (left.expression as ts.PropertyAccessExpression).expression;
  if (lowerer.mapTypeOf(lowerer.typeOf(recv))?.kind !== "httpReq") return null;
  const receiver = coerceToHandle(lowerer, recv, HTTPREQ_T);
  if (receiver.type.kind !== "httpReq") return null;
  const key = lowerer.lowerExprExpecting(left.argumentExpression as ts.Expression, STRING);
  const value = lowerer.lowerExprExpecting(right, DYN);
  return {
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "http.reqSetHeaderName",
      args: [receiver, key, value],
      type: VOID,
      loc,
    },
    loc,
  };
}

/** `server.timeout = n` and the four HTTP parser/keep-alive timeout
 * siblings. These are ordinary writable number properties in Node: the
 * runtime stores their exact value per server; active timeout behavior is
 * a separate protocol concern. */
export function lowerHttpServerTimeoutAssignment(
  lowerer: Lowerer,
  left: ts.Expression,
  right: ts.Expression,
  loc: SrcLoc,
): IrStmt | null {
  if (!ts.isPropertyAccessExpression(left) || left.questionDotToken) return null;
  const field = httpServerTimeoutField(left.name.text);
  if (field === null) return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(left.expression))?.kind !== "netServer") return null;
  if (!lowerer.isStdlibMember(left)) return null;
  const receiver = coerceToHandle(lowerer, left.expression, NETSERVER_T);
  const selector: IrExpr = { kind: "numLit", value: field, type: F64, loc };
  const value = lowerer.lowerExprExpecting(right, F64);
  return {
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "http.serverTimeoutSet",
      args: [receiver, selector, value],
      type: VOID,
      loc,
    },
    loc,
  };
}

/** `server.maxConnections = n`: the value crosses as a dyn (undefined
 * and null unset the cap). `server.dropMaxConnection = v` stores the
 * value as is (Node reads it only in cluster mode). */
export function lowerNetServerMaxConnectionsAssignment(
  lowerer: Lowerer,
  left: ts.Expression,
  right: ts.Expression,
  loc: SrcLoc,
): IrStmt | null {
  if (!ts.isPropertyAccessExpression(left) || left.questionDotToken) return null;
  const name = left.name.text;
  if (
    name !== "maxConnections" &&
    name !== "dropMaxConnection" &&
    name !== "maxHeadersCount" &&
    name !== "maxRequestsPerSocket"
  )
    return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(left.expression))?.kind !== "netServer") return null;
  if (!lowerer.isStdlibMember(left)) return null;
  const receiver = coerceToHandle(lowerer, left.expression, NETSERVER_T);
  const value = lowerer.coerceToExpected(lowerer.lowerExpr(right), DYN);
  return {
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn:
        name === "maxConnections"
          ? "net.serverMaxConnectionsSet"
          : name === "dropMaxConnection"
            ? "net.serverDropMaxConnectionSet"
            : name === "maxHeadersCount"
              ? "net.serverMaxHeadersCountSet"
              : "net.serverMaxRequestsPerSocketSet",
      args: [receiver, value],
      type: VOID,
      loc,
    },
    loc,
  };
}

/** request.maxHeadersCount = n — the client's header-line budget (Node's
 * parser.maxHeaderPairs). An ordinary property: the value is stored as
 * assigned and only a number counts. */
export function lowerHttpClientMaxHeadersCountAssignment(
  lowerer: Lowerer,
  left: ts.Expression,
  right: ts.Expression,
  loc: SrcLoc,
): IrStmt | null {
  if (!ts.isPropertyAccessExpression(left) || left.questionDotToken) return null;
  if (left.name.text !== "maxHeadersCount") return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(left.expression))?.kind !== "httpClientReq") return null;
  if (!lowerer.isStdlibMember(left)) return null;
  const receiver = coerceToHandle(lowerer, left.expression, HTTPCLIENTREQ_T);
  const value = lowerer.coerceToExpected(lowerer.lowerExpr(right), DYN);
  return {
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "http.clientMaxHeadersCountSet",
      args: [receiver, value],
      type: VOID,
      loc,
    },
    loc,
  };
}

/** The scr_net.h SCR_NET_OFF_* value of each event whose list the net
 * server keeps. */
const NET_SERVER_EVENT_KIND: Readonly<Record<string, number>> = {
  error: 1,
  close: 2,
  listening: 3,
  connection: 4,
  secureConnection: 9,
  timeout: 5,
  drop: 6,
  newListener: 7,
  tlsClientError: 8,
};

/** The scr_http.h SCR_HTTP_OFF_* value of each HTTP request-side event. */
const HTTP_SERVER_EVENT_KIND: Readonly<Record<string, number>> = {
  request: 1,
  checkContinue: 2,
  checkExpectation: 3,
  upgrade: 4,
  connect: 5,
  clientError: 6,
  dropRequest: 7,
};

/** The scr_http.h SCR_HTTP_REQ_OFF_* value of each IncomingMessage event. */
const REQ_OFF_KINDS: Readonly<Record<string, number>> = {
  data: 1,
  end: 2,
  error: 3,
  close: 4,
  aborted: 5,
};

/** The scr_http.h SCR_HTTP_RES_OFF_* value of each ServerResponse event. */
const RES_OFF_KINDS: Readonly<Record<string, number>> = {
  close: 1,
  finish: 2,
  prefinish: 3,
  drain: 4,
};

function serverEventKind(
  table: Readonly<Record<string, number>>,
  event: string | null,
): number | null {
  return event !== null && Object.hasOwn(table, event) ? table[event]! : null;
}

/** The listener signature a server event's list holds, the element type
 * listeners() answers. A shorter listener is assignable to it (the call
 * passes the event's arguments and the content ignores extra ones). */
function serverEventListenerType(event: string | null): IrType {
  switch (event) {
    case "close":
    case "listening":
      return funcOf([], VOID);
    case "connection":
    case "secureConnection":
    case "timeout":
      return funcOf([NETSOCKET_T], VOID);
    case "drop":
      return funcOf([DYN], VOID);
    case "newListener":
      return funcOf([STRING], VOID);
    case "tlsClientError":
    case "clientError":
      return funcOf([ERROR_T, NETSOCKET_T], VOID);
    case "request":
    case "checkContinue":
    case "checkExpectation":
      return funcOf([HTTPREQ_T, HTTPRES_T], VOID);
    case "upgrade":
    case "connect":
      return funcOf([HTTPREQ_T, NETSOCKET_T, BYTES_U8], VOID);
    case "dropRequest":
      return funcOf([HTTPREQ_T, NETSOCKET_T], VOID);
    default:
      return funcOf([ERROR_T], VOID);
  }
}

function serverEventNetKind(event: string | null): number | null {
  return serverEventKind(NET_SERVER_EVENT_KIND, event);
}

function serverEventHttpKind(event: string | null): number | null {
  return serverEventKind(HTTP_SERVER_EVENT_KIND, event);
}

/** Method calls on net.Server receivers: listen(port[, cb]), close([cb]),
 * on/once("connection" | "error" | "close", cb). address() alone fences
 * toward the composed address().port read. Null for other receivers. */
function lowerNetServerMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "netServer") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const name = access.name.text;
  const loc = locOf(call);
  const args = call.arguments.nodes;
  if (name === "getConnections") {
    // cb(null, count) on the next tick; answers the server.
    if (args.length !== 1) {
      lowerer.noLowering(
        `getConnections with ${args.length} arguments`,
        call,
        "the form is getConnections(callback)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
    const cb = lowerSocketDynListener(lowerer, args[0]!, "getConnections callbacks");
    if (chainingResultDiscarded(lowerer, call)) {
      return {
        kind: "libCall",
        fn: "net.serverGetConnections",
        args: [receiver, cb],
        type: VOID,
        loc,
      };
    }
    return receiverReturningCall(
      lowerer,
      "net.serverGetConnections",
      [receiver, cb],
      NETSERVER_T,
      loc,
    );
  }
  if (name === "setTimeout") {
    if (args.length < 1 || args.length > 2)
      lowerer.noLowering(
        "server.setTimeout arguments",
        call,
        "pass milliseconds and an optional socket callback",
      );
    const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
    const ms = lowerer.lowerExprExpecting(args[0]!, F64);
    const timeoutServerType = ts.symbolNameOf(lowerer.typeOf(access.expression).getSymbol());
    const h2Server =
      timeoutServerType === "Http2Server" || timeoutServerType === "Http2SecureServer";
    const cb =
      args.length === 2
        ? lowerCallbackArg(
            lowerer,
            args[1]!,
            "server timeout callbacks",
            1,
            (p) => (h2Server ? p.kind === "http2Session" : p.kind === "netSocket"),
            h2Server ? "use (session) or ()" : "use (socket) or ()",
            h2Server ? [HTTP2SESSION_T] : [NETSOCKET_T],
          ).cb
        : null;
    const fn: IrLibFn =
      cb === null
        ? "http.serverSetTimeout"
        : h2Server
          ? "http2.serverSetTimeoutCb"
          : "http.serverSetTimeoutCb";
    const callArgs = cb === null ? [receiver, ms] : [receiver, ms, cb];
    if (chainingResultDiscarded(lowerer, call))
      return { kind: "libCall", fn, args: callArgs, type: VOID, loc };
    return receiverReturningCall(lowerer, fn, callArgs, NETSERVER_T, loc);
  }
  if (name === "updateSettings") {
    const serverType = ts.symbolNameOf(lowerer.typeOf(access.expression).getSymbol());
    if (serverType !== "Http2Server" && serverType !== "Http2SecureServer") return null;
    requireStatementPosition(lowerer, call, "server.updateSettings(...)");
    if (args.length > 1) {
      lowerer.noLowering(
        `server.updateSettings with ${args.length} arguments`,
        call,
        "use updateSettings([settings])",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
    if (args.length === 0) {
      return {
        kind: "libCall",
        fn: "http2.serverUpdateSettings0",
        args: [receiver],
        type: VOID,
        loc,
      };
    }
    const settingsV = lowerer.lowerExpr(args[0]!);
    const dynSettings: IrExpr =
      settingsV.type.kind === "dyn"
        ? settingsV
        : { kind: "dynFrom", value: settingsV, type: DYN, loc };
    return {
      kind: "libCall",
      fn: "http2.serverUpdateSettings",
      args: [receiver, dynSettings],
      type: VOID,
      loc,
    };
  }
  if (name === "closeAllConnections" || name === "closeIdleConnections") {
    requireStatementPosition(lowerer, call, `server.${name}()`);
    if (args.length !== 0)
      lowerer.noLowering(`server.${name} arguments`, call, `${name}() takes no arguments`);
    const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
    const fn: IrLibFn =
      name === "closeAllConnections"
        ? "http.serverCloseAllConnections"
        : "http.serverCloseIdleConnections";
    return { kind: "libCall", fn, args: [receiver], type: VOID, loc };
  }
  if (name === "listen") {
    // Node answers the server (`return this` chaining — `const s =
    // http.createServer(...).listen(0)`, `server.listen(0).address()`):
    // statement position keeps the plain void call; a consumed result
    // rides the interned receiver-returning helper.
    const listenResult = (fn: IrLibFn, callArgs: IrExpr[]): IrExpr => {
      const statement = ts.isExpressionStatement(call.parent);
      const port = callArgs[1];
      if (port === undefined || port.kind !== "libCall" || port.fn !== "net.listenPortDyn") {
        if (statement) return { kind: "libCall", fn, args: callArgs, type: VOID, loc };
        return receiverReturningCall(lowerer, fn, callArgs, NETSERVER_T, loc);
      }
      // A port checked when the call runs: Node evaluates every argument,
      // left to right, before listen validates the port. The receiver and
      // each argument are held first, so a later argument's effects happen
      // and its exception wins over ERR_SOCKET_BAD_PORT.
      const stmts: IrStmt[] = [];
      const held = callArgs.map((arg, index): IrExpr => {
        const value = index === 1 ? port.args[0]! : arg;
        const local = lowerer.declareHiddenLocal(`%listenArg${index}`, value.type);
        stmts.push({ kind: "varDecl", localId: local.id, init: value, loc });
        return varRef(local.id, value.type, loc);
      });
      const server = held[0]!;
      held[1] = { ...port, args: [held[1]!, port.args[1]!] };
      if (statement) {
        stmts.push({
          kind: "exprStmt",
          expr: { kind: "libCall", fn, args: held, type: VOID, loc },
          loc,
        });
        return { kind: "seqExpr", stmts, result: server, type: NETSERVER_T, loc };
      }
      return {
        kind: "seqExpr",
        stmts,
        result: receiverReturningCall(lowerer, fn, held, NETSERVER_T, loc),
        type: NETSERVER_T,
        loc,
      };
    };
    const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
    const isJs = isJsSourceFile(ts.getSourceFileOfNode(call));
    // Node's own argument ladder over values the typed lanes cannot read:
    // normalizeArgs takes a function FIRST argument as the callback (port
    // 0), a string second argument as the host, and a function LAST
    // argument as the callback; the runtime walks that ladder on the
    // dynamic values. The compiler-rendered fence is the post-validation
    // tail: port, host, ipv6Only, and reusePort are the supported options.
    const lowerListenDyn = (nodes: readonly ts.Expression[]): IrExpr => {
      const positional: IrExpr[] = [];
      let cb: IrExpr | null = null;
      let count = nodes.length;
      if (count >= 1) {
        cb = peelDynCallListener(lowerer, nodes[count - 1]!, "listen callbacks");
        if (cb !== null) count--;
      }
      for (let i = 0; i < Math.min(count, 3); i++)
        positional.push(lowerer.lowerExprExpecting(nodes[i]!, DYN));
      while (positional.length < 3) positional.push(dynUndefinedExpr(loc));
      let fence = ladderFenceExpr(
        lowerer,
        "listen with a runtime options object or pipe path",
        call,
        "pass the port as a number, the path as a string, or the options as an object literal — port, host, ipv6Only, and reusePort are the supported options",
      );
      for (let i = count - 1; i >= 3; i--)
        fence = afterIgnoredListenArg(lowerer, lowerer.lowerExprExpecting(nodes[i]!, DYN), fence);
      const argc = numLit(count, loc);
      return listenResult(
        cb === null ? "net.listenDyn" : "net.listenDynCb",
        cb === null
          ? [receiver, ...positional, argc, fence]
          : [receiver, ...positional, argc, cb, fence],
      );
    };
    if (args.length > 4) {
      // normalizeArgs reads only the first, second, and last arguments;
      // anything between them is ignored, as the runtime ladder does.
      if (!isJs)
        lowerer.noLowering(
          `listen with ${args.length} arguments`,
          call,
          "the supported form is listen([port][, host][, callback]) — port 0 binds an ephemeral port",
        );
      return lowerListenDyn(args);
    }
    // listen() and listen(callback): Node binds an arbitrary unused port
    // (normalizeArgs takes a function first argument as the callback).
    if (args.length === 0) return listenResult("net.listen", [receiver, numLit(0, loc)]);
    const first = lowerer.mapTypeOf(lowerer.typeOf(args[0]!));
    // An untyped first argument: a checked-dynamic value, a JavaScript value
    // read into an untyped slot, or a checker `any`.
    const untyped =
      args.length > 0 &&
      (first?.kind === "dyn" ||
        first?.kind === "jsval" ||
        (lowerer.typeOf(args[0]!).flags & ts.TypeFlags.Any) !== 0);
    if (args.length === 1 && first?.kind === "func") {
      const peeled = peelDynCallListener(lowerer, args[0]!, "listen callbacks");
      if (peeled !== null && peeled.type.kind === "func") {
        return listenResult("net.listenCb", [receiver, numLit(0, loc), peeled]);
      }
      return lowerListenDyn(args);
    }
    // listen(cb) with an optional binding, `(() => void) | undefined`: the
    // callback when it is one, and an unused port either way.
    if (
      args.length === 1 &&
      first?.kind === "union" &&
      listenArgRole(lowerer, args[0]!) === "func"
    ) {
      return listenResult("net.listenOptsCb", [
        receiver,
        numLit(0, loc),
        strLit("", loc) /* "" = every interface */,
        boolLit(false, loc),
        lowerOptionalListenCallback(lowerer, args[0]!, loc),
      ]);
    }
    // A JavaScript call site's arguments — a port, host, path, or options
    // object whose shape only the run time knows — walk Node's own ladder
    // in the runtime.
    if (isJs) return lowerListenDyn(args);
    // listen(boundSocket[, cb]): a net.BoundSocket is adopted by the
    // server (Node's handle transfer). Node's order: an already-listening
    // server throws ERR_SERVER_ALREADY_LISTEN, the callback joins
    // once('listening'), and only then is the bound handle consumed (a
    // second adoption throws ERR_SOCKET_HANDLE_ADOPTED) — the runtime
    // entry point runs that ladder and its errors are catchable.
    if (netBoundSocketValue(lowerer, args[0]!)) {
      if (args.length > 2) {
        lowerer.noLowering(
          `listen(boundSocket) with ${args.length} arguments`,
          call,
          "the supported form is listen(boundSocket[, callback]) — the socket carries its own port, host or path",
        );
      }
      const bound = lowerer.lowerExprExpecting(args[0]!, DYN);
      if (args.length === 1) return listenResult("net.listenBound", [receiver, bound]);
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "listen callbacks",
        0,
        () => false,
        "use ()",
        [],
      );
      return listenResult("net.listenBoundCb", [receiver, bound, cb]);
    }
    // An untyped first argument takes its port from net.listenPortDyn,
    // Node's normalizeArgs and validatePort at run time: 0 for a function,
    // undefined or null, the number of a port number or numeric string,
    // ERR_SOCKET_BAD_PORT for a bad port, and the fence for an options
    // object or a pipe path, which have no lowering from untyped values.
    const portOfUntyped = (value: IrExpr): IrExpr => ({
      kind: "libCall",
      fn: "net.listenPortDyn",
      args: [
        value,
        ladderFenceExpr(
          lowerer,
          "listen with a runtime options object or pipe path",
          args[0]!,
          "pass the port as a number, the path as a string, or the options as an object literal",
        ),
      ],
      type: F64,
      loc,
    });
    // A number port: Node's validatePort accepts an integer from 0 to 65535
    // and throws ERR_SOCKET_BAD_PORT for every other number (a fraction, a
    // negative, NaN, 70000). A literal in that range needs no check; any
    // other number takes the check an untyped port takes, so the bind never
    // sees a value truncated into the range. A number is never the options
    // object or pipe path that check fences, so it carries no fence.
    const validatedPort = (port: IrExpr): IrExpr => {
      if (port.type.kind !== "f64") return port;
      // Already Node's validatePort at run time (an untyped port, or a port
      // that may be a string).
      if (port.kind === "libCall" && port.fn === "net.listenPortDyn") return port;
      if (
        port.kind === "numLit" &&
        Number.isInteger(port.value) &&
        port.value >= 0 &&
        port.value <= 65535
      )
        return port;
      return {
        kind: "libCall",
        fn: "net.listenPortDyn",
        args: [
          lowerer.coerceToExpected(port, DYN),
          { kind: "strLit", value: "", type: STRING, loc },
        ],
        type: F64,
        loc,
      };
    };
    // A first argument whose shape only the run time can read — an untyped
    // value, a union of possible shapes, or a record binding that may hold
    // the options: Node's normalizeArgs and Server.prototype.listen walk
    // it. An object literal keeps its typed lane below.
    if (
      untyped ||
      first?.kind === "union" ||
      (first?.kind === "record" && !ts.isObjectLiteralExpression(args[0]!))
    ) {
      return lowerListenDyn(args);
    }
    // The options-object form — listen({ port, host?, ipv6Only?, reusePort? }[, cb]),
    // the portless listenOnProxyInterface shape: host binds that ONE
    // address (an IP literal — the runtime has no resolver here; absent
    // = Node's host-less dual-stack any), ipv6Only sets IPV6_V6ONLY
    // (truthiness, like Node's option handling — `boolean | undefined`
    // flows). reusePort is different: Node enables it only for exact true,
    // while its presence selects the additive ABI even when the value is
    // false.
    // Every other key fences by name.
    if (ts.isObjectLiteralExpression(args[0]!)) {
      // { handle: boundSocket }[, cb]: Node reads options.handle before any
      // other option, so the rest of the object is not an option bag when
      // the handle is a net.BoundSocket.
      for (const prop of (args[0] as ts.ObjectLiteralExpression).properties.nodes) {
        let handleValue: ts.Expression | null = null;
        if (ts.isShorthandPropertyAssignment(prop)) {
          if (prop.name.text === "handle") handleValue = prop.name as ts.Expression;
        } else if (
          ts.isPropertyAssignment(prop) &&
          (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) &&
          prop.name.text === "handle"
        ) {
          handleValue = prop.initializer;
        }
        if (handleValue === null || !netBoundSocketValue(lowerer, handleValue)) continue;
        if (args.length > 2) {
          lowerer.noLowering(
            `listen({ handle }) with ${args.length} arguments`,
            call,
            "the supported form is listen({ handle: boundSocket }[, callback])",
          );
        }
        const bound = lowerer.lowerExprExpecting(handleValue, DYN);
        if (args.length === 1) return listenResult("net.listenBound", [receiver, bound]);
        const { cb } = lowerCallbackArg(
          lowerer,
          args[1]!,
          "listen callbacks",
          0,
          () => false,
          "use ()",
          [],
        );
        return listenResult("net.listenBoundCb", [receiver, bound, cb]);
      }
      // Any documented listen option the typed lane below does not carry
      // (backlog, exclusive, readableAll, writableAll, signal, a path-only
      // bag, or an unknown key Node ignores) walks the runtime's listen
      // ladder with the literal as a dynamic options record — the same walk
      // an options variable takes, so the option set, the validation and
      // the effects are Node's.
      const typedKeys = new Set(["port", "host", "ipv6Only", "reusePort"]);
      let hasPort = false;
      const typedOnly = (args[0] as ts.ObjectLiteralExpression).properties.nodes.every((prop) => {
        if (!(ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)))
          return false;
        if (!(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) return false;
        if (prop.name.text === "port") hasPort = true;
        return typedKeys.has(prop.name.text);
      });
      // A bag without a port (a path-only bag, or neither — Node throws
      // ERR_INVALID_ARG_VALUE from the ladder) takes the ladder too.
      if (!typedOnly || !hasPort) return lowerListenDyn(args);
      let port: IrExpr | null = null;
      let host: IrExpr | null = null;
      let v6only: IrExpr | null = null;
      let reusePort: IrExpr | null = null;
      for (const prop of (args[0] as ts.ObjectLiteralExpression).properties.nodes) {
        let initializer: ts.Expression | null;
        if (
          ts.isPropertyAssignment(prop) &&
          (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
        ) {
          initializer = prop.initializer;
        } else if (ts.isShorthandPropertyAssignment(prop)) {
          initializer = null;
        } else {
          lowerer.noLowering(
            "listen options with computed keys or spreads",
            prop,
            "each option must be a plain `name: value` (or shorthand) entry with a literal key",
          );
        }
        const key = (prop.name as ts.Identifier | ts.StringLiteral).text;
        if (key === "port") {
          const portValue =
            initializer !== null
              ? lowerer.lowerExpr(initializer)
              : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
          // `port: undefined` and `port: null` bind an unused port, as the
          // positional form does.
          port = listenPortOf(lowerer, portValue, portOfUntyped);
          if (port === null) {
            lowerer.noLowering(
              `a listen 'port' option of '${lowerer.fmt(portValue.type)}' values`,
              prop,
              "the port is a number here",
            );
          }
        } else if (key === "host") {
          // `host: undefined` binds every interface, as an absent host does.
          host = listenHostOf(
            lowerer,
            initializer !== null
              ? lowerer.lowerExpr(initializer)
              : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment),
            prop,
          );
        } else if (key === "ipv6Only") {
          if (initializer !== null) {
            v6only =
              lowerer.lowerCondition(initializer); /* truthiness: `boolean | undefined` flows */
          } else {
            const v = lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
            if (v.type.kind !== "bool") {
              lowerer.noLowering(
                `a listen 'ipv6Only' option of '${lowerer.fmt(v.type)}' values`,
                prop,
                "spell the option out (ipv6Only: value) so non-boolean values can narrow",
              );
            }
            v6only = v;
          }
        } else if (key === "reusePort") {
          if (initializer !== null) {
            reusePort = lowerExactReusePort(lowerer, lowerer.lowerExpr(initializer), prop);
          } else {
            const v = lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
            if (v.type.kind !== "bool") {
              lowerer.noLowering(
                `a listen 'reusePort' option of '${lowerer.fmt(v.type)}' values`,
                prop,
                "spell the option out (reusePort: value) so optional values can narrow",
              );
            }
            reusePort = v;
          }
        } else if (
          key === "signal" &&
          ts.isPropertyAssignment(prop) &&
          isJsSourceFile(ts.getSourceFileOfNode(call))
        ) {
          // A provably-non-AbortSignal signal (the invalid-input probes:
          // strings, numbers, plain records) throws Node's
          // validateAbortSignal ladder; plausible signal values keep the
          // fence — abort-driven close has no lowering yet.
          const raw = lowerer.lowerExpr(prop.initializer);
          const provablyNot =
            raw.type.kind === "string" ||
            raw.type.kind === "f64" ||
            raw.type.kind === "bool" ||
            raw.type.kind === "record" ||
            raw.type.kind === "array";
          if (provablyNot && lowerer.dynConvertible(raw.type)) {
            return {
              kind: "libCall",
              fn: "error.propTypeThrow",
              args: [
                { kind: "strLit", value: "options.signal", type: STRING, loc },
                { kind: "strLit", value: "an instance of AbortSignal", type: STRING, loc },
                { kind: "dynFrom", value: raw, type: DYN, loc },
              ],
              type: ts.isExpressionStatement(call.parent) ? VOID : NETSERVER_T,
              loc,
            };
          }
          lowerer.noLowering(
            `listen option 'signal'`,
            prop,
            "abort-driven close has no lowering yet — port, host, ipv6Only, and reusePort are the supported listen options",
          );
        } else {
          lowerer.noLowering(
            `listen option '${key}'`,
            prop,
            "port, host, ipv6Only, and reusePort are the supported listen options",
          );
        }
      }
      if (port === null) {
        lowerer.noLowering(
          "listen options without a port",
          args[0]!,
          "the supported options object is { port, host?, ipv6Only?, reusePort? } — port 0 binds an ephemeral port",
        );
      }
      port = validatedPort(port);
      host ??= {
        kind: "strLit",
        value: "",
        type: STRING,
        loc,
      }; /* "" = the dual-stack any default */
      v6only ??= boolLit(false, loc);
      const listenOptsFn: IrLibFn =
        reusePort === null ? "net.listenOpts" : "net.listenOptsReusePort";
      const listenOptsCbFn: IrLibFn =
        reusePort === null ? "net.listenOptsCb" : "net.listenOptsReusePortCb";
      if (args.length === 1) {
        return listenResult(
          listenOptsFn,
          reusePort === null
            ? [receiver, port, host, v6only]
            : [receiver, port, host, v6only, reusePort],
        );
      }
      const cbV = lowerOptionalListenCallback(lowerer, args[1]!, loc);
      return listenResult(
        listenOptsCbFn,
        reusePort === null
          ? [receiver, port, host, v6only, cbV]
          : [receiver, port, host, v6only, reusePort, cbV],
      );
    }
    // listen(path[, cb]): a string first argument names a Unix socket
    // (the runtime takes a numeric string as a port, Node's isPipeName).
    if (lowerer.mapTypeOf(lowerer.typeOf(args[0]!))?.kind === "string") {
      if (
        args.length > 2 ||
        args.slice(1).some((node) => listenArgRole(lowerer, node) === "number")
      ) {
        return lowerListenDyn(args);
      }
      const path = lowerer.lowerExprExpecting(args[0]!, STRING);
      if (args.length === 1) return listenResult("net.listenPath", [receiver, path]);
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "listen callbacks",
        0,
        () => false,
        "use ()",
        [],
      );
      return listenResult("net.listenPathCb", [receiver, path, cb]);
    }
    const lowerListenPort = (node: ts.Expression): IrExpr => {
      const value = lowerer.lowerExpr(node);
      return listenPortOf(lowerer, value, portOfUntyped) ?? lowerer.coerceToExpected(value, F64);
    };
    // ([port][, host][, backlog][, cb]), as Node's normalizeArgs and
    // Server.prototype.listen read the arguments: the port is the first, a
    // string second argument is the host, a function last argument is the
    // callback, and undefined or null in any of the three is the absent
    // argument (an unused port, every interface, no callback).
    // A backlog argument (a number anywhere after the port), a non-last
    // function, or a callback with parameters has no typed lane — Node
    // reads those in the runtime. The roles come from the argument types
    // only, so nothing is lowered twice when the call takes that lane.
    const restNodes = args.slice(1);
    const lastRest = restNodes.length > 0 ? restNodes[restNodes.length - 1]! : null;
    const lastRestT = lastRest === null ? null : lowerer.mapTypeOf(lowerer.typeOf(lastRest));
    if (
      restNodes.some((node, i) => {
        const role = listenArgRole(lowerer, node);
        return role === "number" || (role === "func" && i !== restNodes.length - 1);
      }) ||
      (lastRestT !== null && lastRestT.kind === "func" && lastRestT.params.length > 0)
    ) {
      return lowerListenDyn(args);
    }
    const port = untyped
      ? portOfUntyped(lowerer.coerceToExpected(lowerer.lowerExpr(args[0]!), DYN))
      : first?.kind === "f64"
        ? validatedPort(lowerer.lowerExprExpecting(args[0]!, F64))
        : first !== null && first !== undefined && isUnitType(first)
          ? lowerListenPort(args[0]!)
          : validatedPort(lowerListenPort(args[0]!));
    const rest = args.slice(1);
    // The last argument is the callback unless its type says it is the
    // host; a two-argument call has one slot for both readings.
    let cbNode: ts.Expression | undefined;
    if (rest.length > 0) {
      const lastRole = listenArgRole(lowerer, rest[rest.length - 1]!);
      if (rest.length > 1 || lastRole !== "string") cbNode = rest.pop();
    }
    // The host is the second argument; a third before the callback is the
    // backlog, which only its absent spelling reaches here.
    let host: IrExpr | null = null;
    if (rest.length > 0) {
      host =
        lowerer.mapTypeOf(lowerer.typeOf(rest[0]!))?.kind === "string"
          ? lowerer.lowerExprExpecting(rest[0]!, STRING)
          : listenHostOf(lowerer, lowerer.lowerExpr(rest[0]!), rest[0]!);
    }
    if (rest.length > 1) {
      const backlog = lowerer.lowerExpr(rest[1]!);
      if (backlog.kind !== "unitLit" && backlog.kind !== "varRef") {
        lowerer.noLowering(
          "a listen backlog value that is not a literal or a binding",
          rest[1]!,
          "pass a number literal or a number binding (or omit the backlog)",
        );
      }
    }
    // The callback: a function, an optional `(() => void) | undefined`
    // binding (the opts entry takes its nullable closure), or the absent
    // argument.
    let cb: IrExpr | null = null;
    if (cbNode !== undefined) {
      const cbRole = listenArgRole(lowerer, cbNode);
      const cbT = lowerer.mapTypeOf(lowerer.typeOf(cbNode));
      if (cbRole === "unit") {
        const ignored = lowerer.lowerExpr(cbNode);
        if (ignored.kind !== "unitLit" && ignored.kind !== "varRef") {
          lowerer.noLowering(
            "a listen argument that is always undefined or null",
            cbNode,
            "pass the literal, or leave the argument out",
          );
        }
      } else if (cbRole === "func" && cbT?.kind === "union") {
        cb = lowerOptionalListenCallback(lowerer, cbNode, loc);
        host ??= strLit("", loc); /* "" = every interface */
      } else {
        cb = lowerCallbackArg(lowerer, cbNode, "listen callbacks", 0, () => false, "use ()", []).cb;
      }
    }
    if (host !== null) {
      const v6only = boolLit(false, loc);
      return cb === null
        ? listenResult("net.listenOpts", [receiver, port, host, v6only])
        : listenResult("net.listenOptsCb", [receiver, port, host, v6only, cb]);
    }
    return cb === null
      ? listenResult("net.listen", [receiver, port])
      : listenResult("net.listenCb", [receiver, port, cb]);
  }
  if (name === "close") {
    if (args.length > 1) {
      lowerer.noLowering(
        `close with ${args.length} arguments`,
        call,
        "the supported form is close([callback])",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
    const closeResult = (fn: IrLibFn, callArgs: IrExpr[]): IrExpr =>
      chainingResultDiscarded(lowerer, call)
        ? { kind: "libCall", fn, args: callArgs, type: VOID, loc }
        : receiverReturningCall(lowerer, fn, callArgs, NETSERVER_T, loc);
    if (args.length === 0) return closeResult("net.serverClose", [receiver]);
    if (
      lowerer.checker
        .getCallSignatures(lowerer.typeOf(args[0]!))
        .some((sig) => sig.getParameters().length > 0)
    ) {
      // close((err) => ...): undefined once the server closes, or Node's
      // ERR_SERVER_NOT_RUNNING when it was not listening.
      return closeResult("net.serverCloseDyn", [
        receiver,
        lowerSocketDynListener(lowerer, args[0]!, "close callbacks"),
      ]);
    }
    const { cb } = lowerCallbackArg(
      lowerer,
      args[0]!,
      "close callbacks",
      0,
      () => false,
      "use ()",
      [],
    );
    return closeResult("net.serverCloseCb", [receiver, cb]);
  }
  if (name === "addContext" || name === "setSecureContext") {
    // tls.Server's SNI table and default context (scr_tls.c): addContext
    // takes a SecureContext or createSecureContext's options; the runtime
    // throws Node's errors and the fence on a non-TLS server.
    requireStatementPosition(lowerer, call, `server.${name}(...)`);
    const want = name === "addContext" ? 2 : 1;
    if (args.length !== want || args.some(ts.isSpreadElement)) {
      lowerer.noLowering(
        `${name} with ${args.length} arguments`,
        call,
        name === "addContext"
          ? "the form is addContext(servername, context)"
          : "the form is setSecureContext(options)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
    if (name === "setSecureContext") {
      const options = lowerer.lowerExprExpecting(args[0]!, DYN);
      return {
        kind: "libCall",
        fn: "tls.serverSetSecureContext",
        args: [receiver, options],
        type: VOID,
        loc,
      };
    }
    const servername = lowerer.lowerExprExpecting(args[0]!, DYN);
    const context = lowerer.lowerExpr(args[1]!);
    if (context.type.kind === "secureCtx") {
      return {
        kind: "libCall",
        fn: "tls.serverAddContextCtx",
        args: [receiver, servername, context],
        type: VOID,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "tls.serverAddContext",
      args: [receiver, servername, lowerer.coerceInto(args[1]!, context, DYN)],
      type: VOID,
      loc,
    };
  }
  if (name === "getTicketKeys" && args.length === 0) {
    // The server's 48-byte ticket key material: a Buffer, and a fresh
    // copy per call (Node's getter answers independent copies).
    const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
    const value: IrExpr = {
      kind: "libCall",
      fn: "tls.serverGetTicketKeys",
      args: [receiver],
      type: DYN,
      loc,
    };
    const declared = lowerer.mapTypeOf(lowerer.typeOf(call));
    return declared === null || declared.kind === "dyn"
      ? value
      : lowerer.coerceInto(call, value, declared);
  }
  if (name === "setTicketKeys") {
    // Node's validateBuffer ladder runs at runtime (a 48-BYTE view), then
    // the server re-keys: earlier tickets no longer resume.
    requireStatementPosition(lowerer, call, "server.setTicketKeys(...)");
    if (args.length !== 1 || args.some(ts.isSpreadElement)) {
      lowerer.noLowering(
        `setTicketKeys with ${args.length} arguments`,
        call,
        "the form is setTicketKeys(keys)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
    const keys = lowerer.lowerExprExpecting(args[0]!, DYN);
    return {
      kind: "libCall",
      fn: "tls.serverSetTicketKeys",
      args: [receiver, keys],
      type: VOID,
      loc,
    };
  }
  if ((name === "on" || name === "once" || name === "addListener") && args.length === 2) {
    requireStatementPosition(lowerer, call, `server.${name}(...)`);
    const once = boolLit(name === "once", loc);
    const evT = lowerer.typeOf(args[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
    if (event === "tlsClientError") {
      // A failed handshake on a tls or https server: (err, tlsSocket).
      const listener = args[1]!;
      const { cb } = lowerCallbackArgShared(
        lowerer,
        listener,
        "tlsClientError listeners",
        2,
        (p, i) =>
          i === 0 ? p.kind === "object" && p.className === "%Error" : p.kind === "netSocket",
        "use (err, tlsSocket), (err) or ()",
        {
          dynTuple: [ERROR_T, NETSOCKET_T],
          adapt: (c) => voidizedCallback(lowerer, c, locOf(listener)),
        },
      );
      return {
        kind: "libCall",
        fn: "tls.serverOnClientError",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "keylog") {
      // A tls or https server's NSS key-log lines: (line: Buffer). The
      // listener takes the Buffer or nothing; a plain server never fires it.
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "keylog listeners",
        1,
        (p) => p.kind === "bytes" && p.elem === "u8",
        "use (line: Buffer) or ()",
        [DYN],
      );
      return {
        kind: "libCall",
        fn: "tls.serverOnKeylog",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "newListener") {
      // Node's meta event, fired with the event name BEFORE a listener
      // joins its list (a handler that throws abandons the add).
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "newListener listeners",
        1,
        (p) => p.kind === "string",
        "use (event) or ()",
        [STRING],
      );
      return {
        kind: "libCall",
        fn: "net.serverOnNewListener",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "unknownProtocol") {
      const serverType = ts.symbolNameOf(lowerer.typeOf(access.expression).getSymbol());
      if (serverType !== "Http2Server" && serverType !== "Http2SecureServer") {
        lowerer.noLowering(
          `unknownProtocol listeners on a '${serverType}' server`,
          call,
          "only an http2 server has the 'unknownProtocol' event",
        );
      }
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "unknownProtocol listeners",
        1,
        (p) => p.kind === "netSocket",
        "use (socket) or ()",
        [NETSOCKET_T],
      );
      return {
        kind: "libCall",
        fn: "http2.serverOnUnknownProtocol",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "connection" || event === "secureConnection") {
      // 'secureConnection' rides the same list: a TLS server's
      // 'connection' listeners are DEFERRED to handshake completion
      // (scr_net_server_defer_connections), which IS Node's
      // secureConnection timing; on a plain net server the name would
      // never fire in Node either — the runtime entry gates on the
      // deferral flag so the split stays exact.
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        `${event} listeners`,
        1,
        (p) => p.kind === "netSocket",
        "use (socket) or ()",
        [NETSOCKET_T],
      );
      const fn: IrLibFn =
        event === "connection" ? "net.serverOnConnection" : "net.serverOnSecureConnection";
      return { kind: "libCall", fn, args: [receiver, cb, once], type: VOID, loc };
    }
    if (event === "error") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "error listeners",
        1,
        (p) => p.kind === "object" && p.className === "%Error",
        "use (err) or ()",
        [ERROR_T],
      );
      return {
        kind: "libCall",
        fn: "net.serverOnError",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "close") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "close listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: "net.serverOnClose",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "timeout") {
      const timeoutServerType = ts.symbolNameOf(lowerer.typeOf(access.expression).getSymbol());
      if (timeoutServerType === "Http2Server" || timeoutServerType === "Http2SecureServer") {
        /* Node's Http2Server timeout listener hears the SESSION (the
         * server-level timeout arms each accepted session). */
        const { cb: sessionCb } = lowerCallbackArg(
          lowerer,
          args[1]!,
          "server timeout listeners",
          1,
          (p) => p.kind === "http2Session",
          "use (session) or ()",
          [HTTP2SESSION_T],
        );
        return {
          kind: "libCall",
          fn: "http2.serverOnTimeout",
          args: [receiver, sessionCb, once],
          type: VOID,
          loc,
        };
      }
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "timeout listeners",
        1,
        (p) => p.kind === "netSocket",
        "use (socket) or ()",
        [NETSOCKET_T],
      );
      return {
        kind: "libCall",
        fn: "http.serverOnTimeout",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "listening") {
      // The deferred bind emit — listen(port, cb)'s event twin: fires
      // once after a successful listen; late registrations on an
      // already-listening server never fire (Node's once-per-listen).
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "listening listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: "net.serverOnListening",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "checkContinue" || event === "checkExpectation") {
      // Expect handling: these listeners take the request instead of
      // 'request' (checkContinue answers with res.writeContinue()).
      const cb = lowerRequestHandlerArg(lowerer, args[1]!);
      const serverType = ts.symbolNameOf(lowerer.typeOf(access.expression).getSymbol());
      if (
        event === "checkContinue" &&
        (serverType === "Http2Server" || serverType === "Http2SecureServer")
      ) {
        // An h2 server routes Expect: 100-continue to these listeners; its
        // runtime answers 100 itself when there are none.
        return {
          kind: "libCall",
          fn: "http2.serverOnCheckContinue",
          args: [receiver, cb, once],
          type: VOID,
          loc,
        };
      }
      return {
        kind: "libCall",
        fn: "http.serverOnCheck",
        args: [receiver, cb, once, boolLit(event === "checkExpectation", loc)],
        type: VOID,
        loc,
      };
    }
    if (event === "request") {
      // The 'request' event — http.createServer(handler)'s event twin, and
      // the way an http2 allowHTTP1 server (created handler-less) gets its
      // handler. Same (req, res) shapes as the createServer callback; on a
      // server with no HTTP parser (net.createServer) the registration is
      // Node-honest dead weight: the event never fires there either.
      const cb = lowerRequestHandlerArg(lowerer, args[1]!);
      return {
        kind: "libCall",
        fn: "http.serverOnRequest",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "stream") {
      // The h2c server's request event: (stream, headers, flags). The
      // adapter builds the headers record from the pairs the runtime
      // hands over. Dead weight on a non-h2 server (never fires).
      const cb = h2HeadersCallbackAdapter(
        lowerer,
        args[1]!,
        "stream listeners",
        "http2Stream",
        false,
        loc,
      );
      return {
        kind: "libCall",
        fn: "http2.serverOnStream",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "drop") {
      // A connection past maxConnections, with its local and remote
      // addresses.
      return {
        kind: "libCall",
        fn: "net.serverOnDrop",
        args: [receiver, lowerSocketDynListener(lowerer, args[1]!, "drop listeners"), once],
        type: VOID,
        loc,
      };
    }
    if (event === "session") {
      // The h2c server's per-connection session event: (session). The
      // result is voidized; the handle passes by reference.
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "session listeners",
        1,
        (p) => p.kind === "http2Session",
        "use (session) or ()",
        [HTTP2SESSION_T],
      );
      return {
        kind: "libCall",
        fn: "http2.serverOnSession",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "connect") {
      // HTTP CONNECT — the tunneling handover: (req, socket, head), fired
      // INSTEAD of 'request' for CONNECT-method requests (the 'upgrade'
      // machinery's twin; no listener destroys the socket, Node's
      // default). An allowHTTP1 server supplies a raw socket for HTTP/1.1
      // CONNECT and an Http2ServerResponse for valid traditional/extended
      // HTTP/2 CONNECT, so portless's union-typed listener selects the
      // protocol arm with `instanceof net.Socket`.
      const sockParamOk = (t: IrType): boolean => {
        if (t.kind === "netSocket") return true;
        if (t.kind !== "union") return false;
        const def = lowerer.unions.get(t.unionId);
        return !!def && def.arms.some((a) => a.kind === "netSocket");
      };
      /* The h2 arm of the socket slot carries no head bytes, so a listener
       * that serves that arm declares `head` as `Buffer | undefined`; the
       * adapter builds the matching union arm. */
      const headUnionOk = (t: IrType): boolean => {
        if (t.kind !== "union") return false;
        const def = lowerer.unions.get(t.unionId);
        return (
          !!def &&
          def.arms.some((a) => a.kind === "bytes" && a.elem === "u8") &&
          def.arms.some((a) => a.kind === "undefinedT")
        );
      };
      /* An untyped JavaScript listener (dyn parameters) crosses the
       * checked-dynamic boundary with the event's payload, like the request
       * handler does: the socket (or the h2 compatibility response, which
       * the h2 server's CONNECT hands over instead) and the head arrive as
       * dynamic values, so one listener serves both arms. */
      const { cb } = lowerCallbackArgShared(
        lowerer,
        args[1]!,
        "connect listeners",
        3,
        (p, i) =>
          i === 0
            ? p.kind === "httpReq"
            : i === 1
              ? sockParamOk(p)
              : (p.kind === "bytes" && p.elem === "u8") || headUnionOk(p),
        "use (req: IncomingMessage, socket: Socket — or a union carrying the Socket arm, the h2 compat shape, head: Buffer)",
        {
          dynTuple: [HTTPREQ_T, DYN, DYN],
          rejectValueReturn: true,
        },
      );
      /* A listener that serves the h2 arm (the union socket slot) must not
       * declare a bare Buffer head: the h2 arm has none, so the slot would
       * be left without a value. */
      if (
        cb.type.kind === "func" &&
        cb.type.params[1]?.kind === "union" &&
        cb.type.params[2] !== undefined &&
        cb.type.params[2]!.kind === "bytes"
      ) {
        lowerer.unsupported(
          "SC1090",
          args[1]!,
          "connect listeners whose third parameter is a bare Buffer on the h2 arm (declare it as `Buffer | undefined`)",
        );
      }
      return {
        kind: "libCall",
        fn: "http.serverOnConnect",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "upgrade") {
      // The WebSocket handover: (req, socket, head) — Node fires it
      // INSTEAD of 'request' for Connection: upgrade requests, hands the
      // socket over raw with the bytes read past the head, and destroys
      // the socket when no listener exists. Registration works on every
      // server kind (a parserless net server never fires it, like Node).
      /* An untyped JavaScript listener (dyn parameters) crosses the
       * checked-dynamic boundary with the event's (req, socket, head)
       * payload, like the request handler does. */
      const { cb } = lowerCallbackArgShared(
        lowerer,
        args[1]!,
        "upgrade listeners",
        3,
        (p, i) =>
          i === 0
            ? p.kind === "httpReq"
            : i === 1
              ? p.kind === "netSocket"
              : p.kind === "bytes" && p.elem === "u8",
        "use (req: IncomingMessage, socket: Socket, head: Buffer)",
        {
          dynTuple: [HTTPREQ_T, NETSOCKET_T, BYTES_U8],
          rejectValueReturn: true,
        },
      );
      return {
        kind: "libCall",
        fn: "http.serverOnUpgrade",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "dropRequest") {
      // (req, socket): an HTTP/1.1 request past server.maxRequestsPerSocket.
      // The listeners run and the server answers 503 itself, so the
      // connection stays usable for the next (also dropped) request.
      const cb = adaptUntypedListener(lowerer, lowerer.lowerExpr(args[1]!), args[1]!, [
        HTTPREQ_T,
        NETSOCKET_T,
      ]);
      if (cb.type.kind !== "func" || cb.type.ret.kind !== "void" || cb.type.params.length > 2) {
        lowerer.unsupported(
          "SC1090",
          args[1]!,
          "dropRequest listeners with more than two parameters or returning a value (use (req, socket) with a block body)",
        );
      }
      const [req, socket] = cb.type.params;
      if (
        (req !== undefined && req.kind !== "httpReq") ||
        (socket !== undefined && socket.kind !== "netSocket")
      ) {
        lowerer.unsupported(
          "SC1090",
          args[1]!,
          "dropRequest listeners whose parameters are not (req: IncomingMessage, socket: Socket)",
        );
      }
      return {
        kind: "libCall",
        fn: "http.serverOnDropRequest",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "clientError") {
      // (err, socket): a request the parser rejects, or a connection error,
      // goes to the listeners instead of the default answer.
      const cb = adaptUntypedListener(lowerer, lowerer.lowerExpr(args[1]!), args[1]!, [
        ERROR_T,
        NETSOCKET_T,
      ]);
      if (cb.type.kind !== "func" || cb.type.ret.kind !== "void" || cb.type.params.length > 2) {
        lowerer.unsupported(
          "SC1090",
          args[1]!,
          "clientError listeners with more than two parameters or returning a value (use (err, socket) with a block body)",
        );
      }
      const [err, socket] = cb.type.params;
      if (
        (err !== undefined && !(err.kind === "object" && err.className === "%Error")) ||
        (socket !== undefined && socket.kind !== "netSocket")
      ) {
        lowerer.unsupported(
          "SC1090",
          args[1]!,
          "clientError listeners whose parameters are not (err: Error, socket: Socket)",
        );
      }
      return {
        kind: "libCall",
        fn: "http.serverOnClientError",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "sessionError") {
      const cb = lowerer.lowerExpr(args[1]!);
      if (cb.type.kind !== "func" || cb.type.ret.kind !== "void" || cb.type.params.length > 2) {
        lowerer.unsupported(
          "SC1090",
          args[1]!,
          "sessionError listeners with more than two parameters or returning a value",
        );
      }
      const [err, session] = cb.type.params;
      if (
        (err !== undefined && !(err.kind === "object" && err.className === "%Error")) ||
        (session !== undefined && session.kind !== "http2Session")
      ) {
        lowerer.unsupported(
          "SC1090",
          args[1]!,
          "sessionError listeners whose parameters are not (error: Error, session: ServerHttp2Session)",
        );
      }
      return {
        kind: "libCall",
        fn: "http2.serverOnSessionError",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    lowerer.noLowering(
      `server.${name}(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
      args[0]!,
      '"connection", "request", "checkContinue", "checkExpectation", "clientError", "dropRequest", "drop", "stream", "session", "upgrade", "connect", "error", "close", "listening", and "sessionError" are the supported server events (as literals)',
    );
  }
  if ((name === "off" || name === "removeListener") && args.length === 2) {
    // server.off(event, cb): the LAST listener standing for the same
    // function leaves that event's list (Node's removeListener order).
    // Only the event families whose registry keeps a removable list; the
    // rest refuse rather than silently leaving the listener in place.
    requireStatementPosition(lowerer, call, `server.${name}(...)`);
    const evT = lowerer.typeOf(args[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    const netKind = serverEventNetKind(event);
    const httpKind = serverEventHttpKind(event);
    if (netKind === null && httpKind === null) {
      lowerer.noLowering(
        `server.${name}(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
        args[0]!,
        '"error", "close", "listening", "connection", "secureConnection", "timeout", "drop", "newListener", "tlsClientError", "request", "checkContinue", "checkExpectation", "upgrade", "connect", "clientError", and "dropRequest" are the events off/removeListener removes (as literals)',
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
    const listener = lowerer.lowerExpr(args[1]!);
    if (listener.type.kind !== "func") {
      lowerer.unsupported(
        "SC1090",
        args[1]!,
        `server.${name} with a listener that is not a function`,
      );
    }
    return {
      kind: "libCall",
      fn: httpKind !== null ? "http.serverOff" : "net.serverOff",
      args: [receiver, listener, numLit(httpKind ?? netKind!, loc)],
      type: VOID,
      loc,
    };
  }
  if (name === "listeners" && args.length === 1) {
    // server.listeners(event): the event's listeners in registration
    // order, each the function value the program registered (Node's
    // identity), typed as a function array. The event families the
    // runtime keeps a list for; the rest refuse rather than answer an
    // empty array.
    const evT = lowerer.typeOf(args[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    const netKind = serverEventNetKind(event);
    const httpKind = serverEventHttpKind(event);
    if (netKind === null && httpKind === null) {
      lowerer.noLowering(
        `server.listeners(${event === null ? "non-literal event" : `"${event}"`})`,
        args[0]!,
        '"error", "close", "listening", "connection", "secureConnection", "timeout", "drop", "newListener", "tlsClientError", "request", "checkContinue", "checkExpectation", "upgrade", "connect", "clientError", and "dropRequest" are the events listeners() reads (as literals)',
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
    return {
      kind: "libCall",
      fn: httpKind !== null ? "http.serverListeners" : "net.serverListeners",
      args: [receiver, numLit(httpKind ?? netKind!, loc)],
      type: arrayOf(serverEventListenerType(event)),
      loc,
    };
  }
  if (name === "emit") {
    // The demux route: emit("connection", socket) hands an accepted
    // socket to ANOTHER server (portless's first-byte TLS peek). Only
    // the literal "connection" form lowers; Node's boolean result is
    // dropped (statement position required).
    requireStatementPosition(lowerer, call, "server.emit(...)");
    const evT = args.length >= 1 ? lowerer.typeOf(args[0]!) : null;
    const event = evT?.isStringLiteralType() ? evT.value : null;
    if (event !== "connection" || args.length !== 2) {
      lowerer.noLowering(
        `server.emit(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
        call,
        'emit("connection", socket) is the supported emit form (the demux route)',
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
    const sock = lowerer.lowerExpr(args[1]!);
    /* A Duplex rides the connection route too: Node's tls.Server wraps
     * whatever 'connection' hands it in a TLSSocket with the server's own
     * context, so a stream handed to a TLS server runs the server
     * handshake over it. A plain net server has no such wrap; its stream
     * form is a refusal (a socket is what it accepts). */
    const sockClass = sock.type.kind === "object" ? lowerer.classes.get(sock.type.className) : null;
    const sockDuplex = sock.type.kind !== "netSocket" && streamSidesOf(lowerer, sockClass) === "rw";
    if (sock.type.kind !== "netSocket" && !sockDuplex) {
      lowerer.noLowering(
        `emit("connection", …) with a '${lowerer.fmt(sock.type)}' argument`,
        args[1]!,
        "the second argument must be a net socket or a Duplex stream",
      );
    }
    return {
      kind: "libCall",
      fn: sockDuplex ? "tls.serverAcceptDuplex" : "net.serverEmitConnection",
      args: [receiver, sock],
      type: VOID,
      loc,
    };
  }
  if ((name === "ref" || name === "unref") && args.length === 0) {
    // Whether the server keeps the event loop alive; answers the server,
    // Node's chaining.
    const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
    const callArgs = [receiver, boolLit(name === "ref", loc)];
    if (chainingResultDiscarded(lowerer, call)) {
      return { kind: "libCall", fn: "net.serverSetRef", args: callArgs, type: VOID, loc };
    }
    return receiverReturningCall(lowerer, "net.serverSetRef", callArgs, NETSERVER_T, loc);
  }
  if (name === "address") {
    // The full AddressInfo record (the dgram.address materialization).
    // The composed `server.address().port` read already lowered through
    // the property path; this is the record-valued remainder (`const a =
    // server.address()` — the listen-callback shape).
    if (args.length !== 0) {
      lowerer.noLowering(
        `address with ${args.length} arguments`,
        call,
        "address() takes no arguments",
      );
    }
    const result = lowerer.mapTypeOf(lowerer.typeOf(call));
    if (result && isAddressInfoRecord(lowerer, result)) {
      const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
      if (unixListenReachable(lowerer)) {
        // A Unix-socket server's address() is its path, which this record
        // cannot hold: the check throws for one before the record reads.
        const local = lowerer.declareHiddenLocal("%addressServer", NETSERVER_T);
        const server = (): IrExpr => varRef(local.id, NETSERVER_T, loc);
        return {
          kind: "seqExpr",
          stmts: [
            { kind: "varDecl", localId: local.id, init: receiver, loc },
            {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: "net.serverAddressCheck",
                args: [server()],
                type: VOID,
                loc,
              },
              loc,
            },
          ],
          result: { kind: "libCall", fn: "net.serverAddress", args: [server()], type: result, loc },
          type: result,
          loc,
        };
      }
      return { kind: "libCall", fn: "net.serverAddress", args: [receiver], type: result, loc };
    }
    // @types/node's `string | AddressInfo | null`: the record while the
    // server listens (a TCP server never answers the pipe-path string),
    // null otherwise, like Node.
    const arms = result?.kind === "union" ? (lowerer.unions.get(result.unionId)?.arms ?? []) : [];
    const record = arms.find((arm) => isAddressInfoRecord(lowerer, arm));
    const nullTag = result?.kind === "union" ? lowerer.armTag(result.unionId, NULL_T) : -1;
    if (!result || result.kind !== "union" || record === undefined || nullTag < 0) {
      lowerer.noLowering(
        "address() where the result is not the {address, family, port} record",
        call,
        "the AddressInfo shape is the supported result",
      );
    }
    const unionId = result.unionId;
    const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
    const local = lowerer.declareHiddenLocal("%addressServer", NETSERVER_T);
    const server = varRef(local.id, NETSERVER_T, loc);
    const recordArm: IrExpr = {
      kind: "unionWrap",
      unionId,
      tag: lowerer.armTag(unionId, record),
      value: { kind: "libCall", fn: "net.serverAddress", args: [server], type: record, loc },
      type: result,
      loc,
    };
    const stringTag = lowerer.armTag(unionId, STRING);
    let listeningArm: IrExpr = recordArm;
    const stmts: IrStmt[] = [{ kind: "varDecl", localId: local.id, init: receiver, loc }];
    if (stringTag >= 0 && unixListenReachable(lowerer)) {
      // Node answers a Unix-socket server's address() with its path.
      const pathLocal = lowerer.declareHiddenLocal("%addressPath", STRING);
      const path = (): IrExpr => varRef(pathLocal.id, STRING, loc);
      stmts.push({
        kind: "varDecl",
        localId: pathLocal.id,
        init: { kind: "libCall", fn: "net.serverUnixPath", args: [server], type: STRING, loc },
        loc,
      });
      listeningArm = {
        kind: "ternary",
        cond: {
          kind: "strEq",
          negated: true,
          left: path(),
          right: strLit("", loc),
          type: BOOL,
          loc,
        },
        then: { kind: "unionWrap", unionId, tag: stringTag, value: path(), type: result, loc },
        else_: recordArm,
        type: result,
        loc,
      };
    }
    return {
      kind: "seqExpr",
      stmts,
      result: {
        kind: "ternary",
        cond: { kind: "libCall", fn: "net.serverListening", args: [server], type: BOOL, loc },
        then: listeningArm,
        else_: {
          kind: "unionWrap",
          unionId,
          tag: nullTag,
          value: { kind: "unitLit", unit: "null", type: NULL_T, loc },
          type: result,
          loc,
        },
        type: result,
        loc,
      },
      type: result,
      loc,
    };
  }
  lowerer.noLowering(
    `Server.${name}`,
    call,
    'listen, close, address().port, emit("connection", socket), and on/once of connection/request/upgrade/error/close/listening/sessionError are the supported Server members',
    lowerer.checker.getSymbolAtLocation(access.name),
  );
}

/** Whether a setEncoding call can reach some net.Socket in this program:
 * `x.setEncoding(...)` or `x["setEncoding"](...)` where `x` is a socket
 * or an untyped value. Sockets that never get an encoding keep the Buffer
 * chunk path; with one, Node's 'data' chunks are strings. */
function socketEncodingReachable(lowerer: Lowerer): boolean {
  if (lowerer.socketEncodingReachable !== null) return lowerer.socketEncodingReachable;
  let reachable = false;
  for (const file of lowerer.program.getImplementationSourceFiles()) {
    if (!ts.sourceTextIncludes(file, "setEncoding")) continue;
    ts.walkPreorder(file, (node) => {
      if (reachable) return "skip";
      if (!ts.isCallExpression(node)) return undefined;
      const callee = node.expression;
      const receiver =
        ts.isPropertyAccessExpression(callee) && callee.name.text === "setEncoding"
          ? callee.expression
          : ts.isElementAccessExpression(callee) &&
              ts.isStringLiteralLike(callee.argumentExpression) &&
              callee.argumentExpression.text === "setEncoding"
            ? callee.expression
            : null;
      if (receiver === null) return undefined;
      const kind = lowerer.mapTypeOf(lowerer.checker.getTypeAtLocation(receiver))?.kind;
      if (kind === undefined || kind === "netSocket" || kind === "dyn") reachable = true;
      return undefined;
    });
    if (reachable) break;
  }
  lowerer.socketEncodingReachable = reachable;
  return reachable;
}

/** Whether the object literal `arg` carries a `handle` member that may be a
 * net.BoundSocket: an inline `{ handle: boundSocket }` (the lowering adopts
 * it through net.listenBound) or a `handle` naming an untyped value, which
 * the runtime adopts when it is one. */
function listenHandleReachable(lowerer: Lowerer, arg: ts.Expression): boolean {
  if (!ts.isObjectLiteralExpression(arg)) return false;
  for (const prop of arg.properties.nodes) {
    let value: ts.Expression | null = null;
    if (ts.isShorthandPropertyAssignment(prop)) {
      if (prop.name.text === "handle") value = prop.name as ts.Expression;
    } else if (
      ts.isPropertyAssignment(prop) &&
      (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) &&
      prop.name.text === "handle"
    ) {
      value = prop.initializer;
    }
    if (value === null) continue;
    if (netBoundSocketValue(lowerer, value)) return true;
    const kind = lowerer.mapTypeOf(lowerer.checker.getTypeAtLocation(value))?.kind;
    if (kind === undefined || kind === "dyn") return true;
  }
  return false;
}

/** Whether some server in the program may listen on a Unix socket: a
 * `.listen(x, ...)` call on a server (or an untyped value) whose first
 * argument is string-typed, is a net.BoundSocket (which may have been
 * bound to a path), is a `{ handle }` bag that names one, or is a shape the
 * lowering hands to the runtime ladder (untyped, a union, a record
 * variable). Only then does address() check for the socket path, so other
 * programs keep the record-only lowering. */
function unixListenReachable(lowerer: Lowerer): boolean {
  if (lowerer.unixListenReachable !== null) return lowerer.unixListenReachable;
  let reachable = false;
  for (const file of lowerer.program.getImplementationSourceFiles()) {
    if (!ts.sourceTextIncludes(file, "listen")) continue;
    ts.walkPreorder(file, (node) => {
      if (reachable) return "skip";
      if (!ts.isCallExpression(node) || node.arguments.nodes.length === 0) return undefined;
      const callee = node.expression;
      if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "listen") return undefined;
      const kind = lowerer.mapTypeOf(lowerer.checker.getTypeAtLocation(callee.expression))?.kind;
      if (kind !== undefined && kind !== "netServer" && kind !== "dyn") return undefined;
      const first = node.arguments.nodes[0]!;
      const arg = lowerer.mapTypeOf(lowerer.checker.getTypeAtLocation(first));
      // Only a string-typed argument lowers to listen(path) (an untyped
      // one checks into a port); a BoundSocket may carry a path, and so may
      // a `{ handle }` object literal that names one. An argument whose
      // shape the lowering does not know — an untyped value, a union, or a
      // type the mapper does not carry — takes the runtime ladder, which
      // adopts a BoundSocket or a path when the value is one, and a record
      // variable that carries a `handle` is only expressible through one.
      if (
        arg == null ||
        arg.kind === "string" ||
        arg.kind === "dyn" ||
        arg.kind === "union" ||
        netBoundSocketValue(lowerer, first) ||
        listenHandleReachable(lowerer, first)
      )
        reachable = true;
      return undefined;
    });
    if (reachable) break;
  }
  lowerer.unixListenReachable = reachable;
  return reachable;
}

/** An inline 'data' listener whose chunk parameter is typed Buffer, for a
 * socket that may have an encoding set: the chunk binds as a checked
 * dynamic value, so the body sees what Node passes (a string after
 * setEncoding, a Buffer otherwise) whatever the annotation says. Null
 * for other listener shapes. */
function lowerEncodedDataListener(lowerer: Lowerer, node: ts.Expression): IrExpr | null {
  let fn = node;
  while (ts.isParenthesizedExpression(fn)) fn = fn.expression;
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return null;
  if (fn.parameters.nodes.length !== 1) return null;
  const param = fn.parameters.nodes[0]!;
  if (!ts.isIdentifier(param.name) || param.initializer || param.dotDotDotToken) return null;
  const symbol = lowerer.checker.getSymbolAtLocation(param.name);
  if (symbol === undefined) return null;
  const previousBinding = lowerer.runtimeOptionalBindingTypes.get(symbol);
  const previousImplicit = lowerer.implicitParamTypes;
  const implicit = new Map(previousImplicit ?? []);
  implicit.set(symbol, lowerer.checker.getUnknownType());
  lowerer.runtimeOptionalBindingTypes.set(symbol, DYN);
  lowerer.implicitParamTypes = implicit;
  try {
    return lowerer.lowerExpr(fn);
  } finally {
    if (previousBinding === undefined) lowerer.runtimeOptionalBindingTypes.delete(symbol);
    else lowerer.runtimeOptionalBindingTypes.set(symbol, previousBinding);
    lowerer.implicitParamTypes = previousImplicit;
  }
}

/** Method calls on net.Socket receivers: write/end/destroy/pipe and
 * on/once("data" | "end" | "close" | "error" | "connect"). Null for
 * other receivers. */
function lowerNetSocketMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "netSocket") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const name = access.name.text;
  const loc = locOf(call);
  const args = call.arguments.nodes;
  if (name === "connect") {
    // socket.connect(port[, host][, connectListener]) and
    // socket.connect(path[, connectListener]) start the dial on an idle
    // socket; connect() with no arguments throws Node's ERR_MISSING_ARGS
    // at the call. The options-record form still has no lowering.
    if (args.length === 0) {
      const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
      return {
        kind: "libCall",
        fn: "net.sockConnectMissing",
        args: [receiver],
        type: VOID,
        loc,
      };
    } else if (args.length > 3) {
      lowerer.noLowering(
        `connect with ${args.length} arguments`,
        call,
        "the form is connect(port[, host][, connectListener])",
      );
    }
    const firstT = lowerer.mapTypeOf(lowerer.typeOf(args[0]!));
    if (firstT !== null && firstT.kind === "string") {
      // socket.connect(string[, ...]): the string is Node's port-or-path
      // argument — a numeric string (and the empty/out-of-range ladders)
      // is the TCP port, everything else a Unix socket path — so the
      // runtime classifies it with Node's own rule and throws the same
      // ERR_SOCKET_BAD_PORT synchronously. Node evaluates EVERY argument,
      // and the callback slot is the last argument when three are given and
      // the second otherwise; a slot that is not statically a function is
      // evaluated here and handed to the runtime, which registers it when
      // its run-time value is a function.
      const dynValue = (node: ts.Expression): IrExpr => {
        const v = lowerer.lowerExpr(node);
        return v.type.kind === "dyn"
          ? v
          : { kind: "dynFrom", value: v, type: DYN, loc: locOf(node) };
      };
      const absent = dynUndefinedExpr(loc);
      const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
      const target = dynValue(args[0]!);
      const slot = args.length >= 2 ? args[args.length - 1]! : undefined;
      const slotT = slot !== undefined ? lowerer.mapTypeOf(lowerer.typeOf(slot)) : null;
      const slotIsListener = slotT !== null && slotT.kind === "func";
      const middle = args.length === 3 ? dynValue(args[1]!) : absent;
      const last = slot !== undefined && !slotIsListener ? dynValue(slot) : absent;
      if (!slotIsListener) {
        return receiverReturningCall(
          lowerer,
          "net.sockConnectPath",
          [receiver, target, middle, last],
          NETSOCKET_T,
          loc,
        );
      }
      const { cb } = lowerCallbackArg(
        lowerer,
        slot!,
        "connect listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return receiverReturningCall(
        lowerer,
        "net.sockConnectPathCb",
        [receiver, target, middle, last, cb],
        NETSOCKET_T,
        loc,
      );
    }
    if (firstT !== null && firstT.kind === "record" && ts.isObjectLiteralExpression(args[0]!)) {
      /* socket.connect({ port[, host] }[, connectListener]): the options
       * spelling of the (port, host) form, over literal keys. Any other
       * option key keeps the fence with its own name. */
      const opts = args[0]!;
      let portProp: ts.PropertyAssignment | ts.ShorthandPropertyAssignment | undefined;
      for (const prop of opts.properties.nodes) {
        const named = ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop);
        const key =
          named && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
            ? prop.name.text
            : null;
        if (!named || key === null) {
          lowerer.noLowering(
            "connect options with dynamic keys or spreads",
            prop,
            "the modelled form is connect({ port[, host] }[, connectListener])",
          );
        }
        const entry = prop as ts.PropertyAssignment | ts.ShorthandPropertyAssignment;
        if (key === "port") portProp = entry;
        else if (key !== "host")
          lowerer.noLowering(
            `connect with the '${key}' option`,
            prop,
            "the modelled form is connect({ port[, host] }[, connectListener])",
          );
      }
      if (portProp === undefined) {
        lowerer.noLowering(
          "connect options without 'port'",
          opts,
          "the modelled form is connect({ port[, host] }[, connectListener])",
        );
      }
      if (args.length > 2) {
        lowerer.noLowering(
          `connect with ${args.length} arguments`,
          call,
          "the form is connect({ port[, host] }[, connectListener])",
        );
      }
      const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
      const lowerOpt = (prop: ts.PropertyAssignment | ts.ShorthandPropertyAssignment): IrExpr =>
        ts.isPropertyAssignment(prop)
          ? lowerer.lowerExpr(prop.initializer as ts.Expression)
          : lowerer.lowerShorthandValue(prop);
      /* Node evaluates the options object's properties in the order they are
       * written, with the listener argument after them. The call's arguments
       * are (receiver, port, host, connectListener), so a 'host' written
       * before 'port' evaluates into a hidden local first and passes by
       * reference. */
      let portValue: IrExpr | undefined;
      let hostValue: IrExpr | undefined;
      let hostWrittenFirst = false;
      for (const prop of opts.properties.nodes) {
        const entry = prop as ts.PropertyAssignment | ts.ShorthandPropertyAssignment;
        const key =
          ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name) ? entry.name.text : null;
        if (key !== "port" && key !== "host") continue;
        const value = lowerOpt(entry);
        if (key === "port") {
          if (value.type.kind !== "f64") {
            lowerer.noLowering(
              `a connect 'port' of '${lowerer.fmt(value.type)}' values`,
              opts,
              "the port is a number here",
            );
          }
          portValue = value;
        } else {
          if (value.type.kind !== "string") {
            lowerer.noLowering(
              `a connect 'host' of '${lowerer.fmt(value.type)}' values`,
              opts,
              "the host is a string here",
            );
          }
          hostValue = value;
          hostWrittenFirst = portValue === undefined;
        }
      }
      /* The 'port' key is required, which the pass above refused without. */
      let port = portValue!;
      let host: IrExpr = hostValue ?? { kind: "strLit", value: "localhost", type: STRING, loc };
      if (hostValue !== undefined && hostWrittenFirst) {
        const slot = lowerer.declareHiddenLocal("%connectHost", STRING);
        slot.mutable = true;
        port = {
          kind: "seqExpr",
          stmts: [{ kind: "varDecl", localId: slot.id, init: hostValue, loc: hostValue.loc }],
          result: port,
          type: port.type,
          loc,
        };
        host = varRef(slot.id, STRING, hostValue.loc);
      }
      const listener = args.length === 2 ? args[1]! : undefined;
      if (listener === undefined) {
        return receiverReturningCall(
          lowerer,
          "net.sockConnect",
          [receiver, port, host],
          NETSOCKET_T,
          loc,
        );
      }
      const { cb } = lowerCallbackArg(
        lowerer,
        listener,
        "connect listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return receiverReturningCall(
        lowerer,
        "net.sockConnectCb",
        [receiver, port, host, cb],
        NETSOCKET_T,
        loc,
      );
    }
    if (firstT === null || firstT.kind !== "f64") {
      lowerer.noLowering(
        `connect(${firstT === null ? "a dynamic value" : lowerer.fmt(firstT)})`,
        call,
        "this surface lowers connect(port[, host][, connectListener]), connect({ port[, host] }[, connectListener]) and connect(path[, connectListener])",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const port = lowerer.lowerExprExpecting(args[0]!, F64);
    let hostNode: ts.Expression | undefined;
    let cbNode: ts.Expression | undefined;
    if (args.length === 2) {
      if (lowerer.mapTypeOf(lowerer.typeOf(args[1]!))?.kind === "string") hostNode = args[1];
      else cbNode = args[1];
    } else if (args.length === 3) {
      hostNode = args[1];
      cbNode = args[2];
    }
    const host: IrExpr = hostNode
      ? lowerer.lowerExprExpecting(hostNode, STRING)
      : { kind: "strLit", value: "localhost", type: STRING, loc };
    if (!cbNode) {
      return receiverReturningCall(
        lowerer,
        "net.sockConnect",
        [receiver, port, host],
        NETSOCKET_T,
        loc,
      );
    }
    const { cb } = lowerCallbackArg(
      lowerer,
      cbNode,
      "connect listeners",
      0,
      () => false,
      "use ()",
      [],
    );
    return receiverReturningCall(
      lowerer,
      "net.sockConnectCb",
      [receiver, port, host, cb],
      NETSOCKET_T,
      loc,
    );
  }
  if ((name === "ref" || name === "unref") && args.length === 0) {
    // Whether the socket keeps the event loop alive; answers the socket,
    // Node's chaining.
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const callArgs = [receiver, boolLit(name === "ref", loc)];
    if (chainingResultDiscarded(lowerer, call)) {
      return { kind: "libCall", fn: "net.sockSetRef", args: callArgs, type: VOID, loc };
    }
    return receiverReturningCall(lowerer, "net.sockSetRef", callArgs, NETSOCKET_T, loc);
  }
  if (name === "exportKeyingMaterial" && (args.length === 2 || args.length === 3)) {
    // The provider's TLS exporter; the runtime runs Node's validation
    // ladder and answers a Buffer.
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const length = lowerer.lowerExprExpecting(args[0]!, DYN);
    const label = lowerer.lowerExprExpecting(args[1]!, DYN);
    const context =
      args.length === 3 ? lowerer.lowerExprExpecting(args[2]!, DYN) : dynUndefinedExpr(loc);
    return {
      kind: "libCall",
      fn: "tls.sockExportKeyingMaterial",
      args: [receiver, length, label, context, boolLit(args.length === 3, loc)],
      type: BYTES_U8,
      loc,
    };
  }
  if (name === "getSession" && args.length === 0) {
    // The session a resumption would use: a Buffer, or null while the
    // handshake has none yet.
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const value: IrExpr = {
      kind: "libCall",
      fn: "tls.sockDynMember",
      args: [receiver, numLit(1, loc)],
      type: DYN,
      loc,
    };
    const declared = lowerer.mapTypeOf(lowerer.typeOf(call));
    return declared === null || declared.kind === "dyn"
      ? value
      : lowerer.coerceInto(call, value, declared);
  }
  if (name === "disableRenegotiation" && args.length === 0) {
    // Renegotiation is off by default here: the call is a no-op, as it is
    // under TLS 1.3 in Node.
    requireStatementPosition(lowerer, call, "socket.disableRenegotiation()");
    // No effect at run time, but the receiver is still evaluated (its
    // exceptions surface, as in Node) — the call itself answers void.
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    return {
      kind: "libCall",
      fn: "tls.sockDisableRenegotiation",
      args: [receiver],
      type: VOID,
      loc,
    };
  }
  if (name === "write" || name === "end") {
    // write() answers Node's backpressure boolean; end() answers the
    // socket (Node's chaining).
    const resultOf = (fn: IrLibFn, callArgs: IrExpr[]): IrExpr =>
      name === "write"
        ? { kind: "libCall", fn, args: callArgs, type: BOOL, loc }
        : receiverReturningCall(lowerer, fn, callArgs, NETSOCKET_T, loc);
    // write(chunk, encoding) and end(chunk, encoding): a string chunk is
    // encoded like Buffer.from's (Node's ladder; an unknown name throws
    // ERR_UNKNOWN_ENCODING catchably at run time), and a Buffer chunk
    // ignores the encoding exactly as Node does.
    if (args.length === 2) {
      const encNodeT = lowerer.typeOf(args[1]!);
      const encT = lowerer.mapTypeOf(encNodeT);
      /* The compile-time fast paths below skip evaluating the encoding
       * expression, so only a SYNTACTIC literal may take them: a value whose
       * type happens to be a string-literal type (a call to a helper with a
       * literal return type, a const) must still be evaluated for its side
       * effects and errors, exactly as Node evaluates the argument. */
      const literalEnc =
        ts.isStringLiteral(args[1]!) || ts.isNoSubstitutionTemplateLiteral(args[1]!)
          ? args[1]!.text
          : null;
      const chunkT = lowerer.mapTypeOf(lowerer.typeOf(args[0]!));
      if (encT !== null && encT.kind === "string" && chunkT !== null) {
        const socket = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
        if (chunkT.kind === "string") {
          const data = lowerer.lowerExprExpecting(args[0]!, STRING);
          // a literal utf8 spelling is the plain write: the string's UTF-8
          // bytes are what the wire carries either way
          if (literalEnc === "utf8" || literalEnc === "utf-8") {
            return resultOf(name === "write" ? "net.sockWrite" : "net.sockEndStr", [socket, data]);
          }
          const enc = lowerer.lowerExprExpecting(args[1]!, STRING);
          return resultOf(name === "write" ? "net.sockWriteEnc" : "net.sockEndEnc", [
            socket,
            data,
            enc,
          ]);
        }
        if (chunkT.kind === "bytes" && chunkT.elem === "u8") {
          const chunk = lowerer.lowerExpr(args[0]!);
          // a literal encoding Writable accepts (Buffer.isEncoding, or the
          // exact "buffer"/"" spellings) needs no run-time validation
          if (
            literalEnc !== null &&
            (literalEnc === "buffer" ||
              literalEnc === "" ||
              knownBufEncoding(literalEnc) !== undefined)
          ) {
            return resultOf(name === "write" ? "net.sockWriteBytes" : "net.sockEndBytes", [
              socket,
              chunk,
            ]);
          }
          const enc = lowerer.lowerExprExpecting(args[1]!, STRING);
          return resultOf(name === "write" ? "net.sockWriteBytesEnc" : "net.sockEndBytesEnc", [
            socket,
            chunk,
            enc,
          ]);
        }
      }
    }
    // A trailing callback: write's runs once the data is flushed (with
    // null for the error), end's once the socket finishes ('finish').
    const last = args.length > 0 ? args[args.length - 1]! : null;
    if (
      last !== null &&
      args.length <= 2 &&
      (name === "end" || args.length === 2) &&
      lowerer.checker.getCallSignatures(lowerer.typeOf(last)).length > 0
    ) {
      const sockLocal = lowerer.declareHiddenLocal("%sockCb", NETSOCKET_T);
      const stmts: IrStmt[] = [
        {
          kind: "varDecl",
          localId: sockLocal.id,
          init: coerceToHandle(lowerer, access.expression, NETSOCKET_T),
          loc,
        },
      ];
      const receiver = (): IrExpr => ({
        kind: "varRef",
        localId: sockLocal.id,
        type: NETSOCKET_T,
        loc,
      });
      const dataNode = args.length === 2 ? args[0]! : null;
      let main: IrExpr = resultOf("net.sockEnd", [receiver()]);
      if (dataNode !== null) {
        const data = lowerer.lowerExpr(dataNode);
        const fn: IrLibFn | null =
          data.type.kind === "string"
            ? name === "write"
              ? "net.sockWrite"
              : "net.sockEndStr"
            : data.type.kind === "bytes" && data.type.elem === "u8"
              ? name === "write"
                ? "net.sockWriteBytes"
                : "net.sockEndBytes"
              : data.type.kind === "dyn"
                ? name === "write"
                  ? "net.sockWriteDyn"
                  : "net.sockEndDyn"
                : null;
        if (fn === null) {
          lowerer.noLowering(
            `${name} of '${lowerer.fmt(data.type)}' data`,
            dataNode,
            NARROW_DATA_HINT,
          );
        }
        main = resultOf(fn, [receiver(), data]);
      }
      const cb = lowerer.lowerExpr(last);
      let register: IrExpr;
      if (cb.type.kind === "func" && cb.type.params.length === 0 && cb.type.ret.kind === "void") {
        register = {
          kind: "libCall",
          fn: name === "write" ? "net.sockOnWriteFlush" : "net.sockOnFinish",
          args: [receiver(), cb],
          type: VOID,
          loc,
        };
      } else {
        register = {
          kind: "libCall",
          fn: name === "write" ? "net.sockOnWriteFlushDyn" : "net.sockOnFinishDyn",
          args: [receiver(), lowerSocketDynListener(lowerer, last, `${name} callbacks`)],
          type: VOID,
          loc,
        };
      }
      if (name === "write") {
        // write(data, cb): the data is written, the callback registered,
        // and the backpressure answer is the value.
        const okLocal = lowerer.declareHiddenLocal("%sockWriteOk", BOOL);
        stmts.push(
          { kind: "varDecl", localId: okLocal.id, init: main, loc },
          { kind: "exprStmt", expr: register, loc },
        );
        return {
          kind: "seqExpr",
          stmts,
          result: { kind: "varRef", localId: okLocal.id, type: BOOL, loc },
          type: BOOL,
          loc,
        };
      }
      // end(data?, cb): the data is written, the finish listener
      // registers, and the socket is the answer.
      const sockRet = lowerer.declareHiddenLocal("%sockEndRet", NETSOCKET_T);
      stmts.push(
        { kind: "varDecl", localId: sockRet.id, init: main, loc },
        { kind: "exprStmt", expr: register, loc },
      );
      return {
        kind: "seqExpr",
        stmts,
        result: { kind: "varRef", localId: sockRet.id, type: NETSOCKET_T, loc },
        type: NETSOCKET_T,
        loc,
      };
    }
    const maxArgs = name === "write" ? 1 : 1;
    const minArgs = name === "write" ? 1 : 0;
    if (args.length < minArgs || args.length > maxArgs) {
      lowerer.noLowering(
        `${name} with ${args.length} arguments`,
        call,
        name === "write"
          ? "the supported form is write(data) — one string or Buffer"
          : "the supported forms are end() and end(data)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    if (args.length === 0) {
      return resultOf("net.sockEnd", [receiver]);
    }
    const data = lowerer.lowerExpr(args[0]!);
    if (data.type.kind === "string") {
      const fn: IrLibFn = name === "write" ? "net.sockWrite" : "net.sockEndStr";
      return resultOf(fn, [receiver, data]);
    }
    if (data.type.kind === "bytes" && data.type.elem === "u8") {
      const fn: IrLibFn = name === "write" ? "net.sockWriteBytes" : "net.sockEndBytes";
      return resultOf(fn, [receiver, data]);
    }
    if (data.type.kind === "dyn") {
      // An untyped JS payload (a helper's parameter): the runtime
      // dispatches STR/BYTES and throws Node's chunk TypeError otherwise.
      const fn: IrLibFn = name === "write" ? "net.sockWriteDyn" : "net.sockEndDyn";
      return resultOf(fn, [receiver, data]);
    }
    lowerer.noLowering(
      `${name} of '${lowerer.fmt(data.type)}' data`,
      args[0] ?? call,
      NARROW_DATA_HINT,
    );
  }
  if (name === "destroy") {
    // The error payload form is not lowered yet; the plain destroy answers
    // the socket, Node's chaining.
    if (args.length !== 0) {
      lowerer.noLowering(
        `destroy with ${args.length} arguments`,
        call,
        "destroy() takes no arguments here",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    if (chainingResultDiscarded(lowerer, call)) {
      return { kind: "libCall", fn: "net.sockDestroy", args: [receiver], type: VOID, loc };
    }
    return receiverReturningCall(lowerer, "net.sockDestroy", [receiver], NETSOCKET_T, loc);
  }
  if (name === "setEncoding") {
    // The req twin: a string encoding flips 'data' delivery to strings;
    // a missing encoding is 'utf8' (StringDecoder's default). Answers the
    // socket, Node's chaining.
    if (args.length > 1) {
      lowerer.noLowering(
        `setEncoding with ${args.length} arguments`,
        call,
        "the supported form is setEncoding([encoding])",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const argT = args.length === 0 ? null : lowerer.mapTypeOf(lowerer.typeOf(args[0]!));
    let fn: IrLibFn = "net.sockSetEncoding";
    let enc: IrExpr;
    if (args.length === 0 || argT?.kind === "string") {
      enc = args.length === 0 ? strLit("utf8", loc) : lowerer.lowerExprExpecting(args[0]!, STRING);
    } else {
      // An untyped, explicit-undefined, optional or plainly wrong encoding:
      // the runtime applies Node's missing-means-utf8 default and throws its
      // argument TypeError for a non-string, as StringDecoder does.
      fn = "net.sockSetEncodingDyn";
      enc = lowerer.lowerExprExpecting(args[0]!, DYN);
    }
    const callArgs = [receiver, enc];
    if (chainingResultDiscarded(lowerer, call)) {
      return { kind: "libCall", fn, args: callArgs, type: VOID, loc };
    }
    return receiverReturningCall(lowerer, fn, callArgs, NETSOCKET_T, loc);
  }
  if (name === "setTimeout") {
    // The idle timeout (< 0 or NaN disables it); Node answers the socket, its
    // chaining.
    if (args.length !== 1 && args.length !== 2) {
      lowerer.noLowering(
        `setTimeout with ${args.length} arguments`,
        call,
        "the supported forms are setTimeout(ms) and setTimeout(ms, callback)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const ms = lowerer.lowerExprExpecting(args[0]!, F64);
    if (args.length === 2) {
      // Node adds the callback as a once('timeout') listener (removes it
      // for 0); msecs is checked first either way.
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "setTimeout callbacks",
        0,
        () => false,
        "use ()",
        [],
      );
      return receiverReturningCall(
        lowerer,
        "net.sockSetTimeoutCb",
        [receiver, ms, cb],
        NETSOCKET_T,
        loc,
      );
    }
    return receiverReturningCall(lowerer, "net.sockSetTimeout", [receiver, ms], NETSOCKET_T, loc);
  }
  if (name === "setKeepAlive") {
    // SO_KEEPALIVE plus the tuning knobs, coerced as Node's
    // node::TCPWrap::SetKeepAlive does: Boolean(enable), ~~(delay/1000)
    // seconds, and interval/count only when not undefined. Missing arguments
    // are undefined, and an options object takes its fields instead. Answers
    // the socket, Node's chaining.
    if (args.length > 4) {
      lowerer.noLowering(
        `setKeepAlive with ${args.length} arguments`,
        call,
        "the form is setKeepAlive(enable?, initialDelay?, interval?, count?)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const callArgs: IrExpr[] = [receiver];
    for (let i = 0; i < 4; i++) {
      const arg = args[i];
      callArgs.push(
        arg === undefined ? dynUndefinedExpr(loc) : lowerer.lowerExprExpecting(arg, DYN),
      );
    }
    return { kind: "libCall", fn: "net.sockSetKeepAlive", args: callArgs, type: NETSOCKET_T, loc };
  }
  if (name === "pause" || name === "resume") {
    // Flow control (the struct's flag comments in scr_net.c): pause holds
    // reads off — kernel/TCP backpressure is the buffer; resume flows
    // (and discards sans listeners, so 'end' is reachable). Both answer
    // the socket, Node's chaining.
    if (args.length !== 0) {
      lowerer.noLowering(`${name} with ${args.length} arguments`, call, `the form is ${name}()`);
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const fn: IrLibFn = name === "pause" ? "net.sockPause" : "net.sockResume";
    return { kind: "libCall", fn, args: [receiver], type: NETSOCKET_T, loc };
  }
  if (name === "setNoDelay") {
    // TCP_NODELAY on the live fd; missing/undefined means true (Node).
    // Answers the socket, Node's chaining.
    if (args.length > 1) {
      lowerer.noLowering(
        `setNoDelay with ${args.length} arguments`,
        call,
        "the form is setNoDelay(noDelay?)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const enable: IrExpr =
      args.length === 1 ? lowerer.lowerExprExpecting(args[0]!, DYN) : dynUndefinedExpr(loc);
    return {
      kind: "libCall",
      fn: "net.sockSetNoDelay",
      args: [receiver, enable],
      type: NETSOCKET_T,
      loc,
    };
  }
  if (
    (name === "getProtocol" || name === "getCipher" || name === "getTLSTicket") &&
    args.length === 0
  ) {
    // TLSSocket.getProtocol(): "TLSv1.2"/"TLSv1.3" or null;
    // getCipher(): { name, standardName, version }; getTLSTicket(): the
    // received session ticket as a Buffer, or undefined.
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const value: IrExpr = {
      kind: "libCall",
      fn:
        name === "getProtocol"
          ? "tls.sockGetProtocol"
          : name === "getCipher"
            ? "tls.sockGetCipher"
            : "tls.sockGetTlsTicket",
      args: [receiver],
      type: DYN,
      loc,
    };
    const declared = lowerer.mapTypeOf(lowerer.typeOf(call));
    if (declared === null || declared.kind === "dyn") return value;
    const nullable =
      name === "getCipher"
        ? (lowerer.withNullArmOf(lowerer.withUndefinedArm(declared)) ?? declared)
        : declared;
    return lowerer.coerceInto(call, value, nullable);
  }
  if (name === "getEphemeralKeyInfo" && args.length === 0) {
    // TLSSocket.getEphemeralKeyInfo(): an object, or null server-side and
    // before the handshake (the checked-dynamic shape Node declares).
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const value: IrExpr = {
      kind: "libCall",
      fn: "tls.sockEphemeralKeyInfo",
      args: [receiver],
      type: DYN,
      loc,
    };
    const declared = lowerer.mapTypeOf(lowerer.typeOf(call));
    return declared === null || declared.kind === "dyn"
      ? value
      : lowerer.coerceInto(call, value, declared);
  }
  if (name === "setMaxSendFragment") {
    if (args.length !== 1) {
      lowerer.noLowering(
        `setMaxSendFragment with ${args.length} arguments`,
        call,
        "the form is setMaxSendFragment(size)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const size = lowerer.lowerExprExpecting(args[0]!, F64);
    return {
      kind: "libCall",
      fn: "tls.sockSetMaxFragment",
      args: [receiver, size],
      type: BOOL,
      loc,
    };
  }
  {
    const certificate = lowerTlsCertificateCall(lowerer, call, name, () =>
      coerceToHandle(lowerer, access.expression, NETSOCKET_T),
    );
    if (certificate) return certificate;
  }
  if (name === "isSessionReused" && args.length === 0) {
    // TLSSocket.isSessionReused(): whether the handshake that stands
    // resumed a session (the peer's ticket, or the session this client
    // offered with tls.connect's session option).
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    return {
      kind: "libCall",
      fn: "tls.sockIsSessionReused",
      args: [receiver],
      type: BOOL,
      loc,
    };
  }
  if (name === "setSession") {
    // TLSSocket.setSession(session): Node converts a string from latin1,
    // then the engine offers the bytes if the handshake has not started
    // (and ignores what it cannot decode).
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const session =
      args.length > 0
        ? lowerer.coerceToExpected(lowerer.lowerExpr(args[0]!), DYN)
        : dynUndefinedExpr(loc);
    return {
      kind: "libCall",
      fn: "tls.sockSetSession",
      args: [receiver, session],
      type: VOID,
      loc,
    };
  }
  if (name === "resetAndDestroy") {
    // An RST close; a connecting socket resets once it connects. Answers
    // the socket, Node's chaining.
    if (args.length !== 0) {
      lowerer.noLowering(
        `resetAndDestroy with ${args.length} arguments`,
        call,
        "the form is resetAndDestroy()",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    return {
      kind: "libCall",
      fn: "net.sockResetAndDestroy",
      args: [receiver],
      type: NETSOCKET_T,
      loc,
    };
  }
  if (name === "address") {
    // { address, family, port } or {} (connecting or destroyed): the
    // declared AddressInfo | {} maps to a dyn value.
    if (args.length !== 0) {
      lowerer.noLowering(
        `address with ${args.length} arguments`,
        call,
        "address() takes no arguments",
      );
    }
    const result = lowerer.mapTypeOf(lowerer.typeOf(call));
    if (result?.kind !== "dyn") {
      lowerer.noLowering(
        "socket.address() where the result is not AddressInfo | {}",
        call,
        "use the declared AddressInfo | {} result, and narrow it with a type assertion",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    return { kind: "libCall", fn: "net.sockAddress", args: [receiver], type: DYN, loc };
  }
  if (name === "destroySoon") {
    // end() now, destroy once the FIN actually flushed — Node's
    // 'finish'-then-destroy.
    requireStatementPosition(lowerer, call, "socket.destroySoon()");
    if (args.length !== 0) {
      lowerer.noLowering(
        `destroySoon with ${args.length} arguments`,
        call,
        "the form is destroySoon()",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    return { kind: "libCall", fn: "net.sockDestroySoon", args: [receiver], type: VOID, loc };
  }
  if (name === "read") {
    // socket.read(n?) — the demux peek. Answers the interned
    // `Buffer | null` union: exactly n buffered bytes, or null (Node's
    // less-than-n answer); read() drains the whole buffer.
    if (args.length > 1) {
      lowerer.noLowering(
        `read with ${args.length} arguments`,
        call,
        "the supported forms are read() and read(n)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const n: IrExpr =
      args.length === 1
        ? lowerer.lowerExprExpecting(args[0]!, F64)
        : { kind: "numLit", value: 0, type: F64, loc };
    const type: IrType = { kind: "union", unionId: lowerer.unions.intern([BYTES_U8, NULL_T]) };
    return { kind: "libCall", fn: "net.sockRead", args: [receiver, n], type, loc };
  }
  if (name === "unshift") {
    requireStatementPosition(lowerer, call, "socket.unshift(...)");
    if (args.length !== 1) {
      lowerer.noLowering(
        `unshift with ${args.length} arguments`,
        call,
        "the supported form is unshift(buffer)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const data = lowerer.lowerExpr(args[0]!);
    if (data.type.kind !== "bytes" || data.type.elem !== "u8") {
      lowerer.noLowering(
        `unshift of '${lowerer.fmt(data.type)}' data`,
        args[0]!,
        "unshift takes one Buffer/Uint8Array (narrow unions first — the read(1) result needs its null arm checked)",
      );
    }
    return { kind: "libCall", fn: "net.sockUnshift", args: [receiver, data], type: VOID, loc };
  }
  if (name === "pipe") {
    requireStatementPosition(lowerer, call, "socket.pipe(...)");
    if (args.length !== 1) {
      lowerer.noLowering(
        `pipe with ${args.length} arguments`,
        call,
        "the supported form is pipe(destination)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    const dst = lowerer.lowerExpr(args[0]!);
    if (dst.type.kind === "httpRes") {
      // socket → ServerResponse (the extended-CONNECT bridge leg): raw
      // chunks become response body writes; EOF ends the response.
      return { kind: "libCall", fn: "net.sockPipeRes", args: [receiver, dst], type: VOID, loc };
    }
    if (dst.type.kind !== "netSocket") {
      lowerer.noLowering(
        `pipe into '${lowerer.fmt(dst.type)}' destinations`,
        args[0]!,
        "a socket pipes into another socket or a ServerResponse",
      );
    }
    return { kind: "libCall", fn: "net.sockPipe", args: [receiver, dst], type: VOID, loc };
  }
  if ((name === "on" || name === "once" || name === "addListener") && args.length === 2) {
    requireStatementPosition(lowerer, call, `socket.${name}(...)`);
    const once = boolLit(name === "once", loc);
    const evT = lowerer.typeOf(args[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    const receiver = coerceToHandle(lowerer, access.expression, NETSOCKET_T);
    if (event === "data") {
      const sigs = lowerer.checker.getCallSignatures(lowerer.typeOf(args[1]!));
      const firstParam = sigs.length === 1 ? sigs[0]!.getParameters()[0] : undefined;
      const param =
        firstParam !== undefined
          ? lowerer.mapTypeOf(lowerer.checker.getTypeOfSymbol(firstParam))
          : null;
      if (
        param !== null &&
        param.kind !== "dyn" &&
        !(param.kind === "bytes" && param.elem === "u8")
      ) {
        // A chunk typed string (or string | Buffer): the listener takes
        // the chunk through a checked boundary, so a string arrives after
        // setEncoding and a Buffer without it fails the check instead of
        // being decoded.
        const boxed = lowerSocketDynListener(lowerer, args[1]!, "data listeners");
        const cb: IrExpr = { kind: "dynCheck", value: boxed, type: funcOf([DYN], VOID), loc };
        return {
          kind: "libCall",
          fn: "net.sockOnData",
          args: [receiver, cb, once],
          type: VOID,
          loc,
        };
      }
      if (param !== null && param.kind === "bytes" && socketEncodingReachable(lowerer)) {
        const encoded = lowerEncodedDataListener(lowerer, args[1]!);
        // A listener defined elsewhere keeps its Buffer parameter; it takes
        // the chunk through the checked boundary, so a string chunk fails
        // the check instead of arriving as a Buffer.
        const cb: IrExpr =
          encoded ??
          ({
            kind: "dynCheck",
            value: lowerSocketDynListener(lowerer, args[1]!, "data listeners"),
            type: funcOf([DYN], VOID),
            loc,
          } as IrExpr);
        return {
          kind: "libCall",
          fn: "net.sockOnData",
          args: [receiver, cb, once],
          type: VOID,
          loc,
        };
      }
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "data listeners",
        1,
        (p) => p.kind === "bytes" && p.elem === "u8",
        "use (chunk: Buffer) or ()",
        [DYN],
      );
      return { kind: "libCall", fn: "net.sockOnData", args: [receiver, cb, once], type: VOID, loc };
    }
    if (event === "error") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "error listeners",
        1,
        (p) => p.kind === "object" && p.className === "%Error",
        "use (err) or ()",
        [ERROR_T],
      );
      return {
        kind: "libCall",
        fn: "net.sockOnError",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (
      event === "close" &&
      lowerer.checker
        .getCallSignatures(lowerer.typeOf(args[1]!))
        .some((sig) => sig.getParameters().length > 0)
    ) {
      // close(hadError): true when the socket closed because of an error.
      return {
        kind: "libCall",
        fn: "net.sockOnCloseDyn",
        args: [receiver, lowerSocketDynListener(lowerer, args[1]!, "close listeners"), once],
        type: VOID,
        loc,
      };
    }
    if (
      event === "end" ||
      event === "close" ||
      event === "connect" ||
      event === "ready" ||
      event === "timeout" ||
      event === "drain" ||
      event === "readable"
    ) {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        `${event} listeners`,
        0,
        () => false,
        "use ()",
        [],
      );
      const fn: IrLibFn =
        event === "end"
          ? "net.sockOnEnd"
          : event === "close"
            ? "net.sockOnClose"
            : event === "timeout"
              ? "net.sockOnTimeout"
              : event === "drain"
                ? "net.sockOnDrain"
                : event === "readable"
                  ? "net.sockOnReadable"
                  : event === "ready"
                    ? "net.sockOnReady"
                    : "net.sockOnConnect";
      return { kind: "libCall", fn, args: [receiver, cb, once], type: VOID, loc };
    }
    if (event === "lookup") {
      // (err, address, family, host) after the host name resolves, before
      // the connect: once per resolved address, or once with the error.
      return {
        kind: "libCall",
        fn: "net.sockOnLookup",
        args: [receiver, lowerSocketDynListener(lowerer, args[1]!, "lookup listeners"), once],
        type: VOID,
        loc,
      };
    }
    if (
      event === "connectionAttempt" ||
      event === "connectionAttemptFailed" ||
      event === "connectionAttemptTimeout"
    ) {
      // The happy-eyeballs attempt events: (ip, port, family) per dial
      // attempt, plus the failure's error for connectionAttemptFailed. The
      // listener crosses as a checked-dynamic function so its declared
      // parameter types are checked against those values.
      const which = event === "connectionAttempt" ? 0 : event === "connectionAttemptFailed" ? 1 : 2;
      return {
        kind: "libCall",
        fn: "net.sockOnAttempt",
        args: [
          receiver,
          lowerSocketDynListener(lowerer, args[1]!, `${event} listeners`),
          { kind: "numLit", value: which, type: F64, loc },
          once,
        ],
        type: VOID,
        loc,
      };
    }
    if (event === "finish") {
      // Fires once when the FIN goes out — once either way (the event
      // happens at most once per socket).
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "finish listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return { kind: "libCall", fn: "net.sockOnFinish", args: [receiver, cb], type: VOID, loc };
    }
    if (event === "secureConnect") {
      // The TLS client's post-handshake event: on a TLS socket the
      // 'connect' list already fires at establishment (scr_net.c's
      // transport pump); the runtime gates on the transport so a plain
      // socket's registration never fires — Node's exact split.
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "secureConnect listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: "tls.sockOnSecureConnect",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "secure") {
      // The handshake's completion on a TLS socket (after secureConnect on
      // a client); plain sockets never fire it.
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "secure listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: "tls.sockOnSecure",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "keylog") {
      // TLSSocket's NSS key-log lines: each a Buffer holding
      // "<LABEL> <client_random hex> <secret hex>\n"; a plain socket never
      // fires it, like Node.
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "keylog listeners",
        1,
        (p) => p.kind === "bytes" && p.elem === "u8",
        "use (line: Buffer) or ()",
        [DYN],
      );
      return {
        kind: "libCall",
        fn: "tls.sockOnKeylog",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "session") {
      // The received-ticket event: fires once per TLS client socket with
      // the serialized session (a Buffer); plain sockets never fire it.
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "session listeners",
        1,
        (p) => p.kind === "bytes" && p.elem === "u8",
        "use (session: Buffer) or ()",
        [DYN],
      );
      return {
        kind: "libCall",
        fn: "tls.sockOnSession",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    lowerer.noLowering(
      `socket.${name}(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
      args[0]!,
      '"data", "end", "close", "error", "connect", "lookup", "connectionAttempt", "connectionAttemptFailed", "connectionAttemptTimeout", "ready", "timeout", "readable", "secureConnect", "secure", "session", and "keylog" are the supported socket events (as literals)',
    );
  }
  lowerer.noLowering(
    `Socket.${name}`,
    call,
    "write, end, destroy, pipe, setTimeout, setKeepAlive, setNoDelay, the address fields, read, unshift, and on/once of data/end/close/error/connect/ready/timeout/readable are the supported Socket members",
    lowerer.checker.getSymbolAtLocation(access.name),
  );
}

/** The method-call dispatch for both server-surface receiver kinds — one
 * entry in lower-calls.ts's intrinsic chain (the lowerChildMethodCall
 * slot). Null when the receiver is neither. */
export function lowerServerMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || (access.questionDotToken && !lowerer.chainHandled.has(access)))
    return null;
  return (
    lowerServerCloseBind(lowerer, call, access) ??
    lowerNetServerMethodCall(lowerer, call, access) ??
    lowerNetSocketMethodCall(lowerer, call, access) ??
    lowerH2SessionMethodCall(lowerer, call, access) ??
    lowerH2StreamMethodCall(lowerer, call, access) ??
    lowerHttpReqMethodCall(lowerer, call, access) ??
    lowerHttpResMethodCall(lowerer, call, access) ??
    lowerHttpClientMethodCall(lowerer, call, access)
  );
}

/** The `{ ...req.headers }` SNAPSHOT helper, interned per target shape —
 * the envSnapshotHelper pattern over http.reqHeaderPairs: a fresh
 * pure-index record whose overflow holds every header (lowercased names,
 * arrival order), each value wrapped at the slot union's string arm. Null
 * when the shape is not a pure index-signature record with a string arm
 * (the caller fences). */
function headersSnapshotHelper(lowerer: Lowerer, shapeId: string, loc: SrcLoc): string | null {
  const pairs = pairsSnapshotHelper(lowerer, shapeId, loc, {
    keyPrefix: "headers",
    libCall: "http.reqHeaderPairs",
    params: [{ localId: "r.0", name: "r", type: HTTPREQ_T }],
    callArgs: [varRef("r.0", HTTPREQ_T, loc)],
    listKey: { name: "set-cookie", libCall: "http.reqHeaderListValue" },
  });
  if (pairs === null) return null;
  // An assignment to req.headers replaces the object its getter answers
  // (Node's own data property), so the snapshot reads the assigned value
  // when there is one and the parsed headers otherwise.
  const key = `headers.assigned:${shapeId}`;
  const existing = lowerer.valueHelpers.get(key);
  if (existing !== undefined) return existing;
  const name = keyedHelperName(lowerer, "%headers.assigned", key);
  lowerer.valueHelpers.set(key, name);
  const recordType: IrType = { kind: "record", shapeId };
  const receiver = (): IrExpr => varRef("r.0", HTTPREQ_T, loc);
  lowerer.liftedFns.push({
    name,
    params: [{ localId: "r.0", name: "r", type: HTTPREQ_T }],
    returnType: recordType,
    locals: [{ id: "r.0", name: "r", type: HTTPREQ_T, mutable: false }],
    body: [
      {
        kind: "if",
        cond: {
          kind: "libCall",
          fn: "http.reqHasHeadersOverride",
          args: [receiver()],
          type: BOOL,
          loc,
        },
        then: [
          {
            kind: "return",
            value: {
              kind: "dynCheck",
              value: {
                kind: "libCall",
                fn: "http.reqHeadersOverride",
                args: [receiver()],
                type: DYN,
                loc,
              },
              type: recordType,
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
        value: { kind: "call", callee: pairs, args: [receiver()], type: recordType, loc },
        loc,
      },
    ],
    loc,
  });
  return name;
}

function trailersSnapshotHelper(lowerer: Lowerer, shapeId: string, loc: SrcLoc): string | null {
  return pairsSnapshotHelper(lowerer, shapeId, loc, {
    keyPrefix: "trailers",
    libCall: "http.reqTrailerPairs",
    params: [{ localId: "r.0", name: "r", type: HTTPREQ_T }],
    callArgs: [varRef("r.0", HTTPREQ_T, loc)],
  });
}

function distinctSnapshotHelper(
  lowerer: Lowerer,
  shapeId: string,
  loc: SrcLoc,
  collection: "headersDistinct" | "trailersDistinct",
): string | null {
  return pairsSnapshotHelper(lowerer, shapeId, loc, {
    keyPrefix: collection,
    libCall: collection === "headersDistinct" ? "http.reqHeaderPairs" : "http.reqTrailerPairs",
    lookupValue:
      collection === "headersDistinct" ? "http.reqHeaderValues" : "http.reqTrailerValues",
    params: [{ localId: "r.0", name: "r", type: HTTPREQ_T }],
    callArgs: [varRef("r.0", HTTPREQ_T, loc)],
  });
}

/** The `endStream` boolean of an h2 options object literal, as a literal
 * bool. Returns undefined when absent (or the arg is absent). Fences on
 * a non-literal endStream value or unknown keys that would matter. */
function h2EndStreamOption(lowerer: Lowerer, node: ts.Expression | undefined): boolean | undefined {
  if (node === undefined) return undefined;
  if (!ts.isObjectLiteralExpression(node)) {
    lowerer.noLowering(
      "h2 options argument",
      node,
      "pass the options as an object literal ({ endStream: true })",
    );
  }
  let end: boolean | undefined;
  for (const prop of (node as ts.ObjectLiteralExpression).properties.nodes) {
    if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) {
      lowerer.noLowering(
        "h2 options with spreads or computed keys",
        prop,
        "use plain `name: value` entries",
      );
    }
    const key = (prop.name as ts.Identifier).text;
    if (key === "endStream") {
      if ((prop as ts.PropertyAssignment).initializer.kind === ts.SyntaxKind.TrueKeyword)
        end = true;
      else if ((prop as ts.PropertyAssignment).initializer.kind === ts.SyntaxKind.FalseKeyword)
        end = false;
      else
        lowerer.noLowering(
          "a non-literal endStream option",
          (prop as ts.PropertyAssignment).initializer,
          "spell it true or false",
        );
    }
    // Other keys (exclusive, parent, weight) are accepted and ignored —
    // the honest-defaults stance (they tune framing this core does not
    // model; a use that DEPENDS on them fails downstream).
  }
  return end;
}

/** A literal boolean member of an h2 options object (`waitForTrailers`):
 * null when the object omits it, or when there is no options argument. */
function h2BoolOption(
  lowerer: Lowerer,
  node: ts.Expression | undefined,
  key: string,
): boolean | null {
  if (node === undefined) return null;
  if (!ts.isObjectLiteralExpression(node)) {
    lowerer.noLowering(
      "h2 options argument",
      node,
      "pass the options as an object literal ({ endStream: true, waitForTrailers: true })",
    );
  }
  let value: boolean | null = null;
  for (const prop of node.properties.nodes) {
    if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) {
      lowerer.noLowering(
        "h2 options with spreads or computed keys",
        prop,
        "use plain `name: value` entries",
      );
    }
    if (prop.name.text !== key) continue;
    if (prop.initializer.kind === ts.SyntaxKind.TrueKeyword) value = true;
    else if (prop.initializer.kind === ts.SyntaxKind.FalseKeyword) value = false;
    else
      lowerer.noLowering(`a non-literal ${key} option`, prop.initializer, "spell it true or false");
  }
  return value;
}

/** A settings listener or settings() callback as lowered. The runtime
 * hands the settings record over as a dynamic value, so a function that
 * declares the payload's parameters is boxed here and takes the entry
 * point a dynamic listener takes: its arguments are checked into the
 * declared types. A function with no parameters stays typed. */
function h2SettingsListener(lowerer: Lowerer, node: ts.Expression): IrExpr {
  const cb = lowerer.lowerExpr(node);
  if (
    cb.type.kind === "func" &&
    cb.type.params.length > 0 &&
    canBoxFuncIntoDyn(
      cb.type,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  ) {
    return { kind: "dynFrom", value: cb, type: DYN, loc: locOf(node) };
  }
  return cb;
}

/** Method calls on ClientHttp2Session / ServerHttp2Session receivers.
 * Null for other receivers (the chain keeps trying). */
function lowerH2SessionMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "http2Session") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const name = access.name.text;
  const loc = locOf(call);
  const args = call.arguments.nodes;
  const receiver = () => coerceToHandle(lowerer, access.expression, HTTP2SESSION_T);
  if (name === "request") {
    const pairs =
      args.length >= 1 && !ts.isObjectLiteralExpression(args[0]!) === false && args.length >= 1
        ? null
        : null;
    void pairs;
    // arg0: headers (optional), arg1: options (optional).
    const headers = args.length >= 1 ? lowerH2HeadersArg(lowerer, args[0]!) : h2NoHeaders(loc);
    const end = h2EndStreamOption(lowerer, args[1]);
    const endF64: IrExpr = {
      kind: "numLit",
      value: end === undefined ? -1 : end ? 1 : 0,
      type: F64,
      loc,
    };
    // { waitForTrailers: true }: the request body may be followed by a
    // trailer block ('wantTrailers' fires once it is out).
    const wait = h2BoolOption(lowerer, args[1], "waitForTrailers");
    return {
      kind: "libCall",
      fn: "http2.sessionRequest",
      args: [
        receiver(),
        headers.pairs,
        headers.sensitive,
        boolLit(headers.given, loc),
        endF64,
        boolLit(wait ?? false, loc),
      ],
      type: HTTP2STREAM_T,
      loc,
    };
  }
  if (name === "close") {
    requireStatementPosition(lowerer, call, "session.close(...)");
    if (args.length === 0) {
      return { kind: "libCall", fn: "http2.sessionClose", args: [receiver()], type: VOID, loc };
    }
    const { cb } = lowerCallbackArg(
      lowerer,
      args[0]!,
      "close callbacks",
      0,
      () => false,
      "use ()",
      [],
    );
    return { kind: "libCall", fn: "http2.sessionCloseCb", args: [receiver(), cb], type: VOID, loc };
  }
  if (name === "destroy") {
    requireStatementPosition(lowerer, call, "session.destroy(...)");
    return { kind: "libCall", fn: "http2.sessionDestroy", args: [receiver()], type: VOID, loc };
  }
  if (name === "altsvc") {
    requireStatementPosition(lowerer, call, "session.altsvc(...)");
    if (args.length !== 2) {
      lowerer.noLowering(
        `session.altsvc with ${args.length} arguments`,
        call,
        "use altsvc(alt, originOrStream)",
      );
    }
    const alt = lowerer.lowerExprExpecting(args[0]!, STRING);
    const origin = lowerer.lowerExpr(args[1]!);
    if (origin.type.kind !== "string" && origin.type.kind !== "f64") {
      lowerer.noLowering(
        `session.altsvc with a '${lowerer.fmt(origin.type)}' originOrStream`,
        args[1]!,
        "pass an origin URL string or a stream id number",
      );
    }
    return {
      kind: "libCall",
      fn: "http2.sessionAltsvc",
      args: [receiver(), alt, lowerer.coerceToExpected(origin, DYN)],
      type: VOID,
      loc,
    };
  }
  if (name === "origin") {
    requireStatementPosition(lowerer, call, "session.origin(...)");
    if (args.length < 1) {
      lowerer.noLowering("session.origin with no arguments", call, "pass at least one origin");
    }
    return {
      kind: "libCall",
      fn: "http2.sessionOrigin",
      args: [
        receiver(),
        {
          kind: "arrayLit",
          elems: args.map((arg) => lowerer.lowerExprExpecting(arg, STRING)),
          type: arrayOf(STRING),
          loc,
        },
      ],
      type: VOID,
      loc,
    };
  }
  if (name === "goaway") {
    // goaway([code][, lastStreamID][, opaqueData]): code defaults to 0 and
    // lastStreamID to the session's last processed stream (-1 here), Node's
    // defaults. The opaque data is a Buffer/Uint8Array appended to the frame.
    requireStatementPosition(lowerer, call, "session.goaway(...)");
    if (args.length > 3) {
      lowerer.noLowering(
        `session.goaway with ${args.length} arguments`,
        call,
        "use goaway() / goaway(code) / goaway(code, lastStreamID) / goaway(code, lastStreamID, opaqueData)",
      );
    }
    const code: IrExpr =
      args.length >= 1
        ? lowerer.lowerExprExpecting(args[0]!, F64)
        : { kind: "numLit", value: 0, type: F64, loc };
    const last: IrExpr =
      args.length >= 2
        ? lowerer.lowerExprExpecting(args[1]!, F64)
        : { kind: "numLit", value: -1, type: F64, loc };
    if (args.length === 3) {
      const opaque = lowerer.lowerExpr(args[2]!);
      if (opaque.type.kind !== "bytes") {
        lowerer.noLowering(
          `session.goaway with a '${lowerer.fmt(opaque.type)}' opaqueData`,
          args[2]!,
          "the opaque data is a Buffer or Uint8Array",
        );
      }
      return {
        kind: "libCall",
        fn: "http2.sessionGoawayData",
        args: [receiver(), code, last, opaque],
        type: VOID,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "http2.sessionGoaway",
      args: [receiver(), code, last],
      type: VOID,
      loc,
    };
  }
  if (name === "setTimeout") {
    // setTimeout(msecs[, callback]): the session's socket idle timer; the
    // callback is registered as a once listener on 'timeout' (Node).
    requireStatementPosition(lowerer, call, "session.setTimeout(...)");
    if (args.length < 1 || args.length > 2) {
      lowerer.noLowering(
        `session.setTimeout with ${args.length} arguments`,
        call,
        "use setTimeout(msecs) or setTimeout(msecs, callback)",
      );
    }
    const ms = lowerer.lowerExprExpecting(args[0]!, F64);
    if (args.length === 2) {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "timeout callbacks",
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: "http2.sessionSetTimeoutCb",
        args: [receiver(), ms, cb],
        type: VOID,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "http2.sessionSetTimeout",
      args: [receiver(), ms],
      type: VOID,
      loc,
    };
  }
  if (name === "ref" || name === "unref") {
    // ref()/unref() on the session's underlying socket (Node answers
    // undefined, the internal stream calls' shape).
    requireStatementPosition(lowerer, call, `session.${name}(...)`);
    if (args.length !== 0) {
      lowerer.noLowering(`session.${name} with ${args.length} arguments`, call, `use ${name}()`);
    }
    return {
      kind: "libCall",
      fn: name === "ref" ? "http2.sessionRef" : "http2.sessionUnref",
      args: [receiver()],
      type: VOID,
      loc,
    };
  }
  if (name === "setLocalWindowSize") {
    // Node validates the window size and applies no observable change in
    // Node 24 (the local settings record and the peer's view stay as they
    // were); the lowering keeps that shape.
    requireStatementPosition(lowerer, call, "session.setLocalWindowSize(...)");
    if (args.length !== 1) {
      lowerer.noLowering(
        `session.setLocalWindowSize with ${args.length} arguments`,
        call,
        "use setLocalWindowSize(windowSize)",
      );
    }
    const windowSize = lowerer.lowerExprExpecting(args[0]!, F64);
    return {
      kind: "libCall",
      fn: "http2.sessionSetLocalWindowSize",
      args: [receiver(), windowSize],
      type: VOID,
      loc,
    };
  }
  if (name === "ping") {
    // session.ping([payload, ]callback): the (err, duration, payload)
    // callback crosses the checked-dynamic boundary. Node answers a
    // boolean; the call is a statement here.
    requireStatementPosition(lowerer, call, "session.ping(...)");
    if (args.length < 1 || args.length > 2) {
      lowerer.noLowering(
        `session.ping with ${args.length} arguments`,
        call,
        "use ping(callback) or ping(payload, callback)",
      );
    }
    const cb = lowerSocketDynListener(lowerer, args[args.length - 1]!, "ping callbacks");
    if (args.length === 2) {
      const payload = lowerer.lowerExpr(args[0]!);
      if (payload.type.kind !== "bytes") {
        lowerer.noLowering(
          `session.ping with a '${lowerer.fmt(payload.type)}' payload`,
          args[0]!,
          "the payload is a Buffer or Uint8Array of eight bytes",
        );
      }
      return {
        kind: "libCall",
        fn: "http2.sessionPingPayload",
        args: [receiver(), payload, cb],
        type: VOID,
        loc,
      };
    }
    return { kind: "libCall", fn: "http2.sessionPing", args: [receiver(), cb], type: VOID, loc };
  }
  if (name === "settings") {
    // session.settings(obj[, cb]): the settings record crosses as a dyn
    // value (the checked-dynamic boundary — object literals box); the
    // callback fires on the peer's ACK ((err, settings, duration) in the
    // dyn flavor, zero-arg in the typed one).
    requireStatementPosition(lowerer, call, "session.settings(...)");
    if (args.length === 0) {
      return { kind: "libCall", fn: "http2.sessionSettings0", args: [receiver()], type: VOID, loc };
    }
    const v = lowerer.lowerExpr(args[0]!);
    const settingsArg: IrExpr =
      v.type.kind === "dyn" ? v : { kind: "dynFrom", value: v, type: DYN, loc };
    if (args.length >= 2) {
      const cbV = h2SettingsListener(lowerer, args[1]!);
      if (cbV.type.kind === "dyn") {
        // The dyn callback keeps Node's exact (err, settings, duration)
        // shape — the runtime fires it through the checked-dynamic tree.
        return {
          kind: "libCall",
          fn: "http2.sessionSettingsDynCb",
          args: [receiver(), settingsArg, cbV],
          type: VOID,
          loc,
        };
      }
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "settings callbacks",
        0,
        () => false,
        "use () — or a dynamic (mustCall-wrapped) callback for the (err, settings, duration) shape",
        [],
      );
      return {
        kind: "libCall",
        fn: "http2.sessionSettingsCb0",
        args: [receiver(), settingsArg, cb],
        type: VOID,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "http2.sessionSettings",
      args: [receiver(), settingsArg],
      type: VOID,
      loc,
    };
  }
  if ((name === "on" || name === "once" || name === "addListener") && args.length === 2) {
    requireStatementPosition(lowerer, call, `session.${name}(...)`);
    const once = boolLit(name === "once", loc);
    const evT = lowerer.typeOf(args[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    if (event === "localSettings" || event === "remoteSettings") {
      // The settings payload crosses as a dyn value: dyn (mustCall)
      // listeners fire with the settings record; zero-arg typed
      // listeners register plainly.
      const local = boolLit(event === "localSettings", loc);
      const cbV = h2SettingsListener(lowerer, args[1]!);
      if (cbV.type.kind === "dyn") {
        return {
          kind: "libCall",
          fn: "http2.sessionOnSettingsDyn",
          args: [receiver(), cbV, once, local],
          type: VOID,
          loc,
        };
      }
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        `${event} listeners`,
        0,
        () => false,
        "use () — or a dynamic (mustCall-wrapped) listener for the (settings) payload",
        [],
      );
      return {
        kind: "libCall",
        fn: "http2.sessionOnSettings0",
        args: [receiver(), cb, once, local],
        type: VOID,
        loc,
      };
    }
    if (event === "altsvc") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "altsvc listeners",
        3,
        (p, i) => p.kind === (i === 2 ? "f64" : "string"),
        "use (alt, origin, streamId), (alt, origin), (alt), or ()",
        [STRING, STRING, F64],
      );
      return {
        kind: "libCall",
        fn: "http2.sessionOnAltsvc",
        args: [receiver(), cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "origin") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "origin listeners",
        1,
        (p) => p.kind === "array" && p.elem.kind === "string",
        "use (origins) or ()",
        [arrayOf(STRING)],
      );
      return {
        kind: "libCall",
        fn: "http2.sessionOnOrigin",
        args: [receiver(), cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "close") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "close listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: "http2.sessionOnClose",
        args: [receiver(), cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "timeout") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "timeout listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: "http2.sessionOnTimeout",
        args: [receiver(), cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "error") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "error listeners",
        1,
        (p) => p.kind === "object" && p.className === "%Error",
        "use (err) or ()",
        [ERROR_T],
      );
      return {
        kind: "libCall",
        fn: "http2.sessionOnError",
        args: [receiver(), cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "connect") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "connect listeners",
        2,
        (p, i) => p.kind === (i === 0 ? "http2Session" : "netSocket"),
        "use (session, socket) or ()",
        [HTTP2SESSION_T, NETSOCKET_T],
      );
      return {
        kind: "libCall",
        fn: "http2.sessionOnConnect",
        args: [receiver(), cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "stream") {
      const cb = h2HeadersCallbackAdapter(
        lowerer,
        args[1]!,
        "stream listeners",
        "http2Stream",
        false,
        loc,
      );
      return {
        kind: "libCall",
        fn: "http2.sessionOnStream",
        args: [receiver(), cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "goaway") {
      const cb = lowerer.lowerExpr(args[1]!);
      // (errorCode, lastStreamID[, opaqueData]): the frame's opaque data is
      // a Buffer when present and undefined otherwise, Node's shape.
      // Node passes the frame's opaque data as a Buffer when the GOAWAY
      // carries any and undefined otherwise, so a three-parameter listener's
      // third parameter is Buffer | undefined — a plain Buffer would be
      // handed the absent case's undefined.
      const opaqueOk = (p: IrType): boolean => {
        if (p.kind !== "union") return false;
        const arms = lowerer.unions.get(p.unionId)?.arms ?? [];
        return (
          arms.length === 2 &&
          arms.some((a) => a.kind === "bytes" && a.elem === "u8") &&
          arms.some((a) => a.kind === "undefinedT")
        );
      };
      if (cb.type.kind !== "func" || cb.type.ret.kind !== "void" || cb.type.params.length > 3) {
        lowerer.unsupported(
          "SC1090",
          args[1]!,
          "goaway listeners with more than three parameters or returning a value",
        );
      }
      if (cb.type.params.some((p, i) => (i < 2 ? p.kind !== "f64" : !opaqueOk(p)))) {
        lowerer.unsupported(
          "SC1090",
          args[1]!,
          "goaway listeners whose parameters are not (errorCode: number, lastStreamID: number, opaqueData?: Buffer)",
        );
      }
      return {
        kind: "libCall",
        fn: "http2.sessionOnGoaway",
        args: [receiver(), voidizedCallback(lowerer, cb, loc), once],
        type: VOID,
        loc,
      };
    }
    if (event === "ping") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "ping listeners",
        1,
        (p) => (p.kind === "bytes" && p.elem === "u8") || p.kind === "dyn",
        "use (payload) or ()",
        [BYTES_U8],
      );
      return {
        kind: "libCall",
        fn: "http2.sessionOnPing",
        args: [receiver(), cb, once],
        type: VOID,
        loc,
      };
    }
    lowerer.noLowering(
      `session.${name}("${event ?? "?"}", ...)`,
      args[0]!,
      '"close", "timeout", "error", "connect", "stream", "goaway", "ping", "localSettings", and "remoteSettings" are the supported session events',
    );
  }
  lowerer.noLowering(
    `session.${name}`,
    call,
    "close/destroy/request/settings/ping and on(...) are the lowered session members",
  );
}

/** Method calls on ClientHttp2Stream / ServerHttp2Stream receivers. */
function lowerH2StreamMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  receiverOverride?: IrExpr,
): IrExpr | null {
  const compatReqStream =
    ts.isPropertyAccessExpression(access.expression) &&
    access.expression.name.text === "stream" &&
    lowerer.mapTypeOf(lowerer.typeOf(access.expression.expression))?.kind === "httpReq";
  if (
    lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "http2Stream" &&
    !compatReqStream
  )
    return null;
  if (!lowerer.isStdlibMember(access) && !compatReqStream) return null;
  const name = access.name.text;
  const loc = locOf(call);
  const args = call.arguments.nodes;
  const receiver = () =>
    receiverOverride ?? coerceToHandle(lowerer, access.expression, HTTP2STREAM_T);
  if (name === "respond") {
    requireStatementPosition(lowerer, call, "stream.respond(...)");
    const headers = args.length >= 1 ? lowerH2HeadersArg(lowerer, args[0]!) : h2NoHeaders(loc);
    const end = h2EndStreamOption(lowerer, args[1]);
    // { waitForTrailers: true }: the HEADERS carries no END_STREAM and the
    // trailer block ends the stream after 'wantTrailers'.
    const wait = h2BoolOption(lowerer, args[1], "waitForTrailers");
    if (wait !== null) {
      return {
        kind: "libCall",
        fn: "http2.streamRespondWait",
        args: [
          receiver(),
          headers.pairs,
          headers.sensitive,
          boolLit(headers.given, loc),
          boolLit(end ?? false, loc),
          boolLit(wait, loc),
        ],
        type: VOID,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "http2.streamRespond",
      args: [
        receiver(),
        headers.pairs,
        headers.sensitive,
        boolLit(headers.given, loc),
        boolLit(end ?? false, loc),
      ],
      type: VOID,
      loc,
    };
  }
  if (name === "sendTrailers") {
    requireStatementPosition(lowerer, call, "stream.sendTrailers(...)");
    if (args.length !== 1) {
      lowerer.noLowering(
        `stream.sendTrailers with ${args.length} arguments`,
        call,
        "use sendTrailers(headers)",
      );
    }
    const headers = lowerH2HeadersArg(lowerer, args[0]!);
    return {
      kind: "libCall",
      fn: "http2.streamSendTrailers",
      args: [receiver(), headers.pairs, headers.sensitive, boolLit(headers.given, loc)],
      type: VOID,
      loc,
    };
  }
  if (name === "additionalHeaders") {
    requireStatementPosition(lowerer, call, "stream.additionalHeaders(...)");
    if (args.length !== 1) {
      lowerer.noLowering(
        `stream.additionalHeaders with ${args.length} arguments`,
        call,
        "use additionalHeaders(headers)",
      );
    }
    const headers = lowerH2HeadersArg(lowerer, args[0]!);
    return {
      kind: "libCall",
      fn: "http2.streamAdditionalHeaders",
      args: [receiver(), headers.pairs, headers.sensitive, boolLit(headers.given, loc)],
      type: VOID,
      loc,
    };
  }
  if (name === "write" || name === "end") {
    requireStatementPosition(lowerer, call, `stream.${name}(...)`);
    const minArgs = name === "write" ? 1 : 0;
    if (args.length < minArgs || args.length > 1) {
      // end() with a trailing callback is common; accept (data?, cb?) by
      // dropping a trailing closure arg (fire-and-forget — the finish
      // callback is not modeled here).
      if (!(name === "end" && args.length === 2)) {
        lowerer.noLowering(
          `${name} with ${args.length} arguments`,
          call,
          `use ${name}(data${name === "write" ? "" : "?"})`,
        );
      }
    }
    if (args.length === 0) {
      return { kind: "libCall", fn: "http2.streamEnd", args: [receiver()], type: VOID, loc };
    }
    const data = lowerer.lowerExpr(args[0]!);
    const isBytes = data.type.kind === "bytes";
    if (data.type.kind !== "string" && !isBytes) {
      lowerer.noLowering(
        `${name} with '${lowerer.fmt(data.type)}' data`,
        args[0]!,
        "the chunk is a string or a Uint8Array here",
      );
    }
    const fn: IrLibFn =
      name === "write"
        ? isBytes
          ? "http2.streamWriteBytes"
          : "http2.streamWrite"
        : isBytes
          ? "http2.streamEndBytes"
          : "http2.streamEndStr";
    return { kind: "libCall", fn, args: [receiver(), data], type: VOID, loc };
  }
  if (name === "respondWithFile" || name === "respondWithFD") {
    requireStatementPosition(lowerer, call, `stream.${name}(...)`);
    if (args.length < 1 || args.length > 3) {
      lowerer.noLowering(
        `stream.${name} with ${args.length} arguments`,
        call,
        `use ${name}(${name === "respondWithFile" ? "path" : "fd"}[, headers[, options]])`,
      );
    }
    const headers =
      args.length >= 2 && args[1] !== undefined
        ? lowerH2HeadersArg(lowerer, args[1]!)
        : h2NoHeaders(loc);
    // Node tests offset/length for presence (`!== undefined`), so a
    // non-regular source refuses { offset: -1 } as it does { offset: 0 }:
    // the presence bits cross alongside the values.
    let offset = -1,
      length = -1,
      hasOffset = false,
      hasLength = false,
      wait = false;
    let check: IrExpr | null = null;
    let onError: IrExpr | null = null;
    const options = args.length >= 3 ? args[2]! : undefined;
    if (options !== undefined) {
      if (!ts.isObjectLiteralExpression(options)) {
        lowerer.noLowering(
          `${name} options`,
          options,
          "pass the options as an object literal ({ offset, length, waitForTrailers })",
        );
      }
      for (const prop of (options as ts.ObjectLiteralExpression).properties.nodes) {
        if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) {
          lowerer.noLowering(`${name} options`, prop, "use plain `name: value` entries");
        }
        const key = (prop.name as ts.Identifier).text;
        const init = (prop as ts.PropertyAssignment).initializer;
        if (
          (key === "offset" || key === "length") &&
          nullishExprUnitOf(lowerer, init) === "undefined"
        ) {
          // an explicit `offset: undefined` is absent to Node's
          // `!== undefined` test: the option stays unset, its bit clear
          continue;
        }
        if (key === "offset" || key === "length") {
          const value = lowerer.lowerExprExpecting(init, F64);
          // keep the literal when the source spells one
          if (value.kind === "numLit") {
            if (key === "offset") {
              offset = value.value;
              hasOffset = true;
            } else {
              length = value.value;
              hasLength = true;
            }
          } else {
            lowerer.noLowering(
              `a non-literal ${name} '${key}' option`,
              init,
              "spell the byte offset/length as a number literal",
            );
          }
        } else if (key === "statCheck") {
          // Node calls statCheck(stat, headers) after the stat and cancels
          // the response only on an explicit false. The callback crosses as
          // a checked-dynamic callable: the runtime invokes it after the
          // deferred open/stat and reads the result.
          const fnValue = lowerer.lowerExpr(init);
          if (fnValue.type.kind === "dyn") {
            check = fnValue;
          } else if (
            fnValue.type.kind === "func" &&
            canBoxFuncIntoDyn(
              fnValue.type,
              (id) => lowerer.shapes.get(id),
              (id) => lowerer.unions.get(id),
            )
          ) {
            check = { kind: "dynFrom", value: fnValue, type: DYN, loc: locOf(init) };
          } else {
            lowerer.noLowering(
              "a statCheck value that is not a function",
              init,
              "pass a function: statCheck: (stat, headers) => boolean",
            );
          }
        } else if (key === "onError") {
          // Node calls onError(err) instead of failing the stream when the
          // open/stat fails.
          const fnValue = lowerer.lowerExpr(init);
          if (fnValue.type.kind === "dyn") {
            onError = fnValue;
          } else if (
            fnValue.type.kind === "func" &&
            canBoxFuncIntoDyn(
              fnValue.type,
              (id) => lowerer.shapes.get(id),
              (id) => lowerer.unions.get(id),
            )
          ) {
            onError = { kind: "dynFrom", value: fnValue, type: DYN, loc: locOf(init) };
          } else {
            lowerer.noLowering(
              "an onError value that is not a function",
              init,
              "pass a function: onError: (err) => void",
            );
          }
        } else if (key === "waitForTrailers") {
          if (init.kind === ts.SyntaxKind.TrueKeyword) wait = true;
          else if (init.kind === ts.SyntaxKind.FalseKeyword) wait = false;
          else
            lowerer.noLowering(
              "a non-literal waitForTrailers option",
              init,
              "spell it true or false",
            );
        }
      }
    }
    const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
    if (name === "respondWithFile") {
      const path = lowerer.lowerExprExpecting(args[0]!, STRING);
      return {
        kind: "libCall",
        fn: "http2.streamRespondWithFile",
        args: [
          receiver(),
          path,
          headers.pairs,
          headers.sensitive,
          boolLit(headers.given, loc),
          num(offset),
          num(length),
          boolLit(hasOffset, loc),
          boolLit(hasLength, loc),
          boolLit(wait, loc),
          check ?? dynUndefinedExpr(loc),
          onError ?? dynUndefinedExpr(loc),
        ],
        type: VOID,
        loc,
      };
    }
    const fd = lowerer.lowerExprExpecting(args[0]!, F64);
    return {
      kind: "libCall",
      fn: "http2.streamRespondWithFD",
      args: [
        receiver(),
        fd,
        headers.pairs,
        headers.sensitive,
        boolLit(headers.given, loc),
        num(offset),
        num(length),
        boolLit(hasOffset, loc),
        boolLit(hasLength, loc),
        boolLit(wait, loc),
        check ?? dynUndefinedExpr(loc),
        onError ?? dynUndefinedExpr(loc),
      ],
      type: VOID,
      loc,
    };
  }
  if (name === "close") {
    requireStatementPosition(lowerer, call, "stream.close(...)");
    const code: IrExpr =
      args.length >= 1 ? lowerer.lowerExpr(args[0]!) : { kind: "numLit", value: 0, type: F64, loc };
    if (code.type.kind !== "f64") {
      lowerer.noLowering(
        "stream.close with a non-numeric code",
        args[0]!,
        "the code is a number (http2.constants.NGHTTP2_*)",
      );
    }
    if (args.length >= 2) {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "close callbacks",
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: "http2.streamCloseCb",
        args: [receiver(), code, cb],
        type: VOID,
        loc,
      };
    }
    return { kind: "libCall", fn: "http2.streamClose", args: [receiver(), code], type: VOID, loc };
  }
  if (name === "destroy") {
    requireStatementPosition(lowerer, call, "stream.destroy(...)");
    return { kind: "libCall", fn: "http2.streamDestroy", args: [receiver()], type: VOID, loc };
  }
  if (name === "setEncoding") {
    const enc = lowerer.lowerExpr(args[0]!);
    if (enc.type.kind !== "string")
      lowerer.noLowering("setEncoding with a non-string encoding", args[0]!, 'pass "utf8"');
    if (ts.isExpressionStatement(call.parent) || ts.isArrowFunction(call.parent)) {
      return {
        kind: "libCall",
        fn: "http2.streamSetEncoding",
        args: [receiver(), enc],
        type: VOID,
        loc,
      };
    }
    // The chaining spelling (`client.request(h).setEncoding("utf8")`):
    // same write, the result is the receiver — Node's return-this.
    return {
      kind: "libCall",
      fn: "http2.streamSetEncodingRet",
      args: [receiver(), enc],
      type: HTTP2STREAM_T,
      loc,
    };
  }
  if (name === "resume" || name === "pause") {
    requireStatementPosition(lowerer, call, `stream.${name}(...)`);
    return {
      kind: "libCall",
      fn: name === "resume" ? "http2.streamResume" : "http2.streamPause",
      args: [receiver()],
      type: VOID,
      loc,
    };
  }
  if (name === "setTimeout") {
    // setTimeout(msecs[, callback]): the stream's own idle timer (not the
    // session socket's), callback a once 'timeout' listener — Node's shape.
    requireStatementPosition(lowerer, call, "stream.setTimeout(...)");
    if (args.length < 1 || args.length > 2) {
      lowerer.noLowering(
        `stream.setTimeout with ${args.length} arguments`,
        call,
        "use setTimeout(msecs) or setTimeout(msecs, callback)",
      );
    }
    const ms = lowerer.lowerExprExpecting(args[0]!, F64);
    if (args.length === 2) {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "timeout callbacks",
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: "http2.streamSetTimeoutCb",
        args: [receiver(), ms, cb],
        type: VOID,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "http2.streamSetTimeout",
      args: [receiver(), ms],
      type: VOID,
      loc,
    };
  }
  if (name === "priority") {
    // RFC 9113 removed priority signalling; Node accepts any options and
    // warns DEP0194 once per process, ignoring them.
    requireStatementPosition(lowerer, call, "stream.priority(...)");
    if (args.length > 1) {
      lowerer.noLowering(
        `stream.priority with ${args.length} arguments`,
        call,
        "use priority() or priority(options)",
      );
    }
    if (args.length === 1) {
      const v = lowerer.lowerExpr(args[0]!);
      const dynOpts: IrExpr =
        v.type.kind === "dyn" ? v : { kind: "dynFrom", value: v, type: DYN, loc };
      return {
        kind: "libCall",
        fn: "http2.streamPriority",
        args: [receiver(), dynOpts],
        type: VOID,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "http2.streamPriority0",
      args: [receiver()],
      type: VOID,
      loc,
    };
  }
  if ((name === "on" || name === "once" || name === "addListener") && args.length === 2) {
    requireStatementPosition(lowerer, call, `stream.${name}(...)`);
    const once = boolLit(name === "once", loc);
    const evT = lowerer.typeOf(args[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    if (event === "trailers" || event === "headers") {
      // (headers, flags) for a trailer block; the informational 'headers'
      // record carries :status as a number, so its ABI adds the status.
      const cb = h2HeadersCallbackAdapter(
        lowerer,
        args[1]!,
        `${event} listeners`,
        null,
        event === "headers",
        loc,
      );
      return {
        kind: "libCall",
        fn: event === "trailers" ? "http2.streamOnTrailers" : "http2.streamOnHeaders",
        args: [receiver(), cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "wantTrailers" || event === "continue") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        `${event} listeners`,
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: event === "wantTrailers" ? "http2.streamOnWantTrailers" : "http2.streamOnContinue",
        args: [receiver(), cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "data") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "data listeners",
        1,
        (p) => (p.kind === "bytes" && p.elem === "u8") || p.kind === "string" || p.kind === "dyn",
        "use (chunk) or ()",
        [BYTES_U8],
      );
      return {
        kind: "libCall",
        fn: "http2.streamOnData",
        args: [receiver(), cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "end" || event === "close" || event === "aborted") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        `${event} listeners`,
        0,
        () => false,
        "use ()",
        [],
      );
      const fn: IrLibFn =
        event === "end"
          ? "http2.streamOnEnd"
          : event === "close"
            ? "http2.streamOnClose"
            : "http2.streamOnAborted";
      return { kind: "libCall", fn, args: [receiver(), cb, once], type: VOID, loc };
    }
    if (event === "error") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "error listeners",
        1,
        (p) => p.kind === "object" && p.className === "%Error",
        "use (err) or ()",
        [ERROR_T],
      );
      return {
        kind: "libCall",
        fn: "http2.streamOnError",
        args: [receiver(), cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "response") {
      const cb = h2HeadersCallbackAdapter(lowerer, args[1]!, "response listeners", null, true, loc);
      return {
        kind: "libCall",
        fn: "http2.streamOnResponse",
        args: [receiver(), cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "ready" || event === "timeout") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        `${event} listeners`,
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: event === "ready" ? "http2.streamOnReady" : "http2.streamOnTimeout",
        args: [receiver(), cb, once],
        type: VOID,
        loc,
      };
    }
    lowerer.noLowering(
      `stream.${name}("${event ?? "?"}", ...)`,
      args[0]!,
      '"data", "end", "close", "aborted", "error", "response", "trailers", "wantTrailers", "headers", "continue", "ready", and "timeout" are the supported stream events',
    );
  }
  lowerer.noLowering(
    `stream.${name}`,
    call,
    "respond/sendTrailers/additionalHeaders/write/end/close/destroy/setEncoding/resume/pause/setTimeout/priority and on(...) are the lowered stream members",
  );
}

/** A compatibility request's `req.stream?.method(...)`: the static Node
 * type omits the HTTP/1 undefined arm, so build the runtime guard explicitly.
 * The body receives the narrowed backing stream directly, preserving lazy
 * argument evaluation on the HTTP/1 arm. */
export function lowerCompatStreamOptionalCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
): IrExpr | null {
  if (!ts.isPropertyAccessExpression(call.expression) || !call.expression.questionDotToken)
    return null;
  const stream = call.expression.expression;
  if (!ts.isPropertyAccessExpression(stream) || stream.name.text !== "stream") return null;
  const kind = lowerer.mapTypeOf(lowerer.typeOf(stream.expression))?.kind;
  if (kind !== "httpReq" && kind !== "httpRes") return null;
  const bound = lowerer.chainRecvByNode.get(stream);
  if (bound !== undefined && bound.type.kind === "http2Stream")
    return lowerH2StreamMethodCall(lowerer, call, call.expression, bound);
  const loc = locOf(call);
  const unionT: IrType = {
    kind: "union",
    unionId: lowerer.unions.intern([HTTP2STREAM_T, UNDEFINED_T]),
  };
  const guarded: IrExpr =
    kind === "httpRes"
      ? {
          kind: "libCall",
          fn: "http.resH2Stream",
          args: [coerceToHandle(lowerer, stream.expression, HTTPRES_T)],
          type: unionT,
          loc,
        }
      : {
          kind: "libCall",
          fn: "http.reqH2Stream",
          args: [coerceToHandle(lowerer, stream.expression, HTTPREQ_T)],
          type: unionT,
          loc,
        };
  const id = lowerer.closureName(loc, "", "chain");
  const body = lowerH2StreamMethodCall(lowerer, call, call.expression, {
    kind: "chainRecv",
    id,
    type: HTTP2STREAM_T,
    loc,
  });
  if (body === null) return null;
  if (body.type.kind === "void")
    return { kind: "optChain", id, receiver: guarded, body, type: VOID, loc };
  const type = lowerer.withUndefinedArmOf(body.type);
  if (type === null) return null;
  return {
    kind: "optChain",
    id,
    receiver: guarded,
    body: lowerer.coerceToExpected(body, type),
    type,
    loc,
  };
}

function lowerCompatH2StreamRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
  handle: IrType,
  read: IrLibFn,
  readOrThrow: IrLibFn,
): IrExpr {
  const loc = locOf(expr);
  const parent = expr.parent;
  if (
    ts.isPropertyAccessExpression(parent) &&
    parent.expression === expr &&
    ts.isCallExpression(parent.parent) &&
    parent.parent.expression === parent
  ) {
    const receiver = coerceToHandle(lowerer, expr.expression, handle);
    if (parent.questionDotToken) {
      const type: IrType = {
        kind: "union",
        unionId: lowerer.unions.intern([HTTP2STREAM_T, UNDEFINED_T]),
      };
      return { kind: "libCall", fn: read, args: [receiver], type, loc };
    }
    return {
      kind: "libCall",
      fn: readOrThrow,
      args: [receiver, { kind: "strLit", value: parent.name.text, type: STRING, loc }],
      type: HTTP2STREAM_T,
      loc,
    };
  }
  const receiver = coerceToHandle(lowerer, expr.expression, handle);
  const unionType: IrType = {
    kind: "union",
    unionId: lowerer.unions.intern([HTTP2STREAM_T, UNDEFINED_T]),
  };
  return { kind: "libCall", fn: read, args: [receiver], type: unionType, loc };
}

/** The composed `server.address().port` read — the crypto
 * randomBytes(n).toString(enc) precedent: the AddressInfo record between
 * the two reads never materializes; the runtime answers the bound port
 * directly. Null for every other property shape. */
export function lowerServerProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken && !lowerer.chainHandled.has(expr)) return null;
  const loc = locOf(expr);
  // req.url / req.method — always-present strings on server requests;
  // req.headers.NAME — the `string | undefined` union (envGet's type).
  const recvKind = lowerer.mapTypeOf(lowerer.typeOf(expr.expression))?.kind;
  if (recvKind === "netServer" && lowerer.isStdlibMember(expr)) {
    if (expr.name.text === "listening") {
      const receiver = coerceToHandle(lowerer, expr.expression, NETSERVER_T);
      return { kind: "libCall", fn: "net.serverListening", args: [receiver], type: BOOL, loc };
    }
    if (
      expr.name.text === "maxConnections" ||
      expr.name.text === "dropMaxConnection" ||
      expr.name.text === "maxHeadersCount" ||
      expr.name.text === "maxRequestsPerSocket"
    ) {
      const receiver = coerceToHandle(lowerer, expr.expression, NETSERVER_T);
      const value: IrExpr = {
        kind: "libCall",
        fn:
          expr.name.text === "maxConnections"
            ? "net.serverMaxConnectionsGet"
            : expr.name.text === "dropMaxConnection"
              ? "net.serverDropMaxConnectionGet"
              : expr.name.text === "maxHeadersCount"
                ? "net.serverMaxHeadersCountGet"
                : "net.serverMaxRequestsPerSocketGet",
        args: [receiver],
        type: DYN,
        loc,
      };
      // The property's declared type: an earlier `= undefined` narrows
      // the read's own type to undefined.
      const sym = lowerer.checker.getSymbolAtLocation(expr.name);
      const declared = lowerer.mapTypeOf(
        sym ? lowerer.checker.getTypeOfSymbol(sym) : lowerer.typeOf(expr),
      );
      return declared === null || declared.kind === "dyn"
        ? value
        : lowerer.coerceInto(expr, value, declared);
    }
    const field = httpServerTimeoutField(expr.name.text);
    if (field !== null) {
      const receiver = coerceToHandle(lowerer, expr.expression, NETSERVER_T);
      const selector: IrExpr = { kind: "numLit", value: field, type: F64, loc };
      return {
        kind: "libCall",
        fn: "http.serverTimeoutGet",
        args: [receiver, selector],
        type: F64,
        loc,
      };
    }
  }
  if (recvKind === "httpReq" && lowerer.isStdlibMember(expr)) {
    const name = expr.name.text;
    if (name === "signal") {
      // The message's AbortSignal, built on the first read: it aborts when
      // the message is destroyed or closes unfinished.
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPREQ_T);
      return { kind: "libCall", fn: "http.reqSignal", args: [receiver], type: DYN, loc };
    }
    if (name === "url" || name === "method") {
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPREQ_T);
      const h2Request =
        ts.symbolNameOf(lowerer.typeOf(expr.expression).getSymbol()) === "Http2ServerRequest";
      if (name === "url" && h2Request) {
        // The compatibility request takes url from the frame's :path, so a
        // CONNECT block (which carries none) reads Node's undefined.
        return {
          kind: "libCall",
          fn: "http2.reqUrl",
          args: [receiver],
          type: lowerer.withUndefinedArm(STRING),
          loc,
        };
      }
      const fn: IrLibFn = name === "url" ? "http.reqUrl" : "http.reqMethod";
      return { kind: "libCall", fn, args: [receiver], type: STRING, loc };
    }
    if (name === "statusCode") {
      // `number | undefined` — a real status on client responses, the
      // undefined arm on server requests (Node's IncomingMessage split).
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPREQ_T);
      return {
        kind: "libCall",
        fn: "http.reqStatusCode",
        args: [receiver],
        type: lowerer.withUndefinedArm(F64),
        loc,
      };
    }
    if (name === "socket" || name === "connection") {
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPREQ_T);
      return { kind: "libCall", fn: "http.reqSocket", args: [receiver], type: NETSOCKET_T, loc };
    }
    if (name === "authority" || name === "scheme") {
      // The HTTP/2 request's pseudo-headers.
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPREQ_T);
      return {
        kind: "libCall",
        fn: name === "authority" ? "http2.reqAuthority" : "http2.reqScheme",
        args: [receiver],
        type: STRING,
        loc,
      };
    }
    if (name === "httpVersion") {
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPREQ_T);
      return { kind: "libCall", fn: "http.reqHttpVersion", args: [receiver], type: STRING, loc };
    }
    if (name === "httpVersionMajor" || name === "httpVersionMinor") {
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPREQ_T);
      const fn: IrLibFn =
        name === "httpVersionMajor" ? "http.reqHttpVersionMajor" : "http.reqHttpVersionMinor";
      return { kind: "libCall", fn, args: [receiver], type: F64, loc };
    }
    if (name === "signal") {
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPREQ_T);
      return { kind: "libCall", fn: "http.reqSignal", args: [receiver], type: DYN, loc };
    }
    if (name === "aborted" || name === "complete" || name === "destroyed") {
      // aborted: the connection (or the h2 stream) closed before the
      // response finished; complete: the whole message arrived.
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPREQ_T);
      // The compatibility request of node:http2 is complete once it was
      // aborted or its stream closed, where an HTTP/1 message is complete
      // only when all of it arrived.
      const overStream =
        ts.symbolNameOf(lowerer.typeOf(expr.expression).getSymbol()) === "Http2ServerRequest";
      const fn: IrLibFn =
        name === "aborted"
          ? "http.reqAborted"
          : name === "complete"
            ? overStream
              ? "http2.reqComplete"
              : "http.reqComplete"
            : "http.reqDestroyed";
      return { kind: "libCall", fn, args: [receiver], type: BOOL, loc };
    }
    if (name === "rawHeaders" || name === "rawTrailers") {
      // [name, value, name, value, ...] in arrival order, names in their
      // ORIGINAL case — Node's shape; a fresh string[] per read.
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPREQ_T);
      const fn: IrLibFn = name === "rawHeaders" ? "http.reqRawHeaders" : "http.reqRawTrailers";
      return { kind: "libCall", fn, args: [receiver], type: arrayOf(STRING), loc };
    }
    if (name === "statusMessage") {
      // `string | undefined` — the reason phrase on client responses (""
      // when the status line carried none), undefined on server requests
      // (the statusCode split).
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPREQ_T);
      return {
        kind: "libCall",
        fn: "http.reqStatusMessage",
        args: [receiver],
        type: lowerer.envValueType(),
        loc,
      };
    }
    if (name === "stream") {
      // A plain read keeps the HTTP/1 undefined arm: on an allowHTTP1
      // server req.stream is Node's undefined there, so a presence test,
      // a binding or a nullish default sees it (the direct-call forms
      // above still throw JS's member TypeError for it).
      return lowerCompatH2StreamRead(
        lowerer,
        expr,
        HTTPREQ_T,
        "http.reqH2Stream",
        "http.reqH2StreamOrThrow",
      );
    }
    if (name === "session") {
      // Http2ServerRequest's h2-only members are not exposed through the
      // compatibility request handle yet. The call forms retain their
      // guarded-no-op / unguarded-TypeError stance; other reads fence.
      lowerer.noLowering(
        `reading '${name}' (an HTTP/2-only member) from a request`,
        expr,
        "compatibility requests do not expose their backing h2 stream/session yet; guarded method calls no-op and other reads have no lowering",
      );
    }
    if (
      name === "headers" ||
      name === "trailers" ||
      name === "headersDistinct" ||
      name === "trailersDistinct"
    ) {
      // A JavaScript source reads these through the checked-dynamic view its
      // untyped value takes.
      if (isJsSourceFile(ts.getSourceFileOfNode(expr))) return null;
      // Whole-object reads materialize a typed snapshot record. Per-name
      // reads retain their direct lowerings.
      const mapped = lowerer.mapTypeOf(lowerer.typeOf(expr));
      if (name === "headers" && mapped?.kind === "dyn") {
        /* The header record is the checked-dynamic object itself: bind the
         * runtime's cached headers view (identity, write-through, set-cookie
         * arrays). Per-name reads keep their specialized lowerings. */
        const receiver = coerceToHandle(lowerer, expr.expression, HTTPREQ_T);
        return {
          kind: "libCall",
          fn: "http.reqHeadersView",
          args: [receiver],
          type: DYN,
          loc,
        };
      }
      if (name === "headers" && mapped?.kind === "record") {
        /* The headers OBJECT itself: the same cached instance every read
         * (Node's identity), with set-cookie as an array and writes that
         * persist. A refresh-on-read snapshot would answer a new object,
         * losing both. */
        const receiver = coerceToHandle(lowerer, expr.expression, HTTPREQ_T);
        /* Adopt the runtime object as the record's live capsule: a copy
         * would answer a new object on every read (Node's identity) and
         * lose writes made through the object or an alias. */
        return sharedDynConversion(
          lowerer,
          { kind: "libCall", fn: "http.reqHeadersView", args: [receiver], type: DYN, loc },
          mapped,
          loc,
        );
      }
      if (mapped?.kind === "record") {
        const helper =
          name === "headers"
            ? headersSnapshotHelper(lowerer, mapped.shapeId, loc)
            : name === "trailers"
              ? trailersSnapshotHelper(lowerer, mapped.shapeId, loc)
              : distinctSnapshotHelper(lowerer, mapped.shapeId, loc, name);
        if (helper !== null) {
          const receiver = coerceToHandle(lowerer, expr.expression, HTTPREQ_T);
          return { kind: "call", callee: helper, args: [receiver], type: mapped, loc };
        }
      }
      lowerer.unsupported(
        "SC1090",
        expr,
        `req.${name} as a value of this type (read one field: req.${name}.name or req.${name}[name])`,
      );
    }
  }
  if (recvKind === "httpRes" && lowerer.isStdlibMember(expr) && expr.name.text === "stream") {
    return lowerCompatH2StreamRead(
      lowerer,
      expr,
      HTTPRES_T,
      "http.resH2Stream",
      "http.resH2StreamOrThrow",
    );
  }
  if (recvKind === "netSocket" && expr.name.text === "encrypted") {
    // `boolean | undefined` — Node types `encrypted` on TLSSocket only
    // (true from construction); reading it off a plain socket answers
    // undefined. The @types/node idiom reaches it through a cast
    // (`socket as net.Socket & { encrypted?: boolean }` — proxy.ts's
    // isEncrypted), so the member's declaration is USER code and the
    // stdlib-provenance check deliberately does not apply: the receiver
    // KIND is a real socket either way, and `encrypted` on a socket has
    // exactly one meaning.
    const receiver = coerceToHandle(lowerer, expr.expression, NETSOCKET_T);
    return {
      kind: "libCall",
      fn: "net.sockEncrypted",
      args: [receiver],
      type: lowerer.withUndefinedArm(BOOL),
      loc,
    };
  }
  if (recvKind === "netSocket" && expr.name.text === "authorized") {
    // TLSSocket.authorized — Node's verify verdict (false on plain
    // sockets, servers without requestCert, and unverified clients).
    // Like `encrypted`, no stdlib-provenance gate: the member has exactly
    // one meaning on a socket-kind receiver.
    const receiver = coerceToHandle(lowerer, expr.expression, NETSOCKET_T);
    return { kind: "libCall", fn: "tls.sockAuthorized", args: [receiver], type: BOOL, loc };
  }
  if (
    recvKind === "netSocket" &&
    lowerer.isStdlibMember(expr) &&
    expr.name.text === "alpnProtocol"
  ) {
    // TLSSocket.alpnProtocol: null before the handshake, then the
    // negotiated protocol or false.
    const receiver = coerceToHandle(lowerer, expr.expression, NETSOCKET_T);
    const value: IrExpr = {
      kind: "libCall",
      fn: "tls.sockAlpnProtocol",
      args: [receiver],
      type: DYN,
      loc,
    };
    const declared = lowerer.mapTypeOf(lowerer.typeOf(expr));
    return declared === null || declared.kind === "dyn"
      ? value
      : lowerer.coerceInto(expr, value, declared);
  }
  if (recvKind === "netSocket" && expr.name.text === "authorizationError") {
    // TLSSocket.authorizationError — the verify-failure CODE STRING
    // (DEPTH_ZERO_SELF_SIGNED_CERT, ...) or null when authorized/never
    // verified: Node's exact value shape (a string, not an Error).
    const receiver = coerceToHandle(lowerer, expr.expression, NETSOCKET_T);
    const type: IrType = { kind: "union", unionId: lowerer.unions.intern([STRING, NULL_T]) };
    return { kind: "libCall", fn: "tls.sockAuthError", args: [receiver], type, loc };
  }
  if (recvKind === "netSocket" && lowerer.isStdlibMember(expr) && expr.name.text === "destroyed") {
    // true once the fd is gone (destroy() or full close) — Node's flag,
    // the proxy's re-entrant teardown guard.
    const receiver = coerceToHandle(lowerer, expr.expression, NETSOCKET_T);
    return { kind: "libCall", fn: "net.sockDestroyed", args: [receiver], type: BOOL, loc };
  }
  if (recvKind === "netSocket" && lowerer.isStdlibMember(expr) && expr.name.text === "writable") {
    // Node's stream answer: the write half is open — no end() yet, no FIN
    // sent, fd alive (connecting sockets answer true; writes queue). The
    // proxy's "may I still answer 502" guard.
    const receiver = coerceToHandle(lowerer, expr.expression, NETSOCKET_T);
    return { kind: "libCall", fn: "net.sockWritable", args: [receiver], type: BOOL, loc };
  }
  if (
    recvKind === "netSocket" &&
    lowerer.isStdlibMember(expr) &&
    expr.name.text === "bytesWritten"
  ) {
    // Every byte the write paths accepted (buffered included — Node
    // counts those too; plaintext on TLS sockets).
    const receiver = coerceToHandle(lowerer, expr.expression, NETSOCKET_T);
    return { kind: "libCall", fn: "net.sockBytesWritten", args: [receiver], type: F64, loc };
  }
  if (
    recvKind === "netSocket" &&
    lowerer.isStdlibMember(expr) &&
    (expr.name.text === "writableLength" || expr.name.text === "writableNeedDrain")
  ) {
    // The write buffer's unsent bytes, and whether a write answered false
    // and 'drain' has not fired yet.
    const receiver = coerceToHandle(lowerer, expr.expression, NETSOCKET_T);
    return expr.name.text === "writableLength"
      ? { kind: "libCall", fn: "net.sockWritableLength", args: [receiver], type: F64, loc }
      : { kind: "libCall", fn: "net.sockWritableNeedDrain", args: [receiver], type: BOOL, loc };
  }
  if (recvKind === "netSocket" && lowerer.isStdlibMember(expr) && expr.name.text === "readable") {
    // true until the read half is done (peer FIN / destroy).
    const receiver = coerceToHandle(lowerer, expr.expression, NETSOCKET_T);
    return { kind: "libCall", fn: "net.sockReadable", args: [receiver], type: BOOL, loc };
  }
  if (
    recvKind === "netSocket" &&
    lowerer.isStdlibMember(expr) &&
    (expr.name.text === "bufferSize" || expr.name.text === "autoSelectFamilyAttemptedAddresses")
  ) {
    // Node answers undefined before the socket has a handle (bufferSize)
    // and on the single-address dial (attempted addresses) even though the
    // declarations say number and string[]; the value crosses as a dyn and
    // a use site's slot checks it.
    const receiver = coerceToHandle(lowerer, expr.expression, NETSOCKET_T);
    return {
      kind: "libCall",
      fn: expr.name.text === "bufferSize" ? "net.sockBufferSize" : "net.sockAttemptedAddresses",
      args: [receiver],
      type: DYN,
      loc,
    };
  }
  if (
    recvKind === "netSocket" &&
    lowerer.isStdlibMember(expr) &&
    expr.name.text === "remoteAddress"
  ) {
    // `string | undefined` — Node's read-time caching: a value read while
    // connected survives destroy; never-read sockets answer undefined
    // after close.
    const receiver = coerceToHandle(lowerer, expr.expression, NETSOCKET_T);
    return {
      kind: "libCall",
      fn: "net.sockRemoteAddress",
      args: [receiver],
      type: lowerer.envValueType(),
      loc,
    };
  }
  if (recvKind === "netSocket" && lowerer.isStdlibMember(expr)) {
    const name = expr.name.text;
    // The other address fields: the peer's cached like remoteAddress, the
    // local ones read live (undefined while connecting and after close).
    const field = [
      "remotePort",
      "remoteFamily",
      "localAddress",
      "localPort",
      "localFamily",
    ].indexOf(name);
    if (field >= 0) {
      const receiver = coerceToHandle(lowerer, expr.expression, NETSOCKET_T);
      const value: IrExpr = {
        kind: "libCall",
        fn: "net.sockAddrField",
        args: [receiver, { kind: "numLit", value: field, type: F64, loc }],
        type: DYN,
        loc,
      };
      const declared = lowerer.mapTypeOf(lowerer.typeOf(expr));
      return declared === null || declared.kind === "dyn"
        ? value
        : lowerer.coerceInto(expr, value, declared);
    }
    if (name === "servername") {
      // The SNI name: the client's request on a server socket, the name
      // this client offered otherwise; false without one.
      const receiver = coerceToHandle(lowerer, expr.expression, NETSOCKET_T);
      const value: IrExpr = {
        kind: "libCall",
        fn: "tls.sockDynMember",
        args: [receiver, numLit(0, loc)],
        type: DYN,
        loc,
      };
      const declared = lowerer.mapTypeOf(lowerer.typeOf(expr));
      return declared === null || declared.kind === "dyn"
        ? value
        : lowerer.coerceInto(expr, value, declared);
    }
    const scalar: { fn: IrLibFn; type: IrType } | null =
      name === "bytesRead"
        ? { fn: "net.sockBytesRead", type: F64 }
        : name === "connecting"
          ? { fn: "net.sockConnecting", type: BOOL }
          : name === "pending"
            ? { fn: "net.sockPending", type: BOOL }
            : name === "readyState"
              ? { fn: "net.sockReadyState", type: STRING }
              : name === "timeout"
                ? { fn: "net.sockTimeoutGet", type: DYN }
                : name === "allowHalfOpen"
                  ? { fn: "net.sockAllowHalfOpen", type: BOOL }
                  : null;
    if (scalar !== null) {
      const receiver = coerceToHandle(lowerer, expr.expression, NETSOCKET_T);
      return { kind: "libCall", fn: scalar.fn, args: [receiver], type: scalar.type, loc };
    }
  }
  if (
    recvKind === "httpClientReq" &&
    lowerer.isStdlibMember(expr) &&
    expr.name.text === "destroyed"
  ) {
    const receiver = coerceToHandle(lowerer, expr.expression, HTTPCLIENTREQ_T);
    return { kind: "libCall", fn: "http.clientDestroyed", args: [receiver], type: BOOL, loc };
  }
  if (
    recvKind === "httpClientReq" &&
    lowerer.isStdlibMember(expr) &&
    (expr.name.text === "socket" || expr.name.text === "connection")
  ) {
    const receiver = coerceToHandle(lowerer, expr.expression, HTTPCLIENTREQ_T);
    return { kind: "libCall", fn: "http.clientSocket", args: [receiver], type: NETSOCKET_T, loc };
  }
  if (
    recvKind === "httpClientReq" &&
    lowerer.isStdlibMember(expr) &&
    expr.name.text === "writableCorked"
  ) {
    const receiver = coerceToHandle(lowerer, expr.expression, HTTPCLIENTREQ_T);
    return { kind: "libCall", fn: "http.clientWritableCorked", args: [receiver], type: F64, loc };
  }
  if (
    recvKind === "httpClientReq" &&
    lowerer.isStdlibMember(expr) &&
    (expr.name.text === "writableLength" ||
      expr.name.text === "writableNeedDrain" ||
      expr.name.text === "writableHighWaterMark" ||
      expr.name.text === "writableObjectMode")
  ) {
    // The same OutgoingMessage write-buffer state on a ClientRequest: the
    // request's buffer is a byte stream with Node's 64 KiB default
    // high-water mark and object mode off.
    const receiver = coerceToHandle(lowerer, expr.expression, HTTPCLIENTREQ_T);
    const name = expr.name.text;
    if (name === "writableHighWaterMark") {
      return { kind: "numLit", value: 65536, type: F64, loc };
    }
    if (name === "writableObjectMode") {
      return { kind: "boolLit", value: false, type: BOOL, loc };
    }
    return name === "writableLength"
      ? { kind: "libCall", fn: "http.clientWritableLength", args: [receiver], type: F64, loc }
      : { kind: "libCall", fn: "http.clientWritableNeedDrain", args: [receiver], type: BOOL, loc };
  }
  if (recvKind === "httpClientReq" && lowerer.isStdlibMember(expr)) {
    const name = expr.name.text;
    const strFn: IrLibFn | null =
      name === "method"
        ? "http.clientMethod"
        : name === "path"
          ? "http.clientPath"
          : name === "host"
            ? "http.clientHost"
            : name === "protocol"
              ? "http.clientProtocol"
              : null;
    if (strFn !== null) {
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPCLIENTREQ_T);
      return { kind: "libCall", fn: strFn, args: [receiver], type: STRING, loc };
    }
    const boolFn: IrLibFn | null =
      name === "aborted"
        ? "http.clientAborted"
        : name === "headersSent"
          ? "http.clientHeadersSent"
          : name === "writableEnded" || name === "finished"
            ? "http.clientWritableEnded"
            : name === "writableFinished"
              ? "http.clientWritableFinished"
              : name === "reusedSocket"
                ? "http.clientReusedSocket"
                : null;
    if (boolFn !== null) {
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPCLIENTREQ_T);
      return { kind: "libCall", fn: boolFn, args: [receiver], type: BOOL, loc };
    }
    if (name === "maxHeadersCount") {
      // `number | null`, ordinary property storage: the dyn read coerces
      // into whatever the checker sees at this site.
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPCLIENTREQ_T);
      const value: IrExpr = {
        kind: "libCall",
        fn: "http.clientMaxHeadersCountGet",
        args: [receiver],
        type: DYN,
        loc,
      };
      const sym = lowerer.checker.getSymbolAtLocation(expr.name);
      const declared = lowerer.mapTypeOf(
        sym ? lowerer.checker.getTypeOfSymbol(sym) : lowerer.typeOf(expr),
      );
      return declared === null || declared.kind === "dyn"
        ? value
        : lowerer.coerceInto(expr, value, declared);
    }
  }
  if (httpReqFieldCollection(lowerer, expr.expression) !== null) {
    const collection = httpReqFieldCollection(lowerer, expr.expression)!;
    const receiver = coerceToHandle(
      lowerer,
      (expr.expression as ts.PropertyAccessExpression).expression,
      HTTPREQ_T,
    );
    const key: IrExpr = { kind: "strLit", value: expr.name.text, type: STRING, loc };
    const list = isSetCookieRead(lowerer, expr, collection, key);
    /* A headers read answers the live member: the string it holds or the
     * string[] a repeated name (or a program's write) stores. */
    const headerLive = collection === "headers" && !list;
    const headerListLive = collection === "headers" && list;
    const fn: IrLibFn = headerLive
      ? "http.reqHeaderValue"
      : collection === "trailers"
        ? "http.reqTrailer"
        : collection === "headersDistinct" || list
          ? "http.reqHeaderValues"
          : "http.reqTrailerValues";
    const type =
      collection.endsWith("Distinct") || list
        ? lowerer.withUndefinedArm(arrayOf(STRING))
        : headerLive
          ? (lowerer.mapTypeOf(lowerer.typeOf(expr)) ?? lowerer.envValueType())
          : lowerer.envValueType();
    if (collection === "headers") {
      if (isJsSourceFile(ts.getSourceFileOfNode(expr))) return null;
      if (receiver.type.kind !== "httpReq")
        lowerer.unsupported(
          "SC1090",
          expr,
          "reading req.headers through a value the lowering cannot type as an IncomingMessage",
        );
      // An assigned headers object replaces the one a per-name read goes
      // through too: Node's property read sees what was assigned.
      const recvLocal = lowerer.declareHiddenLocal("%req", HTTPREQ_T);
      const recv = (): IrExpr => varRef(recvLocal.id, HTTPREQ_T, loc);
      const overrideValue: IrExpr = {
        kind: "dynKeyGet",
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
        value: {
          kind: "libCall",
          fn: "http.reqHeadersOverride",
          args: [recv()],
          type: DYN,
          loc,
        },
        type: DYN,
        loc,
      };
      const overrideRead: IrExpr = sharedDynConversion(lowerer, overrideValue, type, loc);
      return {
        kind: "seqExpr",
        stmts: [{ kind: "varDecl", localId: recvLocal.id, init: receiver, loc }],
        result: {
          kind: "ternary",
          cond: {
            kind: "libCall",
            fn: "http.reqHasHeadersOverride",
            args: [recv()],
            type: BOOL,
            loc,
          },
          then: overrideRead,
          else_: headerListLive
            ? sharedDynConversion(
                lowerer,
                {
                  kind: "libCall",
                  fn: "http.reqHeaderListValue",
                  args: [recv(), key],
                  type: DYN,
                  loc,
                },
                type,
                loc,
              )
            : headerLive
              ? sharedDynConversion(
                  lowerer,
                  { kind: "libCall", fn, args: [recv(), key], type: DYN, loc },
                  type,
                  loc,
                )
              : { kind: "libCall", fn, args: [recv(), key], type, loc },
          type,
          loc,
        },
        type,
        loc,
      };
    }
    return { kind: "libCall", fn, args: [receiver, key], type, loc };
  }
  if (recvKind === "httpRes" && lowerer.isStdlibMember(expr) && expr.name.text === "headersSent") {
    const receiver = coerceToHandle(lowerer, expr.expression, HTTPRES_T);
    return { kind: "libCall", fn: "http.resHeadersSent", args: [receiver], type: BOOL, loc };
  }
  if (
    recvKind === "httpRes" &&
    lowerer.isStdlibMember(expr) &&
    expr.name.text === "writableEnded"
  ) {
    const receiver = coerceToHandle(lowerer, expr.expression, HTTPRES_T);
    return { kind: "libCall", fn: "http.resWritableEnded", args: [receiver], type: BOOL, loc };
  }
  if (recvKind === "httpRes" && lowerer.isStdlibMember(expr) && expr.name.text === "finished") {
    const receiver = coerceToHandle(lowerer, expr.expression, HTTPRES_T);
    return { kind: "libCall", fn: "http.resWritableEnded", args: [receiver], type: BOOL, loc };
  }
  if (
    recvKind === "httpRes" &&
    lowerer.isStdlibMember(expr) &&
    expr.name.text === "writableCorked"
  ) {
    const receiver = coerceToHandle(lowerer, expr.expression, HTTPRES_T);
    return { kind: "libCall", fn: "http.resWritableCorked", args: [receiver], type: F64, loc };
  }
  if (
    recvKind === "httpRes" &&
    lowerer.isStdlibMember(expr) &&
    (expr.name.text === "writableLength" || expr.name.text === "writableNeedDrain")
  ) {
    // OutgoingMessage's write-buffer state: the unsent bytes (the corked
    // chunk with its framing, a held head, and the socket's own buffer)
    // and whether a write() that answered false is still waiting for
    // 'drain'.
    const receiver = coerceToHandle(lowerer, expr.expression, HTTPRES_T);
    return expr.name.text === "writableLength"
      ? { kind: "libCall", fn: "http.resWritableLength", args: [receiver], type: F64, loc }
      : { kind: "libCall", fn: "http.resWritableNeedDrain", args: [receiver], type: BOOL, loc };
  }
  if (recvKind === "httpRes" && lowerer.isStdlibMember(expr) && expr.name.text === "statusCode") {
    // 200 until assigned — Node's fresh-response default; the assignment
    // twin lives in lowerHttpResPropertyAssignment.
    const receiver = coerceToHandle(lowerer, expr.expression, HTTPRES_T);
    return { kind: "libCall", fn: "http.resStatusGet", args: [receiver], type: F64, loc };
  }
  if (
    recvKind === "httpRes" &&
    lowerer.isStdlibMember(expr) &&
    expr.name.text === "shouldKeepAlive"
  ) {
    // Node's plain property: the handle answers what an assignment stored
    // (the request's verdict by default), coerced to the declared boolean.
    // The receiver is evaluated once; the assignment twin lives in
    // lowerHttpResPropertyAssignment.
    const recvLocal = lowerer.declareHiddenLocal("%res", HTTPRES_T);
    const recv = (): IrExpr => varRef(recvLocal.id, HTTPRES_T, loc);
    const raw: IrExpr = {
      kind: "dynKeyGet",
      value: lowerer.coerceToExpected(recv(), DYN),
      key: { kind: "strLit", value: "shouldKeepAlive", type: STRING, loc },
      type: DYN,
      loc,
    };
    // A JavaScript source sees the value as stored (0 reads back 0); a
    // typed read is the declared boolean.
    const isJs = isJsSourceFile(ts.getSourceFileOfNode(expr));
    return {
      kind: "seqExpr",
      stmts: [
        {
          kind: "varDecl",
          localId: recvLocal.id,
          init: coerceToHandle(lowerer, expr.expression, HTTPRES_T),
          loc,
        },
      ],
      result: isJs ? raw : lowerer.coerceToExpected(raw, BOOL),
      type: isJs ? DYN : BOOL,
      loc,
    };
  }
  if (
    recvKind === "httpRes" &&
    lowerer.isStdlibMember(expr) &&
    expr.name.text === "statusMessage"
  ) {
    // HTTP/2 has no reason phrase: the compat response answers "", and the
    // first read reports Node's one-time UnsupportedWarning (next tick).
    // The receiver expression is still evaluated.
    if (ts.symbolNameOf(lowerer.typeOf(expr.expression).getSymbol()) === "Http2ServerResponse") {
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPRES_T);
      return {
        kind: "seqExpr",
        stmts: [
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "http2.statusMessageRead",
              args: [receiver],
              type: VOID,
              loc,
            },
            loc,
          },
        ],
        result: { kind: "strLit", value: "", type: STRING, loc },
        type: STRING,
        loc,
      };
    }
    // Unset until the head is sent; then the assigned or default reason.
    const receiver = coerceToHandle(lowerer, expr.expression, HTTPRES_T);
    return {
      kind: "libCall",
      fn: "http.resStatusMsgGet",
      args: [receiver],
      type: lowerer.withUndefinedArm(STRING),
      loc,
    };
  }
  if (recvKind === "httpRes" && lowerer.isStdlibMember(expr)) {
    const name = expr.name.text;
    if (name === "req") {
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPRES_T);
      return { kind: "libCall", fn: "http.resRequest", args: [receiver], type: HTTPREQ_T, loc };
    }
    if (name === "socket" || name === "connection") {
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPRES_T);
      const type: IrType = { kind: "union", unionId: lowerer.unions.intern([NETSOCKET_T, NULL_T]) };
      return { kind: "libCall", fn: "http.resSocket", args: [receiver], type, loc };
    }
    if (name === "writableFinished") {
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPRES_T);
      return { kind: "libCall", fn: "http.resWritableFinished", args: [receiver], type: BOOL, loc };
    }
    if (name === "writableHighWaterMark") {
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPRES_T);
      return {
        kind: "libCall",
        fn: "http.resWritableHighWaterMark",
        args: [receiver],
        type: F64,
        loc,
      };
    }
    if (name === "writableObjectMode") {
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPRES_T);
      return {
        kind: "libCall",
        fn: "http.resWritableObjectMode",
        args: [receiver],
        type: BOOL,
        loc,
      };
    }
    if (name === "destroyed") {
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPRES_T);
      return { kind: "libCall", fn: "http.resDestroyed", args: [receiver], type: BOOL, loc };
    }
    if (name === "sendDate" || name === "strictContentLength") {
      const receiver = coerceToHandle(lowerer, expr.expression, HTTPRES_T);
      const fn: IrLibFn =
        name === "sendDate" ? "http.resSendDateGet" : "http.resStrictContentLengthGet";
      return { kind: "libCall", fn, args: [receiver], type: BOOL, loc };
    }
  }
  if (recvKind === "http2Session" && lowerer.isStdlibMember(expr)) {
    const m = expr.name.text;
    const recv = () => coerceToHandle(lowerer, expr.expression, HTTP2SESSION_T);
    if (m === "closed")
      return { kind: "libCall", fn: "http2.sessionClosed", args: [recv()], type: BOOL, loc };
    if (m === "destroyed")
      return { kind: "libCall", fn: "http2.sessionDestroyed", args: [recv()], type: BOOL, loc };
    if (m === "connecting")
      return { kind: "libCall", fn: "http2.sessionConnecting", args: [recv()], type: BOOL, loc };
    if (m === "encrypted")
      return { kind: "libCall", fn: "http2.sessionEncrypted", args: [recv()], type: BOOL, loc };
    if (m === "type")
      return { kind: "libCall", fn: "http2.sessionType", args: [recv()], type: F64, loc };
    if (m === "alpnProtocol")
      return { kind: "libCall", fn: "http2.sessionAlpn", args: [recv()], type: STRING, loc };
    if (m === "socket")
      return { kind: "libCall", fn: "http2.sessionSocket", args: [recv()], type: NETSOCKET_T, loc };
    if (m === "pendingSettingsAck")
      return {
        kind: "libCall",
        fn: "http2.sessionPendingSettingsAck",
        args: [recv()],
        type: BOOL,
        loc,
      };
    if (m === "localSettings" || m === "remoteSettings") {
      // The settings record crosses as a dyn value (the d.ts types it
      // `any`): member reads ride the checked-dynamic keyed read.
      return {
        kind: "libCall",
        fn: "http2.sessionSettingsGet",
        args: [recv(), boolLit(m === "localSettings", loc)],
        type: DYN,
        loc,
      };
    }
    if (m === "state" || m === "originSet") {
      return {
        kind: "libCall",
        fn: m === "state" ? "http2.sessionState" : "http2.sessionOriginSet",
        args: [recv()],
        type: DYN,
        loc,
      };
    }
  }
  if (recvKind === "http2Stream" && lowerer.isStdlibMember(expr)) {
    const m = expr.name.text;
    const recv = () => coerceToHandle(lowerer, expr.expression, HTTP2STREAM_T);
    if (m === "id")
      return { kind: "libCall", fn: "http2.streamId", args: [recv()], type: F64, loc };
    if (m === "rstCode")
      return { kind: "libCall", fn: "http2.streamRstCode", args: [recv()], type: F64, loc };
    if (m === "destroyed")
      return { kind: "libCall", fn: "http2.streamDestroyed", args: [recv()], type: BOOL, loc };
    if (m === "closed")
      return { kind: "libCall", fn: "http2.streamClosed", args: [recv()], type: BOOL, loc };
    if (m === "aborted")
      return { kind: "libCall", fn: "http2.streamAborted", args: [recv()], type: BOOL, loc };
    if (m === "pending")
      return { kind: "libCall", fn: "http2.streamPending", args: [recv()], type: BOOL, loc };
    if (m === "headersSent")
      return { kind: "libCall", fn: "http2.streamHeadersSent", args: [recv()], type: BOOL, loc };
    if (m === "sentHeaders" || m === "sentInfoHeaders" || m === "sentTrailers" || m === "state") {
      const fn: IrLibFn =
        m === "sentHeaders"
          ? "http2.streamSentHeaders"
          : m === "sentInfoHeaders"
            ? "http2.streamSentInfoHeaders"
            : m === "sentTrailers"
              ? "http2.streamSentTrailers"
              : "http2.streamState";
      return { kind: "libCall", fn, args: [recv()], type: DYN, loc };
    }
    if (m === "endAfterHeaders")
      return {
        kind: "libCall",
        fn: "http2.streamEndAfterHeaders",
        args: [recv()],
        type: BOOL,
        loc,
      };
    if (m === "bufferSize")
      return {
        kind: "libCall",
        fn: "http2.streamBufferSize",
        args: [recv()],
        type: F64,
        loc,
      };
    if (m === "session")
      return {
        kind: "libCall",
        fn: "http2.streamSession",
        args: [recv()],
        type: HTTP2SESSION_T,
        loc,
      };
  }
  if (expr.name.text !== "port") return null;
  const recv = expr.expression;
  if (!ts.isCallExpression(recv) || recv.questionDotToken || recv.arguments.nodes.length !== 0)
    return null;
  if (!ts.isPropertyAccessExpression(recv.expression)) return null;
  const inner = recv.expression;
  if (inner.name.text !== "address" || inner.questionDotToken) return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(inner.expression))?.kind !== "netServer") return null;
  if (!lowerer.isStdlibMember(inner)) return null;
  const receiver = coerceToHandle(lowerer, inner.expression, NETSERVER_T);
  if (unixListenReachable(lowerer)) {
    const local = lowerer.declareHiddenLocal("%addressServer", NETSERVER_T);
    const server = (): IrExpr => varRef(local.id, NETSERVER_T, loc);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: local.id, init: receiver, loc },
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "net.serverAddressCheck",
            args: [server()],
            type: VOID,
            loc,
          },
          loc,
        },
      ],
      result: { kind: "libCall", fn: "net.serverPort", args: [server()], type: F64, loc },
      type: F64,
      loc,
    };
  }
  return { kind: "libCall", fn: "net.serverPort", args: [receiver], type: F64, loc };
}

/** The (req, res) request-handler argument — http.createServer's, https
 * createServer's, http.Server's, and server.on("request")'s shared shape
 * check: at most two parameters typed (IncomingMessage, ServerResponse).
 * A value-returning handler adapts through the cast-and-discard helper
 * (Node ignores handler results — the writeHead-chaining body
 * `(req, res) => res.writeHead(200).end()` is the motivating shape). */
function lowerRequestHandlerArg(lowerer: Lowerer, node: ts.Expression): IrExpr {
  const cb = lowerer.lowerExpr(node);
  if (cb.type.kind === "dyn") {
    // A CHECKED-DYNAMIC handler (test/common's mustCall wrapper around
    // the (req, res) listener — the canonical suite shape): adapt
    // through the dynCheck function boundary. The adapter boxes req/res
    // as dyn HANDLE values (SCR_DYN_HANDLE — reference identity) and
    // calls the wrapper through the checked-dynamic machinery; member
    // uses inside the wrapped body dispatch back onto the same http
    // entry points at runtime.
    return {
      kind: "dynCheck",
      value: cb,
      type: funcOf([HTTPREQ_T, HTTPRES_T], VOID),
      loc: locOf(node),
    };
  }
  if (
    cb.type.kind === "func" &&
    (cb.type.rest === true ||
      (cb.type.params.length > 0 && cb.type.params.every((p) => p.kind === "dyn"))) &&
    canBoxFuncIntoDyn(
      cb.type,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  ) {
    // A hoisted plain-JS handler (`http.createServer(handle)` where
    // `function handle(req, res)` has no contextual type — dyn params),
    // or an arguments-reading rest function: box it and adapt exactly
    // like the dyn case — req/res arrive as HANDLE boxes and the body's
    // member uses dispatch at runtime.
    const boxed: IrExpr = { kind: "dynFrom", value: cb, type: DYN, loc: locOf(node) };
    return {
      kind: "dynCheck",
      value: boxed,
      type: funcOf([HTTPREQ_T, HTTPRES_T], VOID),
      loc: locOf(node),
    };
  }
  if (cb.type.kind !== "func" || cb.type.params.length > 2) {
    lowerer.unsupported(
      "SC1090",
      node,
      "request handlers with more than two parameters (use (req, res))",
    );
  }
  const [p0, p1] = cb.type.params;
  if ((p0 !== undefined && p0.kind !== "httpReq") || (p1 !== undefined && p1.kind !== "httpRes")) {
    lowerer.unsupported(
      "SC1090",
      node,
      "request handlers whose parameters are not (req: IncomingMessage, res: ServerResponse)",
    );
  }
  return voidizedCallback(lowerer, cb, locOf(node));
}

/** The numeric http.Server option keys and the matching runtime field
 * selectors (httpServerTimeoutField's ABI). */
const HTTP_SERVER_TIMEOUT_OPTION_FIELDS: Readonly<Record<string, number>> = {
  requestTimeout: 3,
  headersTimeout: 2,
  keepAliveTimeout: 1,
  keepAliveTimeoutBuffer: 4,
};

type HttpServerOptionKey =
  | "requestTimeout"
  | "headersTimeout"
  | "keepAliveTimeout"
  | "keepAliveTimeoutBuffer"
  | "connectionsCheckingInterval"
  | "maxHeaderSize"
  | "rejectNonStandardBodyWrites";

/** One modeled http.Server option value, kept in options-literal order so
 * the helper's arguments evaluate where Node evaluates the literal; the
 * helper body then applies them in Node's constructor order. */
interface HttpServerOptionValue {
  key: HttpServerOptionKey;
  /** The lowered value expression, evaluated at the call site in literal
   * order as Node evaluates the options object. */
  value: IrExpr;
  /** The helper parameter that receives it. */
  paramId: string;
  type: "dyn" | "f64" | "bool";
}

/** The http.createServer / http.Server options object — { requireHostHeader?,
 * joinDuplicateHeaders?, requestTimeout?, headersTimeout?, keepAliveTimeout?,
 * keepAliveTimeoutBuffer?, connectionsCheckingInterval?, maxHeaderSize?,
 * rejectNonStandardBodyWrites? }. The parser flags are literal booleans; the
 * numeric options keep their optional-undefined arm until the runtime runs
 * Node's validateInteger ladder and the headersTimeout default/ordering
 * check. Other documented keys fence by name; undocumented keys drop like
 * Node drops them. */
type HttpServerOptionPlan = {
  joinDup: boolean;
  allowMissingHost: boolean;
  values: HttpServerOptionValue[];
};

function lowerHttpServerOptions(
  lowerer: Lowerer,
  node: ts.Expression,
  what: string,
  skipKey?: (key: string) => boolean,
): HttpServerOptionPlan {
  if (!ts.isObjectLiteralExpression(node)) {
    lowerer.noLowering(
      `${what} with a non-literal options argument`,
      node,
      "pass the options as an object literal: { requireHostHeader?, joinDuplicateHeaders?, keepAliveTimeout? }",
    );
  }
  let joinDup = false;
  let allowMissingHost = false;
  const values: HttpServerOptionValue[] = [];
  const addValue = (
    key: HttpServerOptionKey,
    value: IrExpr,
    type: HttpServerOptionValue["type"],
  ): void => {
    if (values.some((v) => v.key === key)) {
      lowerer.noLowering(
        `${what} with duplicate ${key} options`,
        node,
        `write ${key} once in the options literal`,
      );
    }
    values.push({ key, value, paramId: `o.${values.length}`, type });
  };
  const lowerValue = (
    prop: ts.ObjectLiteralElementLike,
    initializer: ts.Expression | null,
  ): IrExpr =>
    initializer !== null
      ? lowerer.lowerExpr(initializer)
      : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
  for (const prop of node.properties.nodes) {
    let initializer: ts.Expression | null;
    if (
      ts.isPropertyAssignment(prop) &&
      (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
    ) {
      initializer = prop.initializer;
    } else if (ts.isShorthandPropertyAssignment(prop)) {
      initializer = null;
    } else {
      lowerer.noLowering(
        `${what} options with computed keys or spreads`,
        prop,
        "each option must be a plain `name: value` (or shorthand) entry with a literal key",
      );
    }
    const key = (prop.name as ts.Identifier | ts.StringLiteral).text;
    // https.createServer's bag also carries the TLS keys, which the TLS
    // lowering reads or fences; leave them to it.
    if (skipKey !== undefined && skipKey(key)) continue;
    if (key === "requireHostHeader") {
      if (initializer !== null && initializer.kind === ts.SyntaxKind.FalseKeyword) {
        allowMissingHost = true;
        continue;
      }
      if (initializer !== null && initializer.kind === ts.SyntaxKind.TrueKeyword) {
        allowMissingHost = false;
        continue;
      }
      lowerer.noLowering(
        `${what} with a non-literal requireHostHeader option`,
        prop,
        "the lowered forms are the literals requireHostHeader: true and false",
      );
      continue;
    }
    if (key === "joinDuplicateHeaders") {
      // Literal true/false: the flag decides parse-time read semantics,
      // so a runtime value would pick one without a diagnostic — fence dynamics.
      if (initializer !== null && initializer.kind === ts.SyntaxKind.TrueKeyword) {
        joinDup = true;
        continue;
      }
      if (initializer !== null && initializer.kind === ts.SyntaxKind.FalseKeyword) {
        joinDup = false; /* Node's default: repeats keep the first value */
        continue;
      }
      lowerer.noLowering(
        `${what} with a non-literal joinDuplicateHeaders option`,
        prop,
        'the lowered forms are the literals joinDuplicateHeaders: true (repeats join ", ") and false (the keep-first default)',
      );
    }
    if (key === "maxHeaderSize") {
      // The header size bound (Node's validateInteger runs in the runtime).
      const raw = lowerValue(prop, initializer);
      if (raw.type.kind !== "f64") {
        lowerer.noLowering(
          `${what} with a '${lowerer.fmt(raw.type)}' maxHeaderSize option`,
          prop,
          "maxHeaderSize is a number",
        );
      }
      addValue("maxHeaderSize", raw, "f64");
      continue;
    }
    if (key === "rejectNonStandardBodyWrites") {
      // Boolean in Node's validateBoolean ladder; the value crosses as dyn
      // so an untyped source's non-boolean gets the runtime's named error.
      const raw = lowerValue(prop, initializer);
      const value = lowerer.coerceToExpected(raw, DYN);
      if (value.type.kind !== "dyn") {
        lowerer.noLowering(
          `${what} with a rejectNonStandardBodyWrites value that cannot cross the runtime option boundary`,
          prop,
          "rejectNonStandardBodyWrites is a boolean or undefined",
        );
      }
      addValue("rejectNonStandardBodyWrites", value, "dyn");
      continue;
    }
    const field = HTTP_SERVER_TIMEOUT_OPTION_FIELDS[key];
    if (field !== undefined || key === "connectionsCheckingInterval") {
      const raw = lowerValue(prop, initializer);
      const value = lowerer.coerceToExpected(raw, DYN);
      if (value.type.kind !== "dyn") {
        lowerer.noLowering(
          `${what} with a ${key} value that cannot cross the runtime option boundary`,
          prop,
          `${key} is a number or undefined`,
        );
      }
      // Preserve the optional field's undefined arm until runtime: Node
      // treats it as absent, while numbers take the constructor-only
      // integer/range ladder and dynamic non-numbers get its named type
      // error. Coercing eagerly to F64 would reject the valid explicit-
      // undefined spelling before the option helper sees it.
      addValue(key as HttpServerOptionKey, value, "dyn");
      continue;
    }
    fenceOrDropOptionKey(
      lowerer,
      prop,
      key,
      what,
      HTTP_SERVER_DOCUMENTED_OPTIONS,
      "requireHostHeader, joinDuplicateHeaders, requestTimeout, headersTimeout, keepAliveTimeout, keepAliveTimeoutBuffer, connectionsCheckingInterval, maxHeaderSize, and rejectNonStandardBodyWrites are the supported options",
    );
    // An undocumented key, dropped like Node drops it.
  }
  return { joinDup, allowMissingHost, values };
}

/** Wrap a freshly created HTTP or HTTPS server with the modeled
 * createServer option setters (Node's constructor order), or answer it
 * unchanged when no modeled option was supplied. */
function applyHttpServerOptions(
  lowerer: Lowerer,
  opts: HttpServerOptionPlan,
  server: IrExpr,
  loc: SrcLoc,
): IrExpr {
  if (!opts.joinDup && !opts.allowMissingHost && opts.values.length === 0) return server;
  // The option-setting composition: an interned helper takes the option
  // values first, in options-literal order (Node evaluates the literal
  // before the constructor reads any field), then the fresh server, applies
  // the modeled options in Node's constructor order, and answers the server
  // as the constructor/factory result.
  const irTypeOf = (v: HttpServerOptionValue): IrType =>
    v.type === "dyn" ? DYN : v.type === "f64" ? F64 : BOOL;
  const signature = `${opts.joinDup ? 1 : 0}:${opts.allowMissingHost ? 1 : 0}:${opts.values
    .map((v) => `${v.key}=${v.type}`)
    .join(",")}`;
  const key = `server.opts:${signature}`;
  const existing = lowerer.arrHofHelpers.get(key);
  const name = existing ?? keyedHelperName(lowerer, "%server.opts", key);
  if (!existing) {
    lowerer.arrHofHelpers.set(key, name);
    const params = [
      ...opts.values.map((v) => ({ localId: v.paramId, name: v.key, type: irTypeOf(v) })),
      { localId: "s.0", name: "s", type: NETSERVER_T },
    ];
    const ref: IrExpr = { kind: "varRef", localId: "s.0", type: NETSERVER_T, loc };
    const byKey = new Map(opts.values.map((v) => [v.key, v] as const));
    const valueRef = (k: HttpServerOptionKey): IrExpr => {
      const v = byKey.get(k)!;
      return { kind: "varRef", localId: v.paramId, type: irTypeOf(v), loc };
    };
    const body: IrStmt[] = [];
    const apply = (fn: IrLibFn, args: IrExpr[]): void => {
      body.push({ kind: "exprStmt", expr: { kind: "libCall", fn, args, type: VOID, loc }, loc });
    };
    // Node's storeHTTPOptions order: maxHeaderSize, requestTimeout,
    // headersTimeout (with its default and the <= requestTimeout check),
    // keepAliveTimeout, keepAliveTimeoutBuffer, connectionsCheckingInterval,
    // then the parser flags.
    if (byKey.has("maxHeaderSize"))
      apply("http.serverMaxHeaderSize", [ref, valueRef("maxHeaderSize")]);
    for (const option of ["requestTimeout", "headersTimeout"] as const) {
      if (!byKey.has(option)) continue;
      apply("http.serverTimeoutOptionSet", [
        ref,
        numLit(HTTP_SERVER_TIMEOUT_OPTION_FIELDS[option]!, loc),
        valueRef(option),
      ]);
    }
    if (byKey.has("requestTimeout") || byKey.has("headersTimeout")) {
      // The DYN value distinguishes an explicit undefined (Node treats it as
      // absent and derives the default) from a number.
      const headersValue: IrExpr = byKey.has("headersTimeout")
        ? valueRef("headersTimeout")
        : {
            kind: "dynFrom",
            value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
            type: DYN,
            loc,
          };
      apply("http.serverHeadersTimeoutDefault", [ref, headersValue]);
    }
    for (const option of ["keepAliveTimeout", "keepAliveTimeoutBuffer"] as const) {
      if (!byKey.has(option)) continue;
      apply("http.serverTimeoutOptionSet", [
        ref,
        numLit(HTTP_SERVER_TIMEOUT_OPTION_FIELDS[option]!, loc),
        valueRef(option),
      ]);
    }
    if (byKey.has("connectionsCheckingInterval"))
      apply("http.serverConnectionsCheckingInterval", [
        ref,
        valueRef("connectionsCheckingInterval"),
      ]);
    if (opts.joinDup) apply("http.serverJoinDupHeaders", [ref]);
    if (opts.allowMissingHost) apply("http.serverAllowMissingHostHeader", [ref]);
    if (byKey.has("rejectNonStandardBodyWrites"))
      apply("http.serverRejectNonStandardBodyWrites", [
        ref,
        valueRef("rejectNonStandardBodyWrites"),
      ]);
    body.push({ kind: "return", value: ref, loc });
    lowerer.liftedFns.push({
      name,
      params,
      returnType: NETSERVER_T,
      locals: params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
      body,
      loc,
    });
  }
  return {
    kind: "call",
    callee: name,
    args: [...opts.values.map((v) => v.value), server],
    type: NETSERVER_T,
    loc,
  };
}

/** The shared createServer([options][, handler]) shapes behind
 * http.createServer, http.Server, and `new http.Server`: no arguments
 * (the on("request") route), a lone handler, a lone options object, and
 * (options, handler). Modeled option values wrap the construction in an
 * interned option-setting helper. */
function lowerHttpCreateServerForms(
  lowerer: Lowerer,
  expr: ts.CallExpression | ts.NewExpression,
  what: string,
  loc: SrcLoc,
): IrExpr {
  const args: readonly ts.Expression[] = expr.arguments?.nodes ?? [];
  if (args.length > 2) {
    lowerer.noLowering(
      `${what} with ${args.length} arguments`,
      expr,
      `the supported forms are ${what}([options][, (req, res) => ...])`,
    );
  }
  let optsNode: ts.Expression | null = null;
  let handlerNode: ts.Expression | null = null;
  if (args.length === 2) {
    optsNode = args[0]!;
    handlerNode = args[1]!;
  } else if (args.length === 1) {
    if (ts.isObjectLiteralExpression(args[0]!)) optsNode = args[0]!;
    else handlerNode = args[0]!;
  }
  const opts =
    optsNode !== null
      ? lowerHttpServerOptions(lowerer, optsNode, what)
      : { joinDup: false, allowMissingHost: false, values: [] as HttpServerOptionValue[] };
  const server: IrExpr =
    handlerNode !== null
      ? {
          kind: "libCall",
          fn: "http.createServer",
          args: [lowerRequestHandlerArg(lowerer, handlerNode)],
          type: NETSERVER_T,
          loc,
        }
      : { kind: "libCall", fn: "http.createServerEmpty", args: [], type: NETSERVER_T, loc };
  return applyHttpServerOptions(lowerer, opts, server, loc);
}

/** `new http.Server([options][, handler])` — the constructor spelling of
 * createServer (Node's Server class IS the factory's product); called
 * from lowerNew ahead of the stdlib-constructor fence. Null when the
 * callee is not the http module's Server. */
/** `new http.Agent(opts?)` / `new https.Agent(opts?)` (property access or
 * named import): the Agent lowers to a checked-dynamic HANDLE —
 * getName/destroy and the sockets/requests/freeSockets counters dispatch
 * through the dyn handle ops, and the request path threads it (the
 * requestAgent rows). Options parse at the LITERAL construction site:
 * keepAlive (a boolean value: finished connections return to the free
 * list), keepAliveMsecs / maxSockets / maxFreeSockets / timeout / port as
 * numbers, scheduling as a value the runtime validates ('fifo' or
 * 'lifo'), other documented keys fence by name, and undocumented keys
 * drop like Node drops them. Null when the callee isn't the http/https
 * Agent. */
export function lowerHttpAgentNew(lowerer: Lowerer, expr: ts.NewExpression): IrExpr | null {
  const callee = expr.expression;
  const bi =
    ts.isPropertyAccessExpression(callee) && callee.name.text === "Agent"
      ? lowerer.builtinMemberOf(callee)
      : ts.isIdentifier(callee)
        ? lowerer.builtinImportOf(callee)
        : null;
  if (!bi || bi.member !== "Agent" || (bi.module !== "http" && bi.module !== "https")) return null;
  const loc = locOf(expr);
  const api = `new ${bi.module}.Agent`;

  let keepAlive: IrExpr = boolLit(false, loc);
  let kaMsecs: IrExpr = numLit(-1, loc);
  let maxSockets: IrExpr = numLit(-1, loc);
  let maxFree: IrExpr = numLit(-1, loc);
  let maxTotal: IrExpr = numLit(-1, loc);
  let maxTotalSet = false;
  let timeout: IrExpr = numLit(-1, loc);
  let port: IrExpr = numLit(-1, loc);
  let scheduling: IrExpr = lowerer.coerceToExpected(strLit("lifo", loc), DYN);
  const args = expr.arguments?.nodes ?? [];
  if (args.length > 1) {
    lowerer.noLowering(
      `${api} with ${args.length} arguments`,
      expr,
      "the supported form is new Agent(options?)",
    );
  }
  if (args.length === 1) {
    const optsNode = withoutParenthesesAssertions(args[0]!);
    if (!ts.isObjectLiteralExpression(optsNode)) {
      lowerer.noLowering(
        `${api} with a non-literal options value`,
        args[0]!,
        "spell the options as an object literal at the construction site",
      );
    }
    for (const prop of optsNode.properties.nodes) {
      if (ts.isSpreadAssignment(prop)) {
        lowerer.noLowering(`${api} with an options spread`, prop, "write each option inline");
      }
      let initializer: ts.Expression | null;
      if (
        ts.isPropertyAssignment(prop) &&
        (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
      ) {
        initializer = prop.initializer;
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        initializer = null;
      } else {
        lowerer.noLowering(
          `${api} options with computed keys`,
          prop,
          "each option must be a plain `name: value` (or shorthand) entry with a literal key",
        );
      }
      const key = (prop.name as ts.Identifier | ts.StringLiteral).text;
      const lowerVal = (want: "bool" | "f64"): IrExpr => {
        const v =
          initializer !== null
            ? lowerer.lowerExpr(initializer)
            : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
        if (v.type.kind === "dyn") {
          return {
            kind: "dynCheck",
            value: v,
            type: want === "bool" ? BOOL : F64,
            loc: locOf(prop),
          };
        }
        if (v.type.kind !== want) {
          lowerer.noLowering(
            `a ${api} '${key}' option of '${lowerer.fmt(v.type)}' values`,
            prop,
            want === "bool"
              ? "the option value must be a boolean"
              : "the option value must be a number",
          );
        }
        return v;
      };
      switch (key) {
        case "keepAlive":
          keepAlive = lowerVal("bool");
          break;
        case "keepAliveMsecs":
          kaMsecs = lowerVal("f64");
          break;
        case "maxSockets":
          maxSockets = lowerVal("f64");
          break;
        case "maxFreeSockets":
          maxFree = lowerVal("f64");
          break;
        case "maxTotalSockets":
          // Node's cap across every name, not just this one; the runtime
          // validates it the way the constructor does (>= 1)
          maxTotal = lowerVal("f64");
          maxTotalSet = true;
          break;
        case "timeout":
          timeout = lowerVal("f64");
          break;
        case "port":
          // Node merges agent options under portless request options —
          // the settable defaultPort carries this one.
          port = lowerVal("f64");
          break;
        case "scheduling": {
          // 'fifo' | 'lifo' (falsy = 'lifo'), validated by the runtime
          const v =
            initializer !== null
              ? lowerer.lowerExpr(initializer)
              : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
          scheduling = lowerer.coerceToExpected(v, DYN);
          break;
        }
        default:
          fenceOrDropOptionKey(
            lowerer,
            prop,
            key,
            api,
            bi.module === "https" ? HTTPS_AGENT_DOCUMENTED_OPTIONS : AGENT_DOCUMENTED_OPTIONS,
            bi.module === "https"
              ? "keepAlive, keepAliveMsecs, maxSockets, maxFreeSockets, maxTotalSockets, timeout, port, and scheduling are the supported options; pass TLS options such as ca and rejectUnauthorized on each https.request"
              : "keepAlive, keepAliveMsecs, maxSockets, maxFreeSockets, maxTotalSockets, timeout, port, and scheduling are the supported options",
          );
      }
    }
  }
  return {
    kind: "libCall",
    fn: "http.agentNew",
    args: [
      boolLit(bi.module === "https", loc),
      keepAlive,
      kaMsecs,
      maxSockets,
      maxFree,
      boolLit(maxTotalSet, loc),
      maxTotal,
      timeout,
      port,
      scheduling,
    ],
    type: DYN,
    loc,
  };
}

export function lowerHttpServerNew(lowerer: Lowerer, expr: ts.NewExpression): IrExpr | null {
  const callee = expr.expression;
  const isHttpServer =
    (ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "Server" &&
      lowerer.builtinMemberOf(callee)?.module === "http") ||
    (ts.isIdentifier(callee) &&
      lowerer.builtinImportOf(callee)?.module === "http" &&
      lowerer.builtinImportOf(callee)?.member === "Server");
  if (!isHttpServer) return null;
  return lowerHttpCreateServerForms(lowerer, expr, "new http.Server", locOf(expr));
}

/** `new tls.TLSSocket(socket, options)` in server mode: a new TLS socket
 * takes over the socket's connection and runs the server handshake
 * (scr_tls_wrap_socket). The options record reads at runtime, the
 * tls.connect precedent. A literal's secureContext member is a
 * SecureContext handle, which the checked-dynamic record cannot hold, so
 * it passes as its own argument; members after it must be free of side
 * effects, because it is read after them. Node never starts the handshake
 * of a client-mode TLSSocket, so a literal without isServer: true fences
 * here. */
/** `new net.Socket([options])`: an unconnected socket. allowHalfOpen and
 * signal lower (the signal destroys the socket on abort, as Node's
 * addAbortSignal does); the descriptor form (a number argument or
 * options.fd) and the readable/writable sides need the stream-side
 * plumbing this surface does not model, so they fence by name. */
export function lowerNetSocketNew(lowerer: Lowerer, expr: ts.NewExpression): IrExpr | null {
  const callee = expr.expression;
  const isNetSocket =
    (ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "Socket" &&
      (lowerer.builtinMemberOf(callee)?.module === "net" ||
        lowerer.builtinNamespaceModuleOf(callee.expression) === "net")) ||
    (ts.isIdentifier(callee) &&
      (() => {
        const bi = lowerer.builtinImportOf(callee);
        return bi?.module === "net" && bi.member === "Socket";
      })());
  if (!isNetSocket) return null;
  const loc = locOf(expr);
  const HINT = "the modelled form is new net.Socket([options]) with allowHalfOpen and signal";
  const args = expr.arguments?.nodes ?? [];
  if (args.length > 1 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering(`new net.Socket with ${args.length} argument(s)`, expr, HINT);
  }
  let node: ts.Expression | undefined = args[0];
  while (node !== undefined && ts.isParenthesizedExpression(node)) node = node.expression;
  let options: IrExpr = dynUndefinedExpr(loc);
  /* whether a signal can reach the construction: a bare call or a literal
   * without a signal member cannot carry one, so the emitted call need not
   * reference the abort-listener helper (and its runtime unit) */
  let hasSignal = node !== undefined;
  if (node !== undefined) {
    if (ts.isNumericLiteral(node)) {
      lowerer.noLowering(
        "new net.Socket(fd)",
        node,
        "this surface models no descriptor adoption; the modelled form is new net.Socket([options])",
      );
    } else if (ts.isObjectLiteralExpression(node)) {
      const nameOf = (p: ts.ObjectLiteralElementLike): string | null =>
        (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
        (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
          ? p.name.text
          : null;
      /* a spread or a computed name may carry a signal the lowering cannot
       * see, so both keep the helper reference (and its runtime unit) */
      hasSignal = node.properties.nodes.some((p) => nameOf(p) === "signal" || nameOf(p) === null);
      for (const p of node.properties.nodes) {
        const name = nameOf(p);
        if (name !== null && name !== "allowHalfOpen" && name !== "signal") {
          lowerer.noLowering(
            `new net.Socket with the '${name}' option`,
            p,
            "this surface models allowHalfOpen and signal; fd, readable and writable need the socket's stream-side plumbing",
          );
        }
      }
      options = lowerDynObjectLiteral(lowerer, node);
    } else {
      const o = lowerer.lowerExpr(node);
      options =
        o.type.kind === "dyn"
          ? o
          : canConvertToDyn(
                o.type,
                (id) => lowerer.shapes.get(id),
                (id) => lowerer.unions.get(id),
              )
            ? { kind: "dynFrom", value: o, type: DYN, loc }
            : lowerer.noLowering(
                `new net.Socket with a '${lowerer.fmt(o.type)}' options value`,
                node,
                HINT,
              );
    }
  }
  const fence = ladderFenceExpr(lowerer, "new net.Socket options", expr, HINT);
  return {
    kind: "libCall",
    fn: "net.socketNew",
    args: [options, fence, boolLit(hasSignal, loc)],
    type: NETSOCKET_T,
    loc,
  };
}

export function lowerTlsSocketNew(lowerer: Lowerer, expr: ts.NewExpression): IrExpr | null {
  const callee = expr.expression;
  const isTlsSocket =
    (ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "TLSSocket" &&
      lowerer.builtinMemberOf(callee)?.module === "tls") ||
    (ts.isIdentifier(callee) &&
      lowerer.builtinImportOf(callee)?.module === "tls" &&
      lowerer.builtinImportOf(callee)?.member === "TLSSocket");
  if (!isTlsSocket) return null;
  const loc = locOf(expr);
  const HINT =
    "the supported forms are new tls.TLSSocket(socket, { isServer: true, cert, key }) and new tls.TLSSocket(socket, { isServer: true, secureContext })";
  const args = expr.arguments?.nodes ?? [];
  if (args.length !== 2 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering(`new tls.TLSSocket with ${args.length} argument(s)`, expr, HINT);
  }
  const socket = lowerer.lowerExpr(args[0]!);
  /* An arbitrary Duplex (a PassThrough, a user Duplex subclass, a socket
   * wrapped as one) takes the linked form: the stream itself is the
   * ciphertext side, so the runtime takes its native pointer. Node needs a
   * writable side, so a Readable-only value stays a refusal. */
  const socketClass =
    socket.type.kind === "object" ? lowerer.classes.get(socket.type.className) : null;
  const duplex = socket.type.kind !== "netSocket" && streamSidesOf(lowerer, socketClass) === "rw";
  if (socket.type.kind !== "netSocket" && !duplex) {
    lowerer.noLowering(
      `new tls.TLSSocket over a '${lowerer.fmt(socket.type)}' value`,
      args[0]!,
      "the wrapped value must be a net.Socket (a server connection or an http CONNECT socket) or a Duplex stream",
    );
  }
  let optsNode: ts.Expression = args[1]!;
  while (ts.isParenthesizedExpression(optsNode)) optsNode = optsNode.expression;
  if (!ts.isObjectLiteralExpression(optsNode)) {
    const o = lowerer.lowerExpr(optsNode);
    const opts: IrExpr =
      o.type.kind === "dyn"
        ? o
        : canConvertToDyn(
              o.type,
              (id) => lowerer.shapes.get(id),
              (id) => lowerer.unions.get(id),
            )
          ? { kind: "dynFrom", value: o, type: DYN, loc }
          : lowerer.noLowering(
              `new tls.TLSSocket with a '${lowerer.fmt(o.type)}' options record`,
              optsNode,
              `${HINT} — a secureContext member lowers in an options object literal`,
            );
    return {
      kind: "libCall",
      fn: duplex ? "tls.wrapSocketDuplex" : "tls.wrapSocket",
      args: [socket, opts],
      type: NETSOCKET_T,
      loc,
    };
  }
  const props = optsNode.properties.nodes;
  const nameOf = (p: ts.ObjectLiteralElementLike): string | null =>
    (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
    (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
      ? p.name.text
      : null;
  const isServer = props.find((p) => nameOf(p) === "isServer");
  if (
    isServer === undefined ||
    (ts.isPropertyAssignment(isServer) && isServer.initializer.kind === ts.SyntaxKind.FalseKeyword)
  ) {
    lowerer.noLowering(
      "new tls.TLSSocket in client mode",
      optsNode,
      "Node starts no handshake for a client-mode TLSSocket — pass isServer: true for the server side; tls.connect makes client sockets",
    );
  }
  const ctxIndex = props.findIndex((p) => nameOf(p) === "secureContext");
  const ctxProp = ctxIndex < 0 ? null : props[ctxIndex]!;
  const ctxNode =
    ctxProp === null
      ? null
      : ts.isShorthandPropertyAssignment(ctxProp)
        ? ctxProp.name
        : (ctxProp as ts.PropertyAssignment).initializer;
  const ctxFlags = ctxNode === null ? 0 : lowerer.typeOf(ctxNode).flags;
  if (ctxNode === null || (ctxFlags & ~(ts.TypeFlags.Undefined | ts.TypeFlags.Null)) === 0) {
    const opts = lowerDynObjectLiteral(lowerer, optsNode);
    return {
      kind: "libCall",
      fn: duplex ? "tls.wrapSocketDuplex" : "tls.wrapSocket",
      args: [socket, opts],
      type: NETSOCKET_T,
      loc,
    };
  }
  for (const p of props.slice(ctxIndex + 1)) {
    const pure =
      ts.isShorthandPropertyAssignment(p) ||
      (ts.isPropertyAssignment(p) && sideEffectFreeOptionValue(p.initializer));
    if (!pure) {
      lowerer.noLowering(
        "a new tls.TLSSocket options literal with side effects after secureContext",
        p,
        "secureContext is read after the other members — move it to the end of the object",
      );
    }
  }
  let ctx: IrExpr | null = null;
  const opts = lowerDynObjectLiteral(lowerer, optsNode, (node, value) => {
    if (node !== ctxNode) return lowerer.coerceToExpected(value, DYN);
    if (value.type.kind !== "secureCtx") {
      lowerer.noLowering(
        `a '${lowerer.fmt(value.type)}' secureContext`,
        node,
        "pass a tls.createSecureContext({ cert, key }) result",
      );
    }
    ctx = value;
    return {
      kind: "dynFrom",
      value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
      type: DYN,
      loc,
    };
  });
  return {
    kind: "libCall",
    fn: duplex ? "tls.wrapSocketDuplexCtx" : "tls.wrapSocketCtx",
    args: [socket, opts, ctx!],
    type: NETSOCKET_T,
    loc,
  };
}

/** Module-function calls on http import bindings: createServer([options][,
 * handler]) and the call-form Server (Node's constructor works without
 * `new` — test/parallel's http.Server(fn) spelling). The handler takes
 * (req, res), (req), or () — runtime adapters bridge each shape.
 * Everything else the module declares fences qualified. */
function lowerHttpModuleCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  bi: { module: string; member: string },
  loc: SrcLoc,
): IrExpr {
  if (bi.member === "validateHeaderName") {
    requireStatementPosition(lowerer, expr, "http.validateHeaderName(...)");
    if (
      expr.arguments.nodes.length < 1 ||
      expr.arguments.nodes.length > 2 ||
      expr.arguments.nodes.some(ts.isSpreadElement)
    ) {
      lowerer.noLowering(
        "http.validateHeaderName arguments",
        expr,
        "pass a header name and an optional label",
      );
    }
    const name = lowerer.lowerExprExpecting(expr.arguments.nodes[0]!, STRING);
    const label =
      expr.arguments.nodes.length === 2
        ? lowerer.lowerExprExpecting(expr.arguments.nodes[1]!, STRING)
        : strLit("Header name", loc);
    return { kind: "libCall", fn: "http.validateHeaderName", args: [name, label], type: VOID, loc };
  }
  if (bi.member === "validateHeaderValue") {
    requireStatementPosition(lowerer, expr, "http.validateHeaderValue(...)");
    if (expr.arguments.nodes.length !== 2 || expr.arguments.nodes.some(ts.isSpreadElement)) {
      lowerer.noLowering(
        "http.validateHeaderValue arguments",
        expr,
        "pass a header name and a value",
      );
    }
    const name = lowerer.lowerExprExpecting(expr.arguments.nodes[0]!, STRING);
    const value = lowerer.lowerExprExpecting(expr.arguments.nodes[1]!, DYN);
    return {
      kind: "libCall",
      fn: "http.validateHeaderValue",
      args: [name, value],
      type: VOID,
      loc,
    };
  }
  if (bi.member === "setGlobalProxyFromEnv") {
    requireStatementPosition(lowerer, expr, "http.setGlobalProxyFromEnv(...)");
    const args = expr.arguments.nodes;
    if (args.length > 1 || args.some((a) => ts.isSpreadElement(a))) {
      lowerer.noLowering(
        "http.setGlobalProxyFromEnv arguments",
        expr,
        "pass at most one proxy-environment object",
      );
    }
    let env: IrExpr = dynUndefinedExpr(loc);
    if (args.length === 1) {
      const value = lowerer.lowerExpr(args[0]!);
      env = value.type.kind === "dyn" ? value : { kind: "dynFrom", value, type: DYN, loc };
    }
    return { kind: "libCall", fn: "http.setGlobalProxyFromEnv", args: [env], type: VOID, loc };
  }
  if (bi.member === "setMaxIdleHTTPParsers") {
    // Node sizes a pool of idle parser objects; the compiled parser is
    // per-connection state, so the call validates its argument like
    // Node's and has nothing else to do.
    requireStatementPosition(lowerer, expr, "http.setMaxIdleHTTPParsers(...)");
    if (expr.arguments.nodes.length !== 1 || expr.arguments.nodes.some(ts.isSpreadElement)) {
      lowerer.noLowering("http.setMaxIdleHTTPParsers arguments", expr, "pass the pool size");
    }
    const max = lowerer.lowerExprExpecting(expr.arguments.nodes[0]!, DYN);
    return { kind: "libCall", fn: "http.setMaxIdleParsers", args: [max], type: VOID, loc };
  }
  if (bi.member === "createServer" || bi.member === "Server") {
    return lowerHttpCreateServerForms(lowerer, expr, `http.${bi.member}`, loc);
  }
  if (bi.member === "request" || bi.member === "get") {
    return lowerHttpClientCall(lowerer, expr, bi.member, loc);
  }
  lowerer.noLowering(
    `http.${bi.member}`,
    expr,
    "createServer, Server, request, get, setMaxIdleHTTPParsers, validateHeaderName, and validateHeaderValue are the lowered http module functions",
    lowerer.resolveValueSymbol(expr.expression as ts.Identifier),
  );
}

/** A cert/key value typed `Uint8Array | undefined` (the Promise.all
 * destructuring shape: the element reads as optional even though the
 * fulfilled tuple always carries a Buffer) as empty material when it is
 * undefined and its bytes otherwise. Node's cert/key options accept
 * undefined (the same as the entry being absent), and the runtime reads an
 * empty value as "no material". Null for every other type. */
function optionalPemBytes(lowerer: Lowerer, value: IrExpr, loc: SrcLoc): IrExpr | null {
  if (value.type.kind !== "union") return null;
  const arms = lowerer.unions.get(value.type.unionId)?.arms;
  if (arms === undefined || arms.length !== 2) return null;
  const bytesTag = arms.findIndex((arm) => arm.kind === "bytes" && arm.elem === "u8");
  const absentTag = arms.findIndex((arm) => arm.kind === "undefinedT" || arm.kind === "nullT");
  if (bytesTag < 0 || absentTag < 0) return null;
  // Node evaluates the option expression ONCE, then tests and uses that
  // value: stage it in a hidden local so a side-effecting expression cannot
  // answer bytes to the tag test and undefined to the narrowing (an
  // uncatchable narrowing trap).
  const held = lowerer.declareHiddenLocal("%pemOptional", value.type);
  const ref = varRef(held.id, held.type, loc);
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: held.id, init: value, loc }],
    result: {
      kind: "ternary",
      cond: {
        kind: "unionIsTag",
        unionId: value.type.unionId,
        tag: absentTag,
        negated: false,
        value: ref,
        type: BOOL,
        loc,
      },
      then: { kind: "bytesNew", source: null, type: BYTES_U8, loc },
      else_: {
        kind: "unionNarrow",
        unionId: value.type.unionId,
        tag: bytesTag,
        value: ref,
        type: arms[bytesTag]!,
        loc,
      },
      type: BYTES_U8,
      loc,
    },
    type: BYTES_U8,
    loc,
  };
}

/** The cert/key PEM option of tls.createServer / https.createServer: an
 * OBJECT LITERAL whose lowered `cert` and `key` entries are strings or
 * Buffers (fs.readFileSync either way — portless reads Buffers) — a
 * runtime-valued (dyn) entry rides the tls.pemDyn extraction, throwing
 * the fence at runtime for non-PEM kinds (the divergence-66 stance).
 * With an SNICallback the default pair may be absent (Node serves each
 * handshake from the answered context), so a missing cert or key lowers
 * to an empty value the runtime reads as "no default material".
 * Every other key fences by name; SNICallback gets the pointed hint. */
function lowerTlsServerOptions(
  lowerer: Lowerer,
  node: ts.Expression,
  what: string,
  allowSni = false,
): { cert: IrExpr; key: IrExpr; sni?: IrExpr } {
  if (!ts.isObjectLiteralExpression(node)) {
    lowerer.noLowering(
      `${what} with a non-literal options argument`,
      node,
      "pass the options as an object literal: { cert, key }",
    );
  }
  const loc = locOf(node);
  let cert: IrExpr | null = null;
  let key: IrExpr | null = null;
  let sni: IrExpr | undefined;
  let pendingSni: IrStmt | null = null;
  for (const prop of node.properties.nodes) {
    let initializer: ts.Expression | null;
    if (
      ts.isPropertyAssignment(prop) &&
      (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
    ) {
      initializer = prop.initializer;
    } else if (ts.isShorthandPropertyAssignment(prop)) {
      initializer = null;
    } else {
      lowerer.noLowering(
        `${what} options with computed keys or spreads`,
        prop,
        "each option must be a plain `name: value` (or shorthand) entry with a literal key",
      );
    }
    const k = (prop.name as ts.Identifier | ts.StringLiteral).text;
    if (k === "SNICallback" && allowSni) {
      const value =
        initializer !== null
          ? lowerer.lowerExpr(initializer)
          : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
      const checked = checkSniCallbackValue(lowerer, value, prop, what);
      if (cert !== null && key !== null) {
        sni = checked;
      } else {
        // The runtime call reads cert and key first. A cert or key entry
        // after the callback can change the binding the callback reads,
        // so the callback is saved ahead of the next of them, in source
        // order.
        const saved = lowerer.declareHiddenLocal("%sniCallback", checked.type);
        pendingSni = { kind: "varDecl", localId: saved.id, init: checked, loc: locOf(prop) };
        sni = varRef(saved.id, checked.type, locOf(prop));
      }
      continue;
    }
    if (k !== "cert" && k !== "key") {
      const init = ts.isPropertyAssignment(prop) ? prop.initializer : null;
      if (k === "rejectUnauthorized" && (init === null || sideEffectFreeOptionValue(init))) {
        // Without requestCert (a literal with requestCert or ca rides the
        // runtime walk) rejectUnauthorized gates nothing — droppable, like
        // the runtime walk's split (effectful values keep the fence).
        continue;
      }
      fenceOrDropOptionKey(
        lowerer,
        prop,
        k,
        what,
        TLS_SERVER_DOCUMENTED_OPTIONS,
        "cert and key (PEM strings or Buffers) are the supported options",
        {
          SNICallback:
            "SNICallback lowers on tls.createServer (with or without a default cert/key pair) and on http2.createSecureServer({ allowHTTP1: true, ... })",
        },
      );
      continue; // an undocumented key, dropped like Node drops it
    }
    let v =
      initializer !== null
        ? lowerer.lowerExpr(initializer)
        : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
    const isArrayOfPem =
      v.type.kind === "array" &&
      (v.type.elem.kind === "string" ||
        (v.type.elem.kind === "bytes" && v.type.elem.elem === "u8"));
    if (v.type.kind === "dyn" || isArrayOfPem) {
      // A runtime PEM value (fixtures.readKey(...) — the suite's shape) or
      // the one-element-array multi-context spelling: the runtime
      // extraction accepts strings/Buffers (and one-element arrays of
      // those) and throws the catchable fence otherwise.
      v = {
        kind: "libCall",
        fn: "tls.pemDyn",
        args: [
          v.type.kind === "dyn" ? v : { kind: "dynFrom", value: v, type: DYN, loc },
          { kind: "strLit", value: `a ${what} '${k}' option`, type: STRING, loc },
        ],
        type: BYTES_U8,
        loc,
      };
    } else if (v.type.kind === "undefinedT" || v.type.kind === "void") {
      // An undefined cert/key (a call typed undefined maps to void here) is
      // Node's absent option: empty material the runtime reads as none. Node
      // still EVALUATES the initializer, so its side effects run and its
      // throw propagates before the context builds; a bare undefined literal
      // has nothing to evaluate.
      const empty: IrExpr = { kind: "bytesNew", source: null, type: BYTES_U8, loc };
      // The initializer may be a sequence whose result is the bare undefined
      // literal (a comma expression): evaluate its statements and drop the
      // unit result, which has no standalone IR value.
      const effects: IrStmt[] = [];
      if (v.kind === "seqExpr") {
        effects.push(...v.stmts);
        if (v.result.kind !== "unitLit")
          effects.push({ kind: "exprStmt", expr: v.result, loc: v.result.loc });
      } else if (v.kind !== "unitLit") {
        effects.push({ kind: "exprStmt", expr: v, loc: v.loc });
      }
      v =
        effects.length === 0
          ? empty
          : { kind: "seqExpr", stmts: effects, result: empty, type: BYTES_U8, loc };
    } else if (v.type.kind !== "string" && !(v.type.kind === "bytes" && v.type.elem === "u8")) {
      const optional = optionalPemBytes(lowerer, v, loc);
      if (optional === null) {
        lowerer.noLowering(
          `a ${what} '${k}' option of '${lowerer.fmt(v.type)}' values`,
          prop,
          "cert/key are PEM strings or Buffers here",
        );
      }
      v = optional;
    }
    if (pendingSni !== null) {
      v = { kind: "seqExpr", stmts: [pendingSni], result: v, type: v.type, loc };
      pendingSni = null;
    }
    if (k === "cert") cert = v;
    else key = v;
  }
  if (cert === null || key === null) {
    if (sni === undefined) {
      lowerer.noLowering(
        `${what} without both cert and key`,
        node,
        "the supported options object is { cert, key } (PEM strings or Buffers), or { SNICallback } to serve every handshake from the callback's context",
      );
    }
    // Node accepts SNICallback without a default pair: the default context
    // then serves no certificate and the answered context supplies the
    // handshake's. An empty value carries "absent" to the runtime.
    const absent = (): IrExpr => ({ kind: "strLit", value: "", type: STRING, loc });
    if (cert === null) cert = absent();
    if (key === null) key = absent();
    // No cert/key entry followed the callback, so the saved read is
    // attached to the callback argument: it then runs after the entries
    // that did precede it, as the literal evaluated them.
    if (pendingSni !== null) {
      sni = { kind: "seqExpr", stmts: [pendingSni], result: sni, type: sni.type, loc };
      pendingSni = null;
    }
  }
  return sni === undefined ? { cert, key } : { cert, key, sni };
}

/** The options argument of tls/https createServer, split three ways: an
 * object literal takes the static walk above; a RUNTIME (dyn) value — the
 * checked-dynamic JS lane's record — passes whole to the runtime walk
 * (scr_tls_srv_opts_walk: same member split, fences thrown at runtime,
 * the divergence-66 stance); anything else keeps the compile fence. */
/** The option keys whose Node argument contracts the runtime walker
 * validates (scr_tls_opts_validate) — a literal carrying any of them
 * rides WHOLE to the walker so the typed ladders run in Node's order
 * (the static walk would fence them before validating). */
const TLS_VALIDATED_OPTIONS: ReadonlySet<string> = new Set([
  "ciphers",
  "passphrase",
  "ecdhCurve",
  "sessionIdContext",
  "clientCertEngine",
  "privateKeyEngine",
  "privateKeyIdentifier",
  "minVersion",
  "maxVersion",
  "handshakeTimeout",
  "keepAliveInitialDelay",
  "sessionTimeout",
  "ticketKeys",
  "secureProtocol",
]);

/** The http.Server options https.createServer also reads (Node's
 * https.createServer options are http.createServer's plus the TLS ones). */
const HTTPS_HTTP_OPTION_KEYS: ReadonlySet<string> = new Set([
  "requireHostHeader",
  "joinDuplicateHeaders",
  "requestTimeout",
  "headersTimeout",
  "keepAliveTimeout",
  "keepAliveTimeoutBuffer",
  "connectionsCheckingInterval",
  "maxHeaderSize",
  "rejectNonStandardBodyWrites",
]);

/** The HTTP option keys of an https.createServer options literal. */
function httpsHttpOptionProps(
  node: ts.ObjectLiteralExpression,
): { key: string; prop: ts.ObjectLiteralElementLike }[] {
  const found: { key: string; prop: ts.ObjectLiteralElementLike }[] = [];
  for (const prop of node.properties.nodes) {
    if (
      (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
      (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) &&
      HTTPS_HTTP_OPTION_KEYS.has(prop.name.text)
    ) {
      found.push({ key: prop.name.text, prop });
    }
  }
  return found;
}

/** The static https lowering reads the HTTP option values as the option
 * helper's arguments, ahead of the TLS fields inside the constructed
 * server, so those reads leave literal position. Side-effect-free fields
 * make the order unobservable; when a modeled HTTP option does work, or a
 * TLS field does work while a modeled HTTP option is present (it could
 * move a binding the option reads), the literal rides the runtime walk
 * instead, which evaluates it once in source order. */
function httpsLiteralOptionsNeedWalk(node: ts.ObjectLiteralExpression): boolean {
  const httpProps = httpsHttpOptionProps(node);
  if (httpProps.length === 0) return false;
  const hasEffects = (prop: ts.ObjectLiteralElementLike): boolean =>
    ts.isPropertyAssignment(prop) && !sideEffectFreeOptionValue(prop.initializer);
  return httpProps.some(({ prop }) => hasEffects(prop)) || node.properties.nodes.some(hasEffects);
}

/** True when a literal options bag must ride the runtime walker: JS uses
 * it for the typed TLS validation ladders, tls.createServer uses it for
 * keepAliveTimeoutBuffer so the HTTP option is consumed without losing the
 * literal's evaluation order, and `runtimeKeys` names options only the
 * runtime walk implements (tls.createServer's ALPNProtocols). */
function tlsLiteralNeedsRuntimeWalk(
  node: ts.ObjectLiteralExpression,
  includeHttpTimeoutOptions = false,
  runtimeKeys: ReadonlySet<string> = new Set(),
): boolean {
  const jsSource = isJsSourceFile(ts.getSourceFileOfNode(node));
  return node.properties.nodes.some(
    (p) =>
      (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
      (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
      ((includeHttpTimeoutOptions && p.name.text === "keepAliveTimeoutBuffer") ||
        runtimeKeys.has(p.name.text) ||
        (jsSource && TLS_VALIDATED_OPTIONS.has(p.name.text))),
  );
}

/** The client-certificate options (requestCert, and ca, which also
 * completes the server's own chain): the runtime walk implements them for
 * tls.createServer and https.createServer, and the literal cert/key
 * lowering does not. */
const TLS_CLIENT_AUTH_OPTIONS: ReadonlySet<string> = new Set(["requestCert", "ca"]);
/** secureProtocol is validated and applied by the runtime version ladder. */
const TLS_SECURE_PROTOCOL_OPTIONS: ReadonlySet<string> = new Set(["secureProtocol"]);

/** tls.createServer options the runtime walk implements and the literal
 * cert/key lowering does not. */
const TLS_SERVER_RUNTIME_OPTIONS: ReadonlySet<string> = new Set([
  "ALPNCallback",
  "ALPNProtocols",
  "minVersion",
  "maxVersion",
  ...TLS_CLIENT_AUTH_OPTIONS,
  ...TLS_SECURE_PROTOCOL_OPTIONS,
]);

/** https.createServer literals the runtime walk implements: the client-auth
 * members plus secureProtocol, whose validation and bounds the https
 * runtime server now applies. minVersion/maxVersion keep their static
 * lowering there. */
const TLS_HTTPS_SERVER_RUNTIME_OPTIONS: ReadonlySet<string> = new Set([
  ...TLS_CLIENT_AUTH_OPTIONS,
  ...TLS_SECURE_PROTOCOL_OPTIONS,
]);

function lowerTlsServerOptionsOrDyn(
  lowerer: Lowerer,
  node: ts.Expression,
  what: string,
  includeHttpTimeoutOptions = false,
  runtimeKeys: ReadonlySet<string> = new Set(),
  allowSni = false,
  forceWalk = false,
): { cert: IrExpr; key: IrExpr; sni?: IrExpr; dyn?: undefined } | { dyn: IrExpr } {
  if (ts.isObjectLiteralExpression(node)) {
    if (!forceWalk && !tlsLiteralNeedsRuntimeWalk(node, includeHttpTimeoutOptions, runtimeKeys))
      return lowerTlsServerOptions(lowerer, node, what, allowSni);
    const sniOption = node.properties.nodes.find(
      (p) =>
        (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
        (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
        p.name.text === "SNICallback",
    );
    if (allowSni && sniOption !== undefined) {
      lowerer.noLowering(
        `${what} with SNICallback and options the runtime walk reads`,
        sniOption,
        "SNICallback lowers with cert and key; ALPNProtocols, minVersion, maxVersion, requestCert, ca and the validated options are not combined with it yet",
      );
    }
  }
  const v = lowerer.lowerExpr(node);
  if (v.type.kind === "dyn") return { dyn: v };
  // A typed options RECORD binding (`const options = { key, cert, ... };
  // createServer(options)` — the Node-suite spelling): box it into the
  // dyn and hand the whole record to the runtime walk (the divergence-66
  // stance — members read at runtime, out-of-bounds ones throw the
  // catchable fence, undefined/undocumented ones drop). canConvertToDyn
  // now folds in the bytes-bearing option records the walker can box.
  if (
    canConvertToDyn(
      v.type,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  ) {
    return { dyn: { kind: "dynFrom", value: v, type: DYN, loc: locOf(node) } };
  }
  lowerer.noLowering(
    `${what} with a non-literal options argument`,
    node,
    "pass the options as an object literal: { cert, key }",
  );
}

/** Whether a spread of the options literal could carry a secureContext member at run time. */
function tlsSpreadMayHoldSecureContext(lowerer: Lowerer, source: ts.Expression): boolean {
  const visit = (t: ts.Type): boolean => {
    if ((t.flags & ts.TypeFlags.AnyOrUnknown) !== 0) return true;
    if ((t.flags & ts.TypeFlags.Union) !== 0) return ts.constituentTypes(t).some(visit);
    if (lowerer.checker.getPropertyOfType(t, "secureContext") !== undefined) return true;
    return lowerer.checker
      .getIndexInfosOfType(t)
      .some((info) => (info.keyType.flags & ts.TypeFlags.StringLike) !== 0);
  };
  return visit(lowerer.typeOf(source));
}

/** tls.connect — the TLS client socket. The lowered forms are
 * connect(options[, cb]) and connect(port[, host][, options][, cb]) with
 * a RUNTIME options record (the checked-dynamic JS lane's shape — a dyn
 * value, or a record that converts): the runtime walk implements
 * port/host/socket/rejectUnauthorized/ca/cert/key/servername/ALPNProtocols/minVersion/maxVersion/timeout and throws the catchable
 * fence for other documented members (the divergence-66 stance). The
 * callback (and 'secureConnect'/'connect' listeners) fires
 * post-handshake — Node's secureConnect timing. */
function lowerTlsConnectCall(lowerer: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
  const args = expr.arguments.nodes;
  const FORMS_HINT =
    "the supported forms are connect(options[, cb]) and connect(port[, host][, options][, cb]) — options implement port/host/socket/rejectUnauthorized/ca/cert/key/servername/ALPNProtocols/minVersion/maxVersion/timeout";
  if (args.length < 1 || args.length > 4 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering(`tls.connect with ${args.length} arguments`, expr, FORMS_HINT);
  }
  const isFuncish = (a: ts.Expression): boolean =>
    ts.isFunctionExpression(a) ||
    ts.isArrowFunction(a) ||
    lowerer.checker.getCallSignatures(lowerer.typeOf(a)).length > 0;
  const isObjectish = (a: ts.Expression): boolean => {
    if (ts.isObjectLiteralExpression(a)) return true;
    if (isFuncish(a) || ts.isStringLiteralLike(a) || ts.isNumericLiteral(a)) return false;
    const t = lowerer.typeOf(a);
    return (t.flags & ts.TypeFlags.Object) !== 0 || (t.flags & ts.TypeFlags.Any) !== 0;
  };
  if ((lowerer.typeOf(args[0]!).flags & ts.TypeFlags.Any) !== 0) {
    let positional = args;
    let cb: IrExpr | null = null;
    if (args.length > 1 && isFuncish(args[args.length - 1]!)) {
      const r = lowerCallbackArg(
        lowerer,
        args[args.length - 1]!,
        "secureConnect listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      cb = r.cb;
      positional = args.slice(0, -1);
    }
    if (positional.length > 3) {
      lowerer.noLowering(`tls.connect with ${args.length} arguments`, expr, FORMS_HINT);
    }
    const ladder = positional.map((a) => lowerer.lowerExprExpecting(a, DYN));
    while (ladder.length < 3) ladder.push(dynUndefinedExpr(loc));
    return {
      kind: "libCall",
      fn: "tls.connectArgs",
      args: [...ladder, cb ?? dynUndefinedExpr(loc)],
      type: NETSOCKET_T,
      loc,
    };
  }

  let port: IrExpr = numLit(Number.NaN, loc);
  let host: IrExpr = { kind: "strLit", value: "", type: STRING, loc }; // "": options.host / localhost
  let path: IrExpr | null = null; // connect(path[, options][, callback])
  let optsNode: ts.Expression | null = null;
  let i = 0;
  if (isObjectish(args[0]!)) {
    optsNode = args[0]!;
    i = 1;
  } else if (isFuncish(args[0]!)) {
    lowerer.noLowering("tls.connect with a callback-first argument shape", expr, FORMS_HINT);
  } else {
    const p = lowerer.lowerExpr(args[0]!);
    if (p.type.kind === "f64") port = p;
    else if (p.type.kind === "string") path = p;
    else if (p.type.kind === "dyn") port = { kind: "dynCheck", value: p, type: F64, loc };
    else
      lowerer.noLowering(`tls.connect with a '${lowerer.fmt(p.type)}' port`, args[0]!, FORMS_HINT);
    i = 1;
    if (i < args.length && !isFuncish(args[i]!) && !isObjectish(args[i]!)) {
      const h = lowerer.lowerExpr(args[i]!);
      if (h.type.kind === "string") host = h;
      else if (h.type.kind === "dyn") host = { kind: "dynCheck", value: h, type: STRING, loc };
      else
        lowerer.noLowering(
          `tls.connect with a '${lowerer.fmt(h.type)}' host`,
          args[i]!,
          FORMS_HINT,
        );
      i++;
    }
    if (i < args.length && isObjectish(args[i]!)) {
      optsNode = args[i]!;
      i++;
    }
  }
  // The options value rides whole to the runtime walk: dyn passes
  // directly; a typed record that converts boxes into the checked-dynamic tree.
  let opts: IrExpr;
  let ctx: IrExpr | null = null;
  let literal: ts.Expression | null = optsNode;
  while (literal !== null && ts.isParenthesizedExpression(literal)) literal = literal.expression;
  const literalObject = literal !== null && ts.isObjectLiteralExpression(literal) ? literal : null;
  const literalHasSocket =
    literalObject !== null &&
    literalObject.properties.nodes.some(
      (p) =>
        (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
        ts.isIdentifier(p.name) &&
        p.name.text === "socket",
    );
  // A literal that spreads a UNION-typed source (`{ port, ...options }`
  // with options of an arm-union type) has one field set per combination
  // of source arms, which no single arm of the options union holds. Node
  // still builds the plain object and validates its members (an invalid
  // minVersion throws ERR_TLS_INVALID_PROTOCOL_VERSION), and the runtime
  // walk is the validator here, so build the checked-dynamic literal and
  // let it read the members.
  const literalSpreadsUnion =
    literalObject !== null &&
    literalObject.properties.nodes.some((p) => {
      if (!ts.isSpreadAssignment(p)) return false;
      let source: ts.Expression = p.expression;
      while (ts.isParenthesizedExpression(source)) source = source.expression;
      return lowerer.mapTypeOf(lowerer.typeOf(source))?.kind === "union";
    });
  const ctxValueNodes = new Set<ts.Node>();
  let ctxStanding: "context" | "record" = "record";
  let ctxMember = false;
  let runtimeKey = false;
  /* A literal's socket member that is a Duplex stream: a stream value
   * cannot ride the checked-dynamic record the walk reads, so the lowering
   * passes it as its own argument (tls.connect({ socket: duplex })). */
  let socketDuplexNode: ts.Expression | null = null;
  for (const p of literalObject?.properties.nodes ?? []) {
    if (!(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p))) continue;
    if (!ts.isIdentifier(p.name) || p.name.text !== "socket") continue;
    const valueNode = ts.isShorthandPropertyAssignment(p) ? p.name : p.initializer;
    const valueType = lowerer.mapTypeOf(lowerer.typeOf(valueNode));
    const valueClass =
      valueType !== null && valueType.kind === "object"
        ? lowerer.classes.get(valueType.className)
        : null;
    if (
      valueType !== null &&
      valueType.kind !== "netSocket" &&
      streamSidesOf(lowerer, valueClass) === "rw"
    )
      socketDuplexNode = valueNode;
  }
  for (const p of literalObject?.properties.nodes ?? []) {
    if (ts.isSpreadAssignment(p)) {
      if (ctxStanding === "context" && tlsSpreadMayHoldSecureContext(lowerer, p.expression)) {
        lowerer.noLowering(
          "a tls.connect options literal whose later spread may carry a secureContext",
          p,
          "the context a spread copies cannot ride the record — name it as the literal's own secureContext member",
        );
      }
      continue;
    }
    if (
      ts.isPropertyAssignment(p) &&
      ts.isComputedPropertyName(p.name) &&
      foldedStringKeyOf(lowerer, p.name.expression) === null
    )
      runtimeKey = true;
    if (
      !(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) ||
      !ts.isIdentifier(p.name) ||
      p.name.text !== "secureContext"
    ) {
      continue;
    }
    ctxMember = true;
    const valueNode = ts.isShorthandPropertyAssignment(p) ? p.name : p.initializer;
    const valueType = lowerer.mapTypeOf(lowerer.typeOf(valueNode));
    if (valueType !== null && valueType.kind === "secureCtx") {
      ctxStanding = "context";
      ctxValueNodes.add(valueNode);
    } else {
      ctxStanding = "record";
    }
  }
  const duplexSlots: IrLocal[] = [];
  if ((ctxMember || socketDuplexNode !== null) && !runtimeKey) {
    const slots: IrLocal[] = [];
    opts = lowerDynObjectLiteral(lowerer, literalObject!, (node, value) => {
      if (socketDuplexNode !== null && node === socketDuplexNode) {
        const slot = lowerer.declareHiddenLocal("%tlsDuplex", value.type);
        duplexSlots.push(slot);
        return {
          kind: "seqExpr",
          stmts: [{ kind: "varDecl", localId: slot.id, init: value, loc }],
          result: {
            kind: "dynFrom",
            value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
            type: DYN,
            loc,
          },
          type: DYN,
          loc,
        };
      }
      if (!ctxValueNodes.has(node)) return lowerer.coerceToExpected(value, DYN);
      const first = slots.length === 0;
      const slot = first ? lowerer.declareHiddenLocal("%tlsCtx", SECURECTX_T) : slots[0]!;
      if (first) slots.push(slot);
      const stmt: IrStmt = first
        ? { kind: "varDecl", localId: slot.id, init: value, loc }
        : {
            kind: "exprStmt",
            expr: { kind: "assignExpr", localId: slot.id, value, type: SECURECTX_T, loc },
            loc,
          };
      return {
        kind: "seqExpr",
        stmts: [stmt],
        result: {
          kind: "dynFrom",
          value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
          type: DYN,
          loc,
        },
        type: DYN,
        loc,
      };
    });
    if (ctxStanding === "context" && slots.length > 0) ctx = varRef(slots[0]!.id, SECURECTX_T, loc);
  } else if (literalObject !== null && (literalHasSocket || literalSpreadsUnion)) {
    // A socket member is a handle the record form cannot box, and a union
    // spread builds a field set the record form cannot choose an arm for:
    // the literal builds the checked-dynamic object member by member.
    opts = lowerDynObjectLiteral(lowerer, literalObject);
  } else if (optsNode !== null) {
    const o = lowerer.lowerExpr(optsNode);
    if (o.type.kind === "dyn") {
      opts = o;
    } else if (
      canConvertToDyn(
        o.type,
        (id) => lowerer.shapes.get(id),
        (id) => lowerer.unions.get(id),
      )
    ) {
      opts = { kind: "dynFrom", value: o, type: DYN, loc };
    } else {
      lowerer.noLowering(
        `tls.connect with a '${lowerer.fmt(o.type)}' options record`,
        optsNode,
        FORMS_HINT,
      );
    }
  } else {
    if (port.kind === "numLit" && port.value === -1 && path === null) {
      lowerer.noLowering("tls.connect without a port or options", expr, FORMS_HINT);
    }
    // No options: Node's defaults (rejectUnauthorized: true) — the
    // runtime walk reads an absent record (the dyn undefined).
    opts = dynUndefinedExpr(loc);
  }
  let cb: IrExpr | null = null;
  if (i < args.length) {
    if (i !== args.length - 1 || !isFuncish(args[i]!)) {
      lowerer.noLowering("tls.connect with this argument shape", expr, FORMS_HINT);
    }
    const r = lowerCallbackArg(
      lowerer,
      args[i]!,
      "secureConnect listeners",
      0,
      () => false,
      "use ()",
      [],
    );
    cb = r.cb;
  }
  if (socketDuplexNode !== null && duplexSlots.length > 0) {
    // tls.connect({ socket: duplex }): the stream rides its own argument,
    // the record carries the rest (and the context, when the literal had
    // one, rides the Ctx forms as everywhere else).
    const duplex = varRef(duplexSlots[0]!.id, duplexSlots[0]!.type, loc);
    const fn =
      ctx !== null
        ? cb !== null
          ? "tls.connectSocketDuplexCtxCb"
          : "tls.connectSocketDuplexCtx"
        : cb !== null
          ? "tls.connectSocketDuplexCb"
          : "tls.connectSocketDuplex";
    // The record evaluates first (it initializes the stream's hidden
    // local); the call then reads both from their locals, so argument
    // order never reads the stream before the record built it.
    const optsSlot = lowerer.declareHiddenLocal("%tlsOpts", DYN);
    const args: IrExpr[] = [duplex, varRef(optsSlot.id, DYN, loc)];
    if (ctx !== null) args.push(ctx);
    if (cb === null)
      return {
        kind: "seqExpr",
        stmts: [{ kind: "varDecl", localId: optsSlot.id, init: opts, loc }],
        result: { kind: "libCall", fn, args, type: NETSOCKET_T, loc },
        type: NETSOCKET_T,
        loc,
      };
    // The callback rides the socket's own 'secureConnect' registration, the
    // same list the program's own listeners use: Node registers the callback
    // the call was given as the first of those listeners, and it has to fire
    // there rather than on the transport's connect list.
    const sockSlot = lowerer.declareHiddenLocal("%tlsSock", NETSOCKET_T);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: optsSlot.id, init: opts, loc },
        {
          kind: "varDecl",
          localId: sockSlot.id,
          init: { kind: "libCall", fn: fn.replace(/Cb$/, ""), args, type: NETSOCKET_T, loc },
          loc,
        },
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "tls.sockOnSecureConnect",
            args: [varRef(sockSlot.id, NETSOCKET_T, loc), cb, boolLit(false, loc)],
            type: VOID,
            loc,
          },
          loc,
        },
      ],
      result: varRef(sockSlot.id, NETSOCKET_T, loc),
      type: NETSOCKET_T,
      loc,
    };
  }
  if (path !== null) {
    return {
      kind: "libCall",
      fn: ctx !== null ? "tls.connectPathCtx" : "tls.connectPath",
      args:
        ctx !== null
          ? [path, opts, ctx, cb ?? dynUndefinedExpr(loc)]
          : [path, opts, cb ?? dynUndefinedExpr(loc)],
      type: NETSOCKET_T,
      loc,
    };
  }
  if (ctx !== null) {
    return cb !== null
      ? {
          kind: "libCall",
          fn: "tls.connectCtxCb",
          args: [port, host, opts, ctx, cb],
          type: NETSOCKET_T,
          loc,
        }
      : {
          kind: "libCall",
          fn: "tls.connectCtx",
          args: [port, host, opts, ctx],
          type: NETSOCKET_T,
          loc,
        };
  }
  return cb !== null
    ? { kind: "libCall", fn: "tls.connectCb", args: [port, host, opts, cb], type: NETSOCKET_T, loc }
    : { kind: "libCall", fn: "tls.connect", args: [port, host, opts], type: NETSOCKET_T, loc };
}

/** `new tls.Server(options[, secureConnectionListener])`: Node's Server
 * constructor, the same lowering tls.createServer takes. */
export function lowerTlsServerNew(lowerer: Lowerer, expr: ts.NewExpression): IrExpr | null {
  const callee = expr.expression;
  const isTlsServer =
    (ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "Server" &&
      lowerer.builtinMemberOf(callee)?.module === "tls") ||
    (ts.isIdentifier(callee) &&
      lowerer.builtinImportOf(callee)?.module === "tls" &&
      lowerer.builtinImportOf(callee)?.member === "Server");
  if (!isTlsServer) return null;
  const loc = locOf(expr);
  const args = expr.arguments?.nodes ?? [];
  if (args.some(ts.isSpreadElement)) {
    lowerer.noLowering(
      "new tls.Server with a spread argument",
      expr,
      "the supported form is new tls.Server({ cert, key }, socket => ...)",
    );
  }
  return lowerTlsCreateServer(lowerer, expr, args, loc);
}

/** `x instanceof tls.Server`: the server handle's TLS marker. Null when
 * the right side is not tls.Server. */
export function lowerTlsServerInstanceOf(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  loc: SrcLoc,
): IrExpr | null {
  const callee = expr.right;
  const isTlsServer =
    (ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "Server" &&
      lowerer.builtinMemberOf(callee)?.module === "tls") ||
    (ts.isIdentifier(callee) &&
      lowerer.builtinImportOf(callee)?.module === "tls" &&
      lowerer.builtinImportOf(callee)?.member === "Server");
  if (!isTlsServer) return null;
  const value = lowerer.lowerExpr(expr.left);
  if (value.type.kind === "netServer") {
    return { kind: "libCall", fn: "tls.serverIs", args: [value], type: BOOL, loc };
  }
  // A union (a server or null) and an untyped value answer through the
  // handle tag at run time.
  if (value.type.kind === "dyn" || value.type.kind === "union") {
    return {
      kind: "libCall",
      fn: "tls.serverIsDyn",
      args: [lowerer.coerceToExpected(value, DYN)],
      type: BOOL,
      loc,
    };
  }
  // Every other value is no tls.Server; the operand still runs. A bare
  // null/undefined literal is a pure no-op with no IR value of its own, so it
  // drops instead of tripping the validator's bare-unitLit rule.
  if (value.kind === "unitLit") return { kind: "boolLit", value: false, type: BOOL, loc };
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: value, loc }],
    result: { kind: "boolLit", value: false, type: BOOL, loc },
    type: BOOL,
    loc,
  };
}

/** tls.createServer(options[, secureConnectionListener]) and
 * `new tls.Server(...)`: the same constructor either way. */
function lowerTlsCreateServer(
  lowerer: Lowerer,
  expr: ts.Expression,
  args: readonly ts.Expression[],
  loc: SrcLoc,
): IrExpr {
  if (args.length < 1 || args.length > 2) {
    lowerer.noLowering(
      `createServer with ${args.length} arguments`,
      expr,
      "the supported form is createServer({ cert, key }, socket => ...)",
    );
  }
  const opts = lowerTlsServerOptionsOrDyn(
    lowerer,
    args[0]!,
    "tls.createServer",
    false,
    TLS_SERVER_RUNTIME_OPTIONS,
    true,
  );
  if (args.length === 1) {
    if (opts.dyn !== undefined)
      return {
        kind: "libCall",
        fn: "tls.createServerDyn",
        args: [opts.dyn],
        type: NETSERVER_T,
        loc,
      };
    return opts.sni !== undefined
      ? {
          kind: "libCall",
          fn: "tls.createServerSni",
          args: [opts.cert, opts.key, opts.sni],
          type: NETSERVER_T,
          loc,
        }
      : {
          kind: "libCall",
          fn: "tls.createServer",
          args: [opts.cert, opts.key],
          type: NETSERVER_T,
          loc,
        };
  }
  const { cb } = lowerCallbackArg(
    lowerer,
    args[1]!,
    "secureConnection listeners",
    1,
    (p) => p.kind === "netSocket",
    "use (socket) or ()",
    [NETSOCKET_T],
  );
  if (opts.dyn !== undefined)
    return {
      kind: "libCall",
      fn: "tls.createServerDynCb",
      args: [opts.dyn, cb],
      type: NETSERVER_T,
      loc,
    };
  return opts.sni !== undefined
    ? {
        kind: "libCall",
        fn: "tls.createServerSniCb",
        args: [opts.cert, opts.key, opts.sni, cb],
        type: NETSERVER_T,
        loc,
      }
    : {
        kind: "libCall",
        fn: "tls.createServerCb",
        args: [opts.cert, opts.key, cb],
        type: NETSERVER_T,
        loc,
      };
}

/** Module-function calls on tls import bindings: createServer(options[,
 * secureConnectionListener]) — the listener fires post-handshake with a
 * socket that behaves exactly like a net socket. Everything else the
 * module declares fences qualified (createSecureContext and connect
 * carry pointed hints from the fence-hint table). */
function lowerTlsModuleCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  bi: { module: string; member: string },
  loc: SrcLoc,
): IrExpr {
  const args = expr.arguments.nodes;
  if (bi.member === "createServer") {
    return lowerTlsCreateServer(lowerer, expr, args, loc);
  }
  if (bi.member === "connect") {
    return lowerTlsConnectCall(lowerer, expr, loc);
  }
  if (
    bi.member === "getCACertificates" &&
    args.length === 1 &&
    !args.some(ts.isSpreadElement) &&
    isJsSourceFile(ts.getSourceFileOfNode(expr))
  ) {
    // The type-argument ladder (validateString + the documented name
    // set); the real CA list has no lowering, so a valid name meets the
    // compiler-rendered fence after the validation.
    const raw = lowerer.lowerExpr(args[0]!);
    if (raw.type.kind === "dyn" || raw.kind === "unitLit" || lowerer.dynConvertible(raw.type)) {
      const t: IrExpr =
        raw.type.kind === "dyn" ? raw : { kind: "dynFrom", value: raw, type: DYN, loc };
      return {
        kind: "libCall",
        fn: "tls.caCertsChk",
        args: [t, ladderFenceExpr(lowerer, "tls.getCACertificates", expr)],
        type: lowerer.mapTypeOf(lowerer.typeOf(expr)) ?? DYN,
        loc,
      };
    }
  }
  if (bi.member === "checkServerIdentity") {
    // tls.checkServerIdentity(hostname, cert): Node's standalone hostname
    // verification over a legacy certificate object — undefined on a
    // match, the ERR_TLS_CERT_ALTNAME_INVALID error otherwise.
    if (args.length !== 2) {
      lowerer.noLowering(
        `checkServerIdentity with ${args.length} arguments`,
        expr,
        "the form is checkServerIdentity(hostname, cert)",
      );
    }
    const hostname = lowerer.lowerExprExpecting(args[0]!, STRING);
    const cert = lowerer.lowerExprExpecting(args[1]!, DYN);
    const value: IrExpr = {
      kind: "libCall",
      fn: "tls.checkServerIdentity",
      args: [hostname, cert],
      type: DYN,
      loc,
    };
    const declared = lowerer.mapTypeOf(lowerer.typeOf(expr));
    return declared === null || declared.kind === "dyn"
      ? value
      : lowerer.coerceInto(expr, value, declared);
  }
  if (bi.member === "createSecureContext") {
    // createSecureContext({ cert, key }) → the opaque SecureContext handle
    // an SNI callback answers with. The minimal honest form: exactly the
    // cert/key pair (PEM strings or Buffers — the createServer options
    // walk, reused); ca/ciphers/etc. fence by name there.
    if (args.length > 1) {
      lowerer.noLowering(
        `createSecureContext with ${args.length} arguments`,
        expr,
        "the supported forms are createSecureContext() and createSecureContext({ cert, key })",
      );
    }
    if (args.length === 0) {
      // Node's default: a context with no certificate of its own.
      return {
        kind: "libCall",
        fn: "tls.createSecureContext",
        args: [strLit("", loc), strLit("", loc)],
        type: SECURECTX_T,
        loc,
      };
    }
    const opts = lowerTlsServerOptionsOrDyn(
      lowerer,
      args[0]!,
      "tls.createSecureContext",
      false,
      new Set([...TLS_CLIENT_AUTH_OPTIONS, ...TLS_SECURE_PROTOCOL_OPTIONS]),
    );
    if (opts.dyn !== undefined) {
      return {
        kind: "libCall",
        fn: "tls.createSecureContextDyn",
        args: [opts.dyn],
        type: SECURECTX_T,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "tls.createSecureContext",
      args: [opts.cert, opts.key],
      type: SECURECTX_T,
      loc,
    };
  }
  // The CA-store introspection pair (scr_tls_ca.c — its own link gate, no
  // mbedTLS): getCACertificates(type?) answers the per-type cached PEM
  // string array (an omitted type completes to "default", Node's own
  // default; unknown strings throw Node's ERR_INVALID_ARG_VALUE at
  // runtime), and setDefaultCACertificates(certs) replaces the default
  // set and the client trust anchors. rootCertificates is a VALUE read —
  // lowerTlsRootCertificates below.
  if (bi.member === "getCACertificates") {
    if (args.length > 1) {
      lowerer.noLowering(`getCACertificates with ${args.length} arguments`, expr);
    }
    const typeArg: IrExpr =
      args.length === 1
        ? lowerer.lowerExprExpecting(args[0]!, STRING)
        : { kind: "strLit", value: "default", type: STRING, loc };
    return { kind: "libCall", fn: "tlsca.get", args: [typeArg], type: arrayOf(STRING), loc };
  }
  if (bi.member === "setDefaultCACertificates") {
    if (args.length !== 1) {
      lowerer.noLowering(`setDefaultCACertificates with ${args.length} arguments`, expr);
    }
    const certs = lowerer.lowerExpr(args[0]!);
    if (certs.type.kind !== "array" || certs.type.elem.kind !== "string") {
      lowerer.noLowering(
        `setDefaultCACertificates of a '${lowerer.fmt(certs.type)}' value`,
        args[0]!,
        "a string[] of PEM certificates is the lowered shape — decode Buffer/typed-array entries to strings first",
      );
    }
    return { kind: "libCall", fn: "tlsca.set", args: [certs], type: VOID, loc };
  }
  lowerer.noLowering(
    `tls.${bi.member}`,
    expr,
    builtinFenceHintOf("tls", bi.member) ??
      "createServer({ cert, key }, handler) and createSecureContext({ cert, key }) are the lowered tls module functions",
    lowerer.resolveValueSymbol(expr.expression as ts.Identifier),
  );
}

/** The tls.rootCertificates VALUE read (any import spelling): the same
 * cached array getCACertificates("bundled") answers — Node's own
 * equality (test-tls-get-ca-certificates-bundled pins certs ===
 * rootCertificates). Null for other members (the property chains keep
 * trying). */
export function lowerTlsRootCertificates(
  lowerer: Lowerer,
  bi: { module: string; member: string },
  loc: SrcLoc,
): IrExpr | null {
  if (bi.module !== "tls" || bi.member !== "rootCertificates") return null;
  return { kind: "libCall", fn: "tlsca.root", args: [], type: arrayOf(STRING), loc };
}

/** The `const requestFn = tls ? https.request : http.request` binding —
 * the module-function-as-value ternary between the two known clients
 * (the static-callable projection registry's cousin, keyed per Lowerer pass).
 * The declaration binds nothing; calls THROUGH the binding lower as the
 * runtime-secure client (lowerHttpClientCall's binding mode), and the
 * recorded condition re-evaluates at each call site — sound because the
 * recognizer admits only a bare identifier over a never-reassigned
 * binding (a pure, stable read). */
export interface HttpClientFnBinding {
  cond: ts.Expression;
  /** true when the ternary's TRUE arm is the https client. */
  trueSecure: boolean;
  member: "request" | "get";
  /** The declaration-time capture of the condition. Present when the
   * condition is not a stable identifier read: Node evaluates the ternary
   * ONCE, so calls read this bool instead of re-evaluating the expression. */
  secureStorage?: HiddenBool;
}

/** Where a saved condition lives. A declaration executed once at module
 * scope stores it in a module global, because function bodies lower outside
 * the module's statement context and cannot capture a local declared there.
 * A declaration inside a function stores it in a hidden local, threaded
 * into nested functions as a capture. */
type HiddenBool = { kind: "global"; id: string } | { kind: "local"; local: IrLocal; owner: FnCtx };

/** True when a declaration runs at most once, as a statement of the module
 * body itself. A declaration inside a loop runs once per iteration and each
 * iteration has its own binding in JS, so it takes the hidden-local storage
 * instead: its declaration statement allocates the box every pass, and the
 * closures made in a pass keep that pass's box. */
function moduleScopeDecl(decl: ts.Node): boolean {
  for (let node: ts.Node | undefined = decl.parent; node !== undefined; node = node.parent) {
    if (ts.isSourceFile(node)) return true;
    if (ts.isFunctionLike(node)) return false;
    if (
      ts.isForStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node)
    ) {
      return false;
    }
  }
  return false;
}

export function httpClientFnBindingOf(
  lowerer: Lowerer,
  sym: ts.Symbol,
): HttpClientFnBinding | undefined {
  return lowerer.httpClientFnBindings.get(sym);
}

/** The { module, member } of an http/https client-function REFERENCE
 * (`https.request` through a namespace import, or a named `request`
 * import binding) — null for anything else. */
function clientFnRefOf(
  lowerer: Lowerer,
  node: ts.Expression,
  seen = new Set<ts.Symbol>(),
): { module: "http" | "https"; member: "request" | "get" } | null {
  let e: ts.Expression = node;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isIdentifier(e)) {
    // An alias of a client function (`const httpsRequest = https.request`),
    // registered or not yet lowered: a const binding names the same
    // function the declaration's initializer names. An import binding
    // resolves through to the exporting declaration.
    let sym = lowerer.resolveValueSymbol(e);
    if (sym && (sym.flags & ts.SymbolFlags.Alias) !== 0) {
      try {
        sym = lowerer.checker.getAliasedSymbol(sym);
      } catch {
        // Leave the alias symbol in place; its declarations decide.
      }
    }
    if (sym && !seen.has(sym)) {
      const projection = lowerer.staticCallables.get(sym);
      if (projection?.kind === "client-function") {
        return { module: projection.module, member: projection.member };
      }
      const decl = sym.declarations[0];
      if (
        decl !== undefined &&
        ts.isVariableDeclaration(decl) &&
        (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0 &&
        decl.initializer !== undefined
      ) {
        seen.add(sym);
        return clientFnRefOf(lowerer, decl.initializer, seen);
      }
    }
  }
  const bi = ts.isPropertyAccessExpression(e)
    ? lowerer.builtinMemberOf(e)
    : ts.isIdentifier(e)
      ? lowerer.builtinImportOf(e)
      : null;
  if (!bi) return null;
  if (
    (bi.module !== "http" && bi.module !== "https") ||
    (bi.member !== "request" && bi.member !== "get")
  ) {
    return null;
  }
  return { module: bi.module, member: bi.member };
}

/** True when `sym`'s binding is never written after initialization: a
 * `const` declaration, or a parameter/let whose enclosing scope contains
 * no assignment or ++/-- targeting it. */
function neverReassigned(lowerer: Lowerer, sym: ts.Symbol): boolean {
  const decl = sym.declarations[0];
  if (!decl) return false;
  if (
    ts.isVariableDeclaration(decl) &&
    (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0
  ) {
    return true;
  }
  if (!ts.isParameter(decl) && !ts.isVariableDeclaration(decl)) return false;
  // The declaring scope: the nearest enclosing function-like body, or the
  // source file for module-level bindings. Writes anywhere inside
  // (nested closures included) disqualify.
  let scope: ts.Node = decl;
  while (
    scope.parent !== undefined &&
    !ts.isFunctionLike(scope.parent) &&
    !ts.isSourceFile(scope.parent)
  )
    scope = scope.parent;
  const root = scope.parent;
  if (root === undefined) return false;
  let written = false;
  const hitsSym = (n: ts.Node): boolean => {
    if (ts.isIdentifier(n) && lowerer.checker.getSymbolAtLocation(n) === sym) return true;
    let hit = false;
    ts.forEachChild(n, (c) => {
      if (!hit) hit = hitsSym(c);
    });
    return hit;
  };
  const visit = (n: ts.Node): void => {
    if (written) return;
    if (ts.isBinaryExpression(n)) {
      const k = n.operatorToken.kind;
      const isAssign = k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;
      // The whole LEFT side scans (destructuring targets included).
      if (isAssign && hitsSym(n.left)) {
        written = true;
        return;
      }
    }
    if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      (n.operator === ts.SyntaxKind.PlusPlusToken ||
        n.operator === ts.SyntaxKind.MinusMinusToken) &&
      ts.isIdentifier(n.operand) &&
      lowerer.checker.getSymbolAtLocation(n.operand) === sym
    ) {
      written = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(root);
  return !written;
}

interface ClientFnConditional {
  cond: ts.Expression;
  trueSecure: boolean;
  member: "request" | "get";
}

/** The `cond ? <client A> : <client B>` shape where A and B are the SAME
 * member (request/get) of https and http (either order) — null for any
 * other initializer. Every other pair fences pointedly. */
function clientFnConditionalOf(
  lowerer: Lowerer,
  init: ts.Expression | undefined,
): ClientFnConditional | null {
  if (!init) return null;
  let e: ts.Expression = init;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isConditionalExpression(e)) return null;
  const t = clientFnRefOf(lowerer, withoutParentheses(e.whenTrue));
  const f = clientFnRefOf(lowerer, withoutParentheses(e.whenFalse));
  if (!t || !f) return null;
  if (t.member !== f.member || t.module === f.module) {
    lowerer.noLowering(
      "a conditional between these two client functions",
      e,
      "the lowered shape is `cond ? https.request : http.request` (or the .get pair, either order) — the same member of both modules",
    );
  }
  return {
    cond: withoutParentheses(e.condition),
    trueSecure: t.module === "https",
    member: t.member,
  };
}

/** Whether a condition is a bare identifier over a never-reassigned
 * binding: a pure, stable read that may be re-lowered at each call. */
function stableConditionOf(lowerer: Lowerer, cond: ts.Expression): boolean {
  const sym = ts.isIdentifier(cond) ? lowerer.resolveValueSymbol(cond) : null;
  return sym !== null && neverReassigned(lowerer, sym);
}

/** Recognizes a `const x = cond ? <client A> : <client B>` declaration and
 * registers it for the paths that emit no storage: calls lower as the
 * runtime-secure client, the condition re-lowered per call. Only a stable
 * identifier read qualifies here — every other condition is captured once
 * by lowerHttpClientFnBindingDecl. Non-client ternaries answer false (the
 * ordinary decl path and its per-arm fences apply). */
export function registerHttpClientFnBinding(
  lowerer: Lowerer,
  nameNode: ts.Node,
  init: ts.Expression | undefined,
): boolean {
  const shape = clientFnConditionalOf(lowerer, init);
  if (!shape) return false;
  if (!stableConditionOf(lowerer, shape.cond)) {
    lowerer.noLowering(
      "a client-function conditional with this condition shape",
      shape.cond,
      "the condition is evaluated once at the declaration; this declaration form has no place to keep it — declare the binding as a const statement",
    );
  }
  const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
  if (symbol) lowerer.httpClientFnBindings.set(symbol, shape);
  return true;
}

/** The declaration of a `cond ? <client A> : <client B>` binding, which
 * answers false when the initializer is not that shape. A stable
 * identifier condition emits nothing (calls re-lower the pure read);
 * every other condition is evaluated ONCE here, exactly Node's ternary,
 * into a hidden bool that calls read. */
export function lowerHttpClientFnBindingDecl(
  lowerer: Lowerer,
  decl: ts.VariableDeclaration,
): IrStmt | null | false {
  const shape = clientFnConditionalOf(lowerer, decl.initializer);
  if (!shape) return false;
  const symbol = ts.isIdentifier(decl.name)
    ? lowerer.checker.getSymbolAtLocation(decl.name)
    : undefined;
  if (!symbol) return false;
  if (stableConditionOf(lowerer, shape.cond)) {
    lowerer.httpClientFnBindings.set(symbol, shape);
    return null;
  }
  const loc = locOf(decl);
  const secure = lowerer.lowerCondition(shape.cond);
  if (moduleScopeDecl(decl)) {
    const sf = ts.getSourceFileOfNode(decl);
    const rawTag = lowerer.fileTag.get(sf) ?? "";
    const tag = rawTag === "" ? "e." : rawTag.replace(/^%/, "");
    const id = `%g.${tag}%clientFnSecure.${lowerer.globalsList.length}`;
    lowerer.globalsList.push({ id, name: "%clientFnSecure", type: BOOL, mutable: true });
    lowerer.httpClientFnBindings.set(symbol, {
      ...shape,
      secureStorage: { kind: "global", id },
    });
    return { kind: "assign", localId: id, value: secure, loc };
  }
  const local = lowerer.declareHiddenLocal("%clientFnSecure", BOOL);
  lowerer.httpClientFnBindings.set(symbol, {
    ...shape,
    secureStorage: { kind: "local", local, owner: lowerer.ctx },
  });
  return { kind: "varDecl", localId: local.id, init: secure, loc };
}

/** A read of a binding's saved condition bool: the module global at module
 * scope, or the hidden local itself at the declaring function and a threaded
 * capture inside a function that one encloses. A local miss means the owner
 * context is gone, which no declaration a use can reach should allow; it is
 * surfaced as a fence rather than a reference the backend cannot see. */
export function httpClientSecureRef(
  lowerer: Lowerer,
  binding: HttpClientFnBinding,
  node: ts.Node,
  loc: SrcLoc,
): IrExpr {
  const storage = binding.secureStorage!;
  if (storage.kind === "global") return { kind: "varRef", localId: storage.id, type: BOOL, loc };
  const local = lowerer.captureHiddenLocal(storage.local, storage.owner);
  if (local === null) {
    lowerer.noLowering(
      "a client function chosen at run time, used outside the function that declared it",
      node,
      "declare the binding and use it inside the same function (a nested function in that function can use it)",
    );
  }
  return { kind: "varRef", localId: local.id, type: BOOL, loc };
}

/** The client-function REFERENCE an expression names (a module member, a
 * named import binding, or an immutable alias chain to either), for call
 * sites that are not the direct member form. */
export function httpClientFnRefOf(
  lowerer: Lowerer,
  node: ts.Expression,
): { module: "http" | "https"; member: "request" | "get" } | null {
  return clientFnRefOf(lowerer, node);
}

/** A call THROUGH a registered requestFn binding: the http client
 * lowering with the RUNTIME-secure extras (the binding mode). */
export function lowerHttpClientFnCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  binding: HttpClientFnBinding,
  loc: SrcLoc,
): IrExpr {
  return lowerHttpClientCall(lowerer, expr, binding.member, loc, binding);
}

/** A call through an immutable alias of a client function
 * (`const httpsRequest = https.request; httpsRequest(...)`): the same
 * lowering a direct `https.request(...)` call gets, so the alias adds no
 * runtime indirection and the secure defaults follow the module it names. */
export function lowerHttpClientFnRefCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  ref: { module: "http" | "https"; member: "request" | "get" },
  loc: SrcLoc,
): IrExpr {
  return ref.module === "https"
    ? lowerHttpsModuleCall(lowerer, expr, ref, loc)
    : lowerHttpModuleCall(lowerer, expr, ref, loc);
}

/** Module-function calls on https import bindings: createServer(options,
 * handler) and request/get — the http client lowering with the secure
 * extras (port 443 default, rejectUnauthorized, ca). */
function lowerHttpsModuleCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  bi: { module: string; member: string },
  loc: SrcLoc,
): IrExpr {
  const args = expr.arguments.nodes;
  if (bi.member === "createServer") {
    if (args.length < 1 || args.length > 2) {
      lowerer.noLowering(
        `createServer with ${args.length} arguments`,
        expr,
        "the supported form is createServer({ cert, key }, (req, res) => ...)",
      );
    }
    const optionsNode = args[0]!;
    // https.createServer's options bag is http.createServer's plus the TLS
    // keys, so parse the modeled HTTP side here — before the TLS lowering
    // decides its path — and wrap whatever server that path constructs. A
    // literal the TLS side sends through the runtime walk skips this: the
    // walk reads the same HTTP members from the record.
    const walkLiteral =
      ts.isObjectLiteralExpression(optionsNode) &&
      (tlsLiteralNeedsRuntimeWalk(optionsNode, false, TLS_HTTPS_SERVER_RUNTIME_OPTIONS) ||
        httpsLiteralOptionsNeedWalk(optionsNode));
    let httpOpts: HttpServerOptionPlan | null = null;
    if (ts.isObjectLiteralExpression(optionsNode) && !walkLiteral) {
      httpOpts = lowerHttpServerOptions(lowerer, optionsNode, "https.createServer", (key) =>
        TLS_SERVER_DOCUMENTED_OPTIONS.has(key),
      );
    }
    const withHttpOptions = (server: IrExpr): IrExpr =>
      httpOpts !== null ? applyHttpServerOptions(lowerer, httpOpts, server, loc) : server;
    const opts = lowerTlsServerOptionsOrDyn(
      lowerer,
      optionsNode,
      "https.createServer",
      false,
      TLS_HTTPS_SERVER_RUNTIME_OPTIONS,
      false,
      walkLiteral,
    );
    if (args.length === 1) {
      // The handler-less form: 'request' listeners arrive later via
      // server.on("request", ...) — the createSecureServer emission's
      // NULL-handler shape, here for the runtime-options record only
      // (the literal path keeps its historical two-argument surface).
      if (opts.dyn !== undefined) {
        return withHttpOptions({
          kind: "libCall",
          fn: "https.createServerDyn",
          args: [opts.dyn],
          type: NETSERVER_T,
          loc,
        });
      }
      lowerer.noLowering(
        "createServer with 1 arguments",
        expr,
        "the supported form is createServer({ cert, key }, (req, res) => ...)",
      );
    }
    const cb = lowerRequestHandlerArg(lowerer, args[1]!);
    return withHttpOptions(
      opts.dyn !== undefined
        ? {
            kind: "libCall",
            fn: "https.createServerDynCb",
            args: [opts.dyn, cb],
            type: NETSERVER_T,
            loc,
          }
        : {
            kind: "libCall",
            fn: "https.createServer",
            args: [opts.cert, opts.key, cb],
            type: NETSERVER_T,
            loc,
          },
    );
  }
  if (bi.member === "request" || bi.member === "get") {
    return lowerHttpClientCall(lowerer, expr, bi.member, loc, true);
  }
  lowerer.noLowering(
    `https.${bi.member}`,
    expr,
    "createServer, request, and get are the lowered https module functions",
    lowerer.resolveValueSymbol(expr.expression as ts.Identifier),
  );
}

/** The h2 SESSION-tuning options of http2.createSecureServer. This slice
 * runs most at their defaults, so they are accepted and ignored only with
 * literal values; settings.enableConnectProtocol is parsed explicitly
 * below because it changes the wire protocol and CONNECT dispatch. */
const HTTP2_IGNORED_TUNING_OPTIONS: ReadonlySet<string> = new Set([
  "streamResetBurst",
  "streamResetRate",
  "maxSessionMemory",
  "maxDeflateDynamicTableSize",
  "maxSettings",
  "maxHeaderListPairs",
  "maxOutstandingPings",
  "maxSendHeaderBlockLength",
  "paddingStrategy",
  "peerMaxConcurrentStreams",
  "settings",
]);

const SNI_HINT =
  "SNICallback lowers as a direct option or the conditional spread " +
  "...(x ? { SNICallback: x } : {}) — the callback is (servername, cb) => void " +
  "with cb: (err: Error | null, ctx?: tls.SecureContext) => void";

/** An SNICallback option value: (servername: string, cb) => void where cb
 * is (err: Error | null, ctx?: SecureContext) => void, or that function
 * unioned with undefined (no callback). cb may declare fewer params (the
 * emitted answer thunk matches its ABI), but what it does declare must
 * carry the arms the thunk decodes. */
function lowerSniCallbackValue(
  lowerer: Lowerer,
  node: ts.Expression,
  blame: ts.Node,
  what: string,
): IrExpr {
  return checkSniCallbackValue(lowerer, lowerer.lowerExpr(node), blame, what);
}

function checkSniCallbackValue(lowerer: Lowerer, v: IrExpr, blame: ts.Node, what: string): IrExpr {
  const shapeOk = (t: IrType): boolean => {
    if (t.kind !== "func" || t.ret.kind !== "void" || t.params.length !== 2) return false;
    if (t.params[0]!.kind !== "string") return false;
    const cbT = t.params[1]!;
    if (cbT.kind !== "func" || cbT.ret.kind !== "void" || cbT.params.length > 2) return false;
    const armKinds = (u: IrType): string[] =>
      u.kind === "union" ? (lowerer.unions.get(u.unionId)?.arms ?? []).map((a) => a.kind) : [];
    const p0 = cbT.params[0];
    if (p0 !== undefined && !armKinds(p0).includes("nullT")) return false;
    const p1 = cbT.params[1];
    if (p1 !== undefined && !armKinds(p1).includes("secureCtx")) return false;
    return true;
  };
  const arms = v.type.kind === "union" ? (lowerer.unions.get(v.type.unionId)?.arms ?? []) : [];
  const funcArm = v.type.kind === "func" ? v.type : arms.find((a) => a.kind === "func");
  const unionOk =
    v.type.kind !== "union" || (arms.length === 2 && arms.some((a) => a.kind === "undefinedT"));
  if (funcArm === undefined || !unionOk || !shapeOk(funcArm)) {
    lowerer.noLowering(`a ${what} SNICallback of '${lowerer.fmt(v.type)}' values`, blame, SNI_HINT);
  }
  return v;
}

/** settings.enableConnectProtocol from an h2 settings literal: the one
 * session knob the lowering applies (RFC 8441's advertisement — it gates
 * whether a client may send an extended CONNECT). Absent: false. */
function enableConnectProtocolSetting(lowerer: Lowerer, settings: ts.Expression): boolean {
  if (!ts.isObjectLiteralExpression(settings)) return false;
  let enable = false;
  for (const setting of settings.properties.nodes) {
    if (
      ts.isPropertyAssignment(setting) &&
      ts.isIdentifier(setting.name) &&
      setting.name.text === "enableConnectProtocol"
    ) {
      if (
        setting.initializer.kind !== ts.SyntaxKind.TrueKeyword &&
        setting.initializer.kind !== ts.SyntaxKind.FalseKeyword
      ) {
        lowerer.noLowering(
          "settings.enableConnectProtocol with a non-boolean literal",
          setting,
          "spell enableConnectProtocol as true or false",
        );
      }
      enable = setting.initializer.kind === ts.SyntaxKind.TrueKeyword;
    }
  }
  return enable;
}

/** The options record's settings.enableConnectProtocol (false when absent). */
function enableConnectProtocolOption(lowerer: Lowerer, options: ts.Expression): boolean {
  if (!ts.isObjectLiteralExpression(options)) return false;
  for (const prop of options.properties.nodes) {
    if (
      ts.isPropertyAssignment(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === "settings"
    ) {
      return enableConnectProtocolSetting(lowerer, prop.initializer);
    }
  }
  return false;
}

/** Module-function calls on http2 import bindings. createServer lowers h2c;
 * createSecureServer lowers h2 over TLS, with allowHTTP1 selecting one
 * dual-ALPN server whose request/connect listeners mirror across parsers. */
function lowerHttp2ModuleCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  bi: { module: string; member: string },
  loc: SrcLoc,
): IrExpr {
  const args = expr.arguments.nodes;
  if (bi.member === "createServer") {
    // The REAL h2c server (scr_http2.c). An options object literal is
    // accepted and ignored (h2 session-tuning knobs; the honest-defaults
    // stance) — a NON-literal options argument or an eager (req, res)
    // handler is NOT the lowered shape (register via server.on("stream")).
    let handlerNode: ts.Expression | null = null;
    let enableConnectProtocol = false;
    for (const a of args) {
      if (ts.isObjectLiteralExpression(a)) {
        // tuning options are ignored, except the one knob the lowering
        // applies: settings.enableConnectProtocol (RFC 8441)
        enableConnectProtocol = enableConnectProtocolOption(lowerer, a);
        continue;
      }
      if (ts.isFunctionExpression(a) || ts.isArrowFunction(a)) {
        handlerNode = a;
        continue;
      }
      // A function-typed OR dyn argument is the eager compat handler
      // (`createServer(common.mustCall(handler))` — the suite's shape);
      // anything else is a tuning-options VALUE — accepted and never
      // evaluated (h2 knobs this core runs at defaults; the options
      // expression is a pure read in every suite shape).
      const t = lowerer.typeOf(a);
      if (
        lowerer.checker.getCallSignatures(t).length > 0 ||
        (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0
      ) {
        handlerNode = a;
      }
    }
    if (handlerNode === null) {
      return enableConnectProtocol
        ? {
            kind: "libCall",
            fn: "http2.createServerOpts",
            args: [boolLit(true, loc)],
            type: NETSERVER_T,
            loc,
          }
        : { kind: "libCall", fn: "http2.createServer", args: [], type: NETSERVER_T, loc };
    }
    // An eager (req, res) handler is the COMPAT surface: the handler
    // becomes the first 'request' listener (Node's exact route), and the
    // pair it receives ARE the http req/res handles — Http2ServerRequest/
    // Http2ServerResponse over h2 streams (scr_http2.c's compat layer).
    const cb = lowerRequestHandlerArg(lowerer, handlerNode);
    return enableConnectProtocol
      ? {
          kind: "libCall",
          fn: "http2.createServerReqOpts",
          args: [cb, boolLit(true, loc)],
          type: NETSERVER_T,
          loc,
        }
      : { kind: "libCall", fn: "http2.createServerReq", args: [cb], type: NETSERVER_T, loc };
  }
  if (bi.member === "performServerHandshake") {
    // http2.performServerHandshake(socket[, options]): a server session
    // over an existing connected socket.
    if (args.length < 1 || args.length > 2) {
      lowerer.noLowering(
        `http2.performServerHandshake with ${args.length} arguments`,
        expr,
        "use performServerHandshake(socket[, options])",
      );
    }
    const sock = lowerer.lowerExpr(args[0]!);
    if (sock.type.kind !== "netSocket") {
      lowerer.noLowering(
        `http2.performServerHandshake with a '${lowerer.fmt(sock.type)}' socket`,
        args[0]!,
        "pass a net.Socket (the socket a net server's 'connection' listener receives)",
      );
    }
    if (args.length === 2 && !ts.isObjectLiteralExpression(args[1]!)) {
      lowerer.noLowering(
        "http2.performServerHandshake options",
        args[1]!,
        "pass the options as an object literal ({ settings: ... })",
      );
    }
    if (args.length === 2) {
      // The runtime applies the options' maxSessionMemory budget and its
      // settings.maxConcurrentStreams limit, so the literal is EVALUATED
      // rather than erased: calls and spreads inside it run (an
      // authorization helper must not be dropped), then the record reaches
      // the runtime as a dynamic value.
      const optsV = lowerer.lowerExpr(args[1]!);
      const dynOpts: IrExpr =
        optsV.type.kind === "dyn" ? optsV : { kind: "dynFrom", value: optsV, type: DYN, loc };
      return {
        kind: "libCall",
        fn: "http2.performServerHandshakeOpts",
        args: [sock, dynOpts],
        type: HTTP2SESSION_T,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "http2.performServerHandshake",
      args: [sock],
      type: HTTP2SESSION_T,
      loc,
    };
  }
  if (bi.member === "connect") {
    // http2.connect(authority[, listener]) — the h2c client. The
    // authority is a string (URL objects and an options record fence).
    if (args.length < 1 || args.length > 3) {
      lowerer.noLowering(
        `http2.connect with ${args.length} arguments`,
        expr,
        "the supported form is connect(authority[, options][, listener]) with a string authority",
      );
    }
    const auth = lowerer.lowerExpr(args[0]!);
    if (auth.type.kind !== "string") {
      lowerer.noLowering(
        `http2.connect with a '${lowerer.fmt(auth.type)}' authority`,
        args[0]!,
        'the authority is a string here ("http://host:port")',
      );
    }
    // connect(authority, options[, listener]): session-tuning options
    // are accepted and never evaluated (the core runs at defaults) —
    // EXCEPT createConnection (a transport change: fence) and the TLS
    // client knobs an https authority reads: rejectUnauthorized (a
    // literal bool) and ca (a PEM string/Buffer — runtime values ride
    // the pemDyn extraction). On an http authority both are inert,
    // exactly Node. A DYN second argument is the LISTENER
    // (`connect(url, mustCall(cb))`, the suite's shape — options arrive
    // as object literals); the dyn flavor adapts through the checked
    // function boundary below.
    let listenerNode: ts.Expression | undefined = args[1];
    let reject: IrExpr = { kind: "boolLit", value: true, type: BOOL, loc };
    let ca: IrExpr = { kind: "strLit", value: "", type: STRING, loc };
    const arg1IsDyn =
      args.length >= 2 &&
      (lowerer.typeOf(args[1]!).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
    if (
      args.length >= 2 &&
      !arg1IsDyn &&
      lowerer.checker.getCallSignatures(lowerer.typeOf(args[1]!)).length === 0
    ) {
      if (ts.isObjectLiteralExpression(args[1]!)) {
        for (const pr of (args[1] as ts.ObjectLiteralExpression).properties.nodes) {
          // Plain `name: value` and shorthand `{ ca }` both carry the
          // option; a shorthand's value is the same-named identifier.
          let name: string;
          let valueNode: ts.Expression;
          if (ts.isPropertyAssignment(pr) && ts.isIdentifier(pr.name)) {
            name = pr.name.text;
            valueNode = pr.initializer;
          } else if (ts.isShorthandPropertyAssignment(pr)) {
            name = (pr.name as ts.Identifier).text;
            valueNode = pr.name as ts.Identifier;
          } else {
            continue;
          }
          if (name === "createConnection") {
            lowerer.noLowering(
              "http2.connect with a createConnection option",
              args[1]!,
              "custom transports are not modeled — connect dials TCP itself",
            );
          }
          if (name === "rejectUnauthorized") {
            if (valueNode.kind === ts.SyntaxKind.FalseKeyword) {
              reject = { kind: "boolLit", value: false, type: BOOL, loc };
            } else if (valueNode.kind !== ts.SyntaxKind.TrueKeyword) {
              lowerer.noLowering(
                "http2.connect with a non-literal rejectUnauthorized option",
                pr,
                "spell it true or false — it gates the https authority's certificate verification",
              );
            }
          }
          if (name === "ca") {
            const v = lowerer.lowerExpr(valueNode);
            if (v.type.kind === "string" || (v.type.kind === "bytes" && v.type.elem === "u8")) {
              ca = v;
            } else if (v.type.kind === "dyn") {
              ca = {
                kind: "libCall",
                fn: "tls.pemDyn",
                args: [
                  v,
                  { kind: "strLit", value: "an http2.connect 'ca' option", type: STRING, loc },
                ],
                type: BYTES_U8,
                loc,
              };
            } else {
              lowerer.noLowering(
                `an http2.connect 'ca' option of '${lowerer.fmt(v.type)}' values`,
                pr,
                "ca is a PEM string or Buffer here",
              );
            }
          }
        }
      }
      listenerNode = args[2];
    } else if (args.length === 3) {
      listenerNode = args[2];
    }
    if (listenerNode !== undefined) {
      // The listener is the 'connect' once-listener: (session, socket) or
      // fewer. Its result is ignored (voidized); handles pass by ref.
      const { cb } = lowerCallbackArg(
        lowerer,
        listenerNode,
        "connect listeners",
        2,
        (p, i) => p.kind === (i === 0 ? "http2Session" : "netSocket"),
        "use (session, socket), (session), or ()",
        [HTTP2SESSION_T, NETSOCKET_T],
      );
      return {
        kind: "libCall",
        fn: "http2.connectCb",
        args: [auth, reject, ca, cb],
        type: HTTP2SESSION_T,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "http2.connect",
      args: [auth, reject, ca],
      type: HTTP2SESSION_T,
      loc,
    };
  }
  if (bi.member === "getDefaultSettings") {
    // The constant defaults record, as a dyn value (the d.ts types it
    // `any` — reads ride the checked-dynamic keyed read).
    return { kind: "libCall", fn: "http2.getDefaultSettings", args: [], type: DYN, loc };
  }
  if (bi.member === "getPackedSettings") {
    // The SETTINGS payload of a settings record, a Buffer; the record
    // crosses as a dyn value, as it does for session.settings().
    if (args.length === 0) {
      return { kind: "libCall", fn: "http2.getPackedSettings0", args: [], type: BYTES_U8, loc };
    }
    const v = lowerer.lowerExpr(args[0]!);
    const settings: IrExpr =
      v.type.kind === "dyn" ? v : { kind: "dynFrom", value: v, type: DYN, loc };
    return {
      kind: "libCall",
      fn: "http2.getPackedSettings",
      args: [settings],
      type: BYTES_U8,
      loc,
    };
  }
  if (bi.member === "getUnpackedSettings") {
    if (args.length !== 1) {
      lowerer.noLowering(
        `http2.getUnpackedSettings with ${args.length} arguments`,
        expr,
        "pass the packed settings buffer (the validate option is not lowered)",
      );
    }
    const buf = lowerer.lowerExpr(args[0]!);
    if (buf.type.kind !== "bytes") {
      lowerer.noLowering(
        `http2.getUnpackedSettings with a '${lowerer.fmt(buf.type)}' argument`,
        args[0]!,
        "pass a Buffer or Uint8Array",
      );
    }
    return { kind: "libCall", fn: "http2.getUnpackedSettings", args: [buf], type: DYN, loc };
  }
  if (bi.member === "createSecureServer") {
    if (args.length < 1 || args.length > 2) {
      lowerer.noLowering(
        `createSecureServer with ${args.length} arguments`,
        expr,
        "the supported forms are createSecureServer(options[, onRequestHandler]) with options { allowHTTP1?, cert, key }",
      );
    }
    const optsNode = args[0]!;
    // The eager (req, res) handler — Node routes it as the first
    // 'request' listener; both flavors' compat layers serve it (the
    // allowHTTP1 server's HTTP/1.1 handles, the h2 server's compat
    // handles over streams).
    const handlerNode = args.length === 2 ? args[1]! : null;
    if (!ts.isObjectLiteralExpression(optsNode)) {
      // The RUNTIME options record (the divergence-66 stance, the
      // tls/https.createServerDyn precedent): allowHTTP1/cert/key read
      // at runtime, out-of-bounds TLS members throw the catchable
      // runtime fence, h2 session-tuning keys drop exactly like the
      // literal walk ignores them.
      const v = lowerer.lowerExpr(optsNode);
      let dynOpts: IrExpr;
      if (v.type.kind === "dyn") {
        dynOpts = v;
      } else if (
        canConvertToDyn(
          v.type,
          (id) => lowerer.shapes.get(id),
          (id) => lowerer.unions.get(id),
        )
      ) {
        dynOpts = { kind: "dynFrom", value: v, type: DYN, loc: locOf(optsNode) };
      } else {
        lowerer.noLowering(
          "createSecureServer with a non-literal options argument",
          optsNode,
          "pass the options as an object literal ({ allowHTTP1: true, cert, key }) or a runtime record of those members",
        );
      }
      if (handlerNode === null) {
        return {
          kind: "libCall",
          fn: "http2.createSecureServerDyn",
          args: [dynOpts],
          type: NETSERVER_T,
          loc,
        };
      }
      const cb = lowerRequestHandlerArg(lowerer, handlerNode);
      return {
        kind: "libCall",
        fn: "http2.createSecureServerDynCb",
        args: [dynOpts, cb],
        type: NETSERVER_T,
        loc,
      };
    }
    let cert: IrExpr | null = null;
    let key: IrExpr | null = null;
    let sni: IrExpr | null = null;
    let allowHttp1 = false;
    let enableConnectProtocol = false;
    let unknownProtocolTimeout = 10000;
    const lowerSniValue = (node: ts.Expression, blame: ts.Node): void => {
      sni = lowerSniCallbackValue(lowerer, node, blame, "createSecureServer");
    };
    const lowerOption = (prop: ts.ObjectLiteralElementLike): void => {
      if (ts.isSpreadAssignment(prop)) {
        // Spreads of INLINE object literals (parens/as-casts stripped —
        // the `...({ streamResetBurst: 10000 } as Record<string,
        // unknown>)` spelling) flatten into the same option walk. The
        // CONDITIONAL spread `...(x ? { SNICallback: x } : {})` — the
        // portless proxy shape — lowers as the SNICallback | undefined
        // union: the spread includes the option exactly when x is truthy,
        // and a func | undefined union is truthy exactly on its func arm,
        // so passing the union (undefined arm = no callback) is the same
        // semantics — PROVIDED the included value IS the condition, which
        // the text check pins. Any other spread operand is opaque to the
        // static walk.
        const inner = withoutParenthesesAssertions(prop.expression);
        if (ts.isConditionalExpression(inner)) {
          const whenTrue = withoutParenthesesAssertions(inner.whenTrue);
          const whenFalse = withoutParenthesesAssertions(inner.whenFalse);
          const condText = ts.getTextOfNode(inner.condition);
          const ok =
            ts.isObjectLiteralExpression(whenTrue) &&
            ts.isObjectLiteralExpression(whenFalse) &&
            whenFalse.properties.nodes.length === 0 &&
            whenTrue.properties.nodes.length === 1 &&
            ts.isPropertyAssignment(whenTrue.properties.nodes[0]!) &&
            (ts.isIdentifier(whenTrue.properties.nodes[0]!.name) ||
              ts.isStringLiteral(whenTrue.properties.nodes[0]!.name)) &&
            (whenTrue.properties.nodes[0]!.name as ts.Identifier | ts.StringLiteral).text ===
              "SNICallback" &&
            ts.getTextOfNode(whenTrue.properties.nodes[0]!.initializer) === condText;
          if (!ok) {
            lowerer.noLowering(
              "createSecureServer options with a conditional spread",
              prop,
              "the lowered conditional spread is exactly ...(x ? { SNICallback: x } : {}) — the included value must BE the condition",
            );
          }
          lowerSniValue(inner.condition, prop);
          return;
        }
        if (!ts.isObjectLiteralExpression(inner)) {
          lowerer.noLowering(
            "createSecureServer options with a computed spread",
            prop,
            `spreads must be inline object literals here; ${SNI_HINT}`,
          );
        }
        for (const p of inner.properties.nodes) lowerOption(p);
        return;
      }
      let initializer: ts.Expression | null;
      if (
        ts.isPropertyAssignment(prop) &&
        (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
      ) {
        initializer = prop.initializer;
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        initializer = null;
      } else {
        lowerer.noLowering(
          "createSecureServer options with computed keys",
          prop,
          "each option must be a plain `name: value` (or shorthand) entry with a literal key",
        );
      }
      const k = (prop.name as ts.Identifier | ts.StringLiteral).text;
      if (k === "allowHTTP1") {
        // A literal true or false: true selects the dual h2/http1 server;
        // false IS the absent default — the h2-only ALPN server below. A runtime
        // value would pick a protocol stack dynamically — fence.
        if (initializer !== null && initializer.kind === ts.SyntaxKind.FalseKeyword) return;
        if (initializer === null || initializer.kind !== ts.SyntaxKind.TrueKeyword) {
          lowerer.noLowering(
            "createSecureServer with a non-literal allowHTTP1 option",
            prop,
            "allowHTTP1 picks the protocol stack (true: dual h2/http1; false/absent: ALPN=h2 only) — spell it as a literal",
          );
        }
        allowHttp1 = true;
        return;
      }
      if (k === "unknownProtocolTimeout") {
        const value = initializer === null ? null : lowerer.lowerExpr(initializer);
        if (value === null || value.type.kind !== "f64" || value.kind !== "numLit") {
          lowerer.noLowering(
            "createSecureServer with a non-literal unknownProtocolTimeout",
            prop,
            "spell the millisecond timeout as a number literal",
          );
        }
        const n = value.kind === "numLit" ? value.value : NaN;
        if (!(Number.isInteger(n) && n >= 0 && n <= 4294967295)) {
          lowerer.noLowering(
            "createSecureServer with an out-of-range unknownProtocolTimeout",
            prop,
            "the value must be an integer >= 0 && <= 4294967295 (Node's validateUint32)",
          );
        }
        unknownProtocolTimeout = n;
        return;
      }
      if (k === "cert" || k === "key") {
        let v =
          initializer !== null
            ? lowerer.lowerExpr(initializer)
            : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
        if (v.type.kind === "dyn") {
          // A runtime PEM value (fixtures.readKey(...)): the tls walk's
          // runtime extraction, same fences at runtime.
          v = {
            kind: "libCall",
            fn: "tls.pemDyn",
            args: [
              v,
              { kind: "strLit", value: `a createSecureServer '${k}' option`, type: STRING, loc },
            ],
            type: BYTES_U8,
            loc,
          };
        } else if (v.type.kind !== "string" && !(v.type.kind === "bytes" && v.type.elem === "u8")) {
          lowerer.noLowering(
            `a createSecureServer '${k}' option of '${lowerer.fmt(v.type)}' values`,
            prop,
            "cert/key are PEM strings or Buffers here",
          );
        }
        if (k === "cert") cert = v;
        else key = v;
        return;
      }
      if (HTTP2_IGNORED_TUNING_OPTIONS.has(k)) {
        // Ignored, literals only (see the set's comment). `settings` takes
        // a NESTED literal of literals (`settings: { enableConnectProtocol:
        // true }` — the portless RFC 8441 advertisement): every member is
        // itself inert h2-session state, so the same no-observable-skip
        // argument covers the one level of nesting.
        const isScalarLiteral = (e: ts.Expression): boolean =>
          ts.isNumericLiteral(e) ||
          ts.isStringLiteralLike(e) ||
          e.kind === ts.SyntaxKind.TrueKeyword ||
          e.kind === ts.SyntaxKind.FalseKeyword;
        const isLiteralObjectOfLiterals = (e: ts.Expression): boolean =>
          ts.isObjectLiteralExpression(e) &&
          e.properties.nodes.every(
            (p) =>
              ts.isPropertyAssignment(p) &&
              ts.isIdentifier(p.name) &&
              isScalarLiteral(p.initializer),
          );
        if (k === "settings" && initializer !== null && ts.isObjectLiteralExpression(initializer)) {
          enableConnectProtocol = enableConnectProtocolSetting(lowerer, initializer);
        }
        if (
          initializer !== null &&
          (isScalarLiteral(initializer) || isLiteralObjectOfLiterals(initializer))
        ) {
          return;
        }
        lowerer.noLowering(
          `createSecureServer option '${k}' with a non-literal value`,
          prop,
          "h2 session-tuning options are accepted with literal values but are not applied yet",
        );
      }
      if (k === "SNICallback") {
        if (initializer === null) {
          lowerer.noLowering(
            "createSecureServer with a shorthand SNICallback option",
            prop,
            "spell it out: SNICallback: theCallback",
          );
        }
        lowerSniValue(initializer, prop);
        return;
      }
      fenceOrDropOptionKey(
        lowerer,
        prop,
        k,
        "createSecureServer",
        HTTP2_SECURE_SERVER_DOCUMENTED_OPTIONS,
        "allowHTTP1: true, cert, key, and SNICallback are the supported options (h2 session-tuning options are accepted as literals and ignored)",
      );
      // An undocumented key, dropped like Node drops it.
    };
    for (const prop of optsNode.properties.nodes) lowerOption(prop);
    if (cert === null || key === null) {
      lowerer.noLowering(
        "createSecureServer without both cert and key",
        optsNode,
        "the supported options object is { allowHTTP1?, cert, key } (PEM strings or Buffers)",
      );
    }
    if (sni !== null && handlerNode !== null) {
      lowerer.noLowering(
        "createSecureServer with both an SNICallback and an eager handler",
        expr,
        'register the handler separately: server.on("request", (req, res) => ...)',
      );
    }
    if (!allowHttp1) {
      // The REAL h2-over-TLS server (scr_http2.c + scr_tls.c): ALPN
      // advertises h2 alone and the h2 session attaches at establishment
      // — 'stream'/'session' listeners, exactly the h2c server's surface.
      // SNI callbacks are an https-path feature; the h2 stack serves one
      // cert/key pair.
      if (sni !== null) {
        lowerer.noLowering(
          "createSecureServer with an SNICallback and no allowHTTP1",
          optsNode,
          "SNICallback lowers on the dual allowHTTP1 server — the h2-only server serves one cert/key pair",
        );
      }
      if (handlerNode !== null) {
        const cb = lowerRequestHandlerArg(lowerer, handlerNode);
        return {
          kind: "libCall",
          fn: "http2.createSecureServerH2Req",
          args: [
            cert,
            key,
            cb,
            boolLit(enableConnectProtocol, loc),
            numLit(unknownProtocolTimeout, loc),
          ],
          type: NETSERVER_T,
          loc,
        };
      }
      return {
        kind: "libCall",
        fn: "http2.createSecureServerH2",
        args: [cert, key, boolLit(enableConnectProtocol, loc), numLit(unknownProtocolTimeout, loc)],
        type: NETSERVER_T,
        loc,
      };
    }
    if (sni !== null) {
      return {
        kind: "libCall",
        fn: "http2.createSecureServerSni",
        args: [
          cert,
          key,
          sni,
          boolLit(enableConnectProtocol, loc),
          numLit(unknownProtocolTimeout, loc),
        ],
        type: NETSERVER_T,
        loc,
      };
    }
    if (handlerNode !== null) {
      const cb = lowerRequestHandlerArg(lowerer, handlerNode);
      return {
        kind: "libCall",
        fn: "http2.createSecureServerReq",
        args: [
          cert,
          key,
          cb,
          boolLit(enableConnectProtocol, loc),
          numLit(unknownProtocolTimeout, loc),
        ],
        type: NETSERVER_T,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "http2.createSecureServer",
      args: [cert, key, boolLit(enableConnectProtocol, loc), numLit(unknownProtocolTimeout, loc)],
      type: NETSERVER_T,
      loc,
    };
  }
  lowerer.noLowering(
    `http2.${bi.member}`,
    expr,
    builtinFenceHintOf("http2", bi.member) ??
      "createSecureServer({ allowHTTP1: true, cert, key }) and the h2-only form are lowered",
    lowerer.resolveValueSymbol(expr.expression as ts.Identifier),
  );
}

/** The scalar request options the literal walk lowers, with the type it
 * lowers each one at. */
const LITERAL_REQUEST_OPTION_KINDS: ReadonlyMap<string, "string" | "f64"> = new Map([
  ["hostname", "string"],
  ["host", "string"],
  ["port", "f64"],
  ["path", "string"],
  ["method", "string"],
  ["timeout", "f64"],
  ["maxHeaderSize", "f64"],
]);

/** Whether a literal's scalar option holds a value of another type than the
 * literal walk lowers it at, which sends the literal to the runtime walk. */
function runtimeCheckedOption(
  lowerer: Lowerer,
  prop: ts.PropertyAssignment | ts.ShorthandPropertyAssignment,
): boolean {
  const want = LITERAL_REQUEST_OPTION_KINDS.get(
    (prop.name as ts.Identifier | ts.StringLiteral).text,
  );
  if (want === undefined) return false;
  const value = ts.isPropertyAssignment(prop) ? prop.initializer : prop.name;
  const t = lowerer.mapTypeOf(lowerer.typeOf(value));
  return t !== null && t.kind !== want;
}

/** The checked-dynamic options value of a request whose options the
 * runtime reads: a non-literal options value (a RequestOptions variable —
 * checked-dynamic storage — or a record that converts to one), or a
 * literal the static walk cannot lower because it spreads another options
 * value or sets socketPath. Null keeps the static literal walk (and its
 * fences), which every other literal takes unchanged. */
function runtimeRequestOptions(
  lowerer: Lowerer,
  optsNode: ts.Expression,
  secureish: boolean,
): IrExpr | null {
  if (ts.isObjectLiteralExpression(optsNode)) {
    const needsRuntime = optsNode.properties.nodes.some((prop) => {
      if (ts.isSpreadAssignment(prop)) {
        // the static walk's one spread: `...(c ? { rejectUnauthorized } : {})` on https
        const cs = conditionalSpreadOf(prop.expression);
        return !(
          secureish &&
          cs !== null &&
          cs !== "unsupported" &&
          cs.props.length === 1 &&
          cs.props[0]!.name.text === "rejectUnauthorized"
        );
      }
      return (
        (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
        (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) &&
        (prop.name.text === "socketPath" ||
          // a client certificate: the runtime request walk reads cert and key
          (secureish && (prop.name.text === "cert" || prop.name.text === "key")) ||
          // a scalar option whose value is not the walk's type (an untyped
          // or union value, a string port): the runtime walk runs Node's
          // checks on it (ERR_INVALID_ARG_TYPE with the option's name)
          runtimeCheckedOption(lowerer, prop))
      );
    });
    if (!needsRuntime) return null;
    return lowerDynObjectLiteral(lowerer, optsNode);
  }
  const t = lowerer.mapTypeOf(lowerer.typeOf(optsNode));
  if (!t || !(t.kind === "dyn" || (t.kind === "record" && lowerer.dynConvertible(t)))) return null;
  return lowerer.coerceToExpected(lowerer.lowerExpr(optsNode), DYN);
}

/** Whether the second argument of a URL-form client call is the response
 * callback rather than an options value: a function literal, or a value
 * whose type is a function. Node's overloads disambiguate the same way —
 * a RequestOptions value is not callable. */
function isResponseCallback(lowerer: Lowerer, node: ts.Expression): boolean {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return true;
  const type = lowerer.typeOf(node);
  // An untyped value stays on the callback side: Node decides
  // `typeof options === 'function'` at run time, and the two-argument URL
  // call has always taken an untyped callback (`http.get(url, cb)` with
  // `cb: any`). The options form needs a value the lowering can hand to
  // the merge, which an untyped value is not.
  if ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return true;
  // A callable value is the callback (a function-typed variable, or a union
  // whose callable arm the checker widens). Everything else the mapper calls
  // a function is one too.
  if (lowerer.checker.getCallSignatures(type).length > 0) return true;
  const t = lowerer.mapTypeOf(type);
  // An OBJECT-SHAPED value is the options record: `RequestOptions` maps to
  // the checked-dynamic value, which the URL-form merge reads. A value with
  // no lowering type keeps the callback path it had.
  return t === null || t.kind === "func";
}

/** The options value of request(url, options[, cb]) as the checked-dynamic
 * record the runtime merges under the URL's fields: an object literal (the
 * merge reads it at run time, the same walk the options form's non-literal
 * path takes), or a value that converts to a dyn record. */
function lowerUrlFormOptions(lowerer: Lowerer, node: ts.Expression): IrExpr {
  if (ts.isObjectLiteralExpression(node)) return lowerDynObjectLiteral(lowerer, node);
  const t = lowerer.mapTypeOf(lowerer.typeOf(node));
  // `request(url, undefined, cb)`: Node's spread contributes no member, so
  // the URL's fields stand alone. The argument is still evaluated: an
  // expression with effects there runs, and its throw propagates, before
  // the request is built.
  if (t && (t.kind === "void" || t.kind === "undefinedT" || t.kind === "nullT")) {
    const loc = locOf(node);
    const value = lowerer.lowerExpr(node);
    if (value.kind === "unitLit") return dynUndefinedExpr(loc);
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: value, loc }],
      result: dynUndefinedExpr(loc),
      type: DYN,
      loc,
    };
  }
  if (t && (t.kind === "dyn" || (t.kind === "record" && lowerer.dynConvertible(t)))) {
    return lowerer.coerceToExpected(lowerer.lowerExpr(node), DYN);
  }
  lowerer.noLowering(
    `the options of a URL-form request of '${t === null ? "unknown" : lowerer.fmt(t)}' values`,
    node,
    "pass an object literal or a Record value as the options",
  );
}

/** http.request(options[, cb]) / http.get(options[, cb]) — the client.
 * The options argument must be an OBJECT LITERAL; the lowered keys are
 * hostname/host, port, path, method, timeout, and headers (a nested
 * object literal with string values, or any Record whose values are
 * strings / `string | undefined` — the env.pairs shape). Every other key
 * fences by name. The callback registers as once('response'); get() is
 * request() plus the eager end(). A URL-STRING first argument takes the
 * requestUrl row instead (both schemes; see below). `secure` is the https
 * spelling: port defaults to 443 and the rejectUnauthorized (boolean)
 * and ca (PEM string/Buffer) options join the lowered set. A
 * HttpClientFnBinding as `secure` is the requestFn-binding mode: whether
 * the dial is TLS is a RUNTIME bool (the binding's condition, re-lowered
 * per use — a pure identifier read), the port default follows it (443 /
 * 80), the https extras stay lowered (the plain arm ignores them at
 * runtime, exactly Node's http.request with TLS options), and the one
 * supported options SPREAD is the conditional `...(c ? {
 * rejectUnauthorized: <bool> } : {})` (either orientation) — the
 * portless isProxyRunning shape. */
function lowerHttpClientCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  member: "request" | "get",
  loc: SrcLoc,
  secure: boolean | HttpClientFnBinding = false,
): IrExpr {
  const binding = typeof secure === "object" ? secure : null;
  const secureish = binding !== null || secure === true;
  /** The binding's secure condition: the declaration-time capture when the
   * condition was not a stable identifier read, otherwise a FRESH lowering
   * of the pure identifier (each use is its own IR). */
  const secureExpr = (): IrExpr => {
    const b = binding!;
    const c =
      b.secureStorage !== undefined
        ? httpClientSecureRef(lowerer, b, expr, loc)
        : lowerer.lowerCondition(b.cond);
    return b.trueSecure ? c : { kind: "unary", op: "!", operand: c, type: BOOL, loc };
  };
  const args = expr.arguments.nodes;
  if (args.length < 1 || args.length > 3) {
    lowerer.noLowering(
      `${member} with ${args.length} arguments`,
      expr,
      `the supported forms are ${member}(options[, callback]) and ${member}(url, options[, callback])`,
    );
  }
  const optsNode = args[0]!;
  const optsType = lowerer.mapTypeOf(lowerer.typeOf(optsNode));
  /** The URL-string / URL-object target of the (url[, options][, cb]) forms. */
  const urlTarget =
    !ts.isObjectLiteralExpression(optsNode) &&
    (optsType?.kind === "string" || optsType?.kind === "url");
  if (args.length === 3 && !(urlTarget && binding === null)) {
    // Only the URL form has a middle options argument: (url, options, cb).
    lowerer.noLowering(
      `${member} with 3 arguments`,
      expr,
      `the supported forms are ${member}(options[, callback]) and ${member}(url, options[, callback])`,
    );
  }
  const runtimeOptions = runtimeRequestOptions(lowerer, optsNode, secureish);
  if (runtimeOptions !== null) {
    // The options record is read at run time (the ClientRequest
    // constructor's walk in the runtime): a RequestOptions variable, or a
    // literal that spreads one or sets socketPath. A binding's secure bool
    // travels with the walk so the dial follows the same runtime choice.
    const autoEnd = boolLit(member === "get", loc);
    const secureDyn = secure === true;
    const call = (cb: IrExpr | null): IrExpr => {
      if (binding !== null) {
        const secureArg = secureExpr();
        return {
          kind: "libCall",
          fn: cb === null ? "https.requestFnDyn" : "https.requestFnDynCb",
          args:
            cb === null
              ? [secureArg, runtimeOptions, autoEnd]
              : [secureArg, runtimeOptions, autoEnd, cb],
          type: HTTPCLIENTREQ_T,
          loc,
        };
      }
      if (cb === null) {
        return {
          kind: "libCall",
          fn: secureDyn ? "https.requestDyn" : "http.requestDyn",
          args: [runtimeOptions, autoEnd],
          type: HTTPCLIENTREQ_T,
          loc,
        };
      }
      return {
        kind: "libCall",
        fn: secureDyn ? "https.requestDynCb" : "http.requestDynCb",
        args: [runtimeOptions, autoEnd, cb],
        type: HTTPCLIENTREQ_T,
        loc,
      };
    };
    if (args.length === 1) return call(null);
    const { cb } = lowerCallbackArg(
      lowerer,
      args[1]!,
      "response callbacks",
      1,
      (p) => p.kind === "httpReq",
      "use (res) or ()",
      [HTTPREQ_T],
    );
    return call(cb);
  }
  if (!ts.isObjectLiteralExpression(optsNode)) {
    const t = optsType;
    if ((t?.kind === "string" || t?.kind === "url") && binding === null) {
      // The URL-string form — http.get(`http://127.0.0.1:${port}/x`[, cb])
      // and its https spelling: the runtime parses through the WHATWG unit
      // and dials; unparsable inputs and a scheme that is not the calling
      // module's throw catchably (may-throw seed). No options means Node's
      // defaults, which for https is verification against the default
      // trust anchors. The requestFn binding has no URL row — whether the
      // dial is TLS is only known at runtime there, and the two schemes
      // reject each other's URLs.
      // A URL OBJECT is its href through the same parse — Node's own
      // reading of the argument, and the serialization round-trips.
      const url: IrExpr =
        t.kind === "url"
          ? {
              kind: "libCall",
              fn: "url.href",
              args: [lowerer.lowerExpr(optsNode)],
              type: STRING,
              loc,
            }
          : lowerer.lowerExprExpecting(optsNode, STRING);
      const methodLit: IrExpr = { kind: "strLit", value: "GET", type: STRING, loc };
      const autoEnd = boolLit(member === "get", loc);
      const isTls = secure === true;
      // The options-carrying forms: (url, options[, cb]). Node's merge
      // puts the URL's fields under the options' — `{...urlToHttpOptions(
      // new URL(url)), ...options}` — which the runtime does once, so the
      // options value travels as a checked-dynamic record (a literal
      // included: the merge reads it at run time, like Node).
      let urlOpts: ts.Expression | null = null;
      let cbNode: ts.Expression | null = null;
      if (args.length === 3) {
        urlOpts = args[1]!;
        cbNode = args[2]!;
      } else if (args.length === 2) {
        if (isResponseCallback(lowerer, args[1]!)) cbNode = args[1]!;
        else urlOpts = args[1]!;
      }
      if (urlOpts !== null) {
        const dynOpts = lowerUrlFormOptions(lowerer, urlOpts);
        if (cbNode === null) {
          const fn = isTls ? ("https.requestUrlDyn" as const) : ("http.requestUrlDyn" as const);
          return {
            kind: "libCall",
            fn,
            args: [url, dynOpts, autoEnd],
            type: HTTPCLIENTREQ_T,
            loc,
          };
        }
        const { cb } = lowerCallbackArg(
          lowerer,
          cbNode,
          "response callbacks",
          1,
          (p) => p.kind === "httpReq",
          "use (res) or ()",
          [HTTPREQ_T],
        );
        const fn = isTls ? ("https.requestUrlDynCb" as const) : ("http.requestUrlDynCb" as const);
        return {
          kind: "libCall",
          fn,
          args: [url, dynOpts, autoEnd, cb],
          type: HTTPCLIENTREQ_T,
          loc,
        };
      }
      if (args.length === 1) {
        const fn = isTls ? ("https.requestUrl" as const) : ("http.requestUrl" as const);
        return { kind: "libCall", fn, args: [url, methodLit, autoEnd], type: HTTPCLIENTREQ_T, loc };
      }
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "response callbacks",
        1,
        (p) => p.kind === "httpReq",
        "use (res) or ()",
        [HTTPREQ_T],
      );
      const fn = isTls ? ("https.requestUrlCb" as const) : ("http.requestUrlCb" as const);
      return {
        kind: "libCall",
        fn,
        args: [url, methodLit, autoEnd, cb],
        type: HTTPCLIENTREQ_T,
        loc,
      };
    }
    lowerer.noLowering(
      t?.kind === "string"
        ? `a URL-string first argument through a request-function binding`
        : `${member} with a non-literal options argument`,
      optsNode,
      t?.kind === "string"
        ? // Only the binding mode reaches here now: the scheme would have to
          // agree with a dial chosen at runtime.
          "call http.request / https.request directly for the URL-string form, or pass the options as an object literal"
        : "pass the options as an object literal: { hostname, port, path, method, timeout?, headers? }",
    );
  }
  let host: IrExpr | null = null;
  let port: IrExpr | null = null;
  let path: IrExpr | null = null;
  let method: IrExpr | null = null;
  let timeout: IrExpr | null = null;
  let headers: IrExpr | null = null;
  let reject: IrExpr | null = null;
  let ca: IrExpr | null = null;
  let connCb: IrExpr | null = null;
  /** agent: false — the throwaway agent: `false` in the agent slot, or
   * (dialer and binding forms) Connection: close in the request head. */
  let agentClose: ts.Node | null = null;
  /** agent: <Agent value> — the requestAgent rows thread the handle. */
  let agentVal: IrExpr | null = null;
  /** signal: an AbortSignal (checked at runtime) that destroys the request. */
  let signal: IrExpr | null = null;
  /** servername: the TLS name for SNI and certificate verification. */
  let servername: IrExpr | null = null;
  /** maxHeaderSize: the response head's size bound. */
  let maxHeaderSize: IrExpr | null = null;
  /** protocol: the scheme the request claims. It dials nothing; Node
   * compares it against the agent's (the module's when there is no agent
   * value) and throws ERR_INVALID_PROTOCOL on a mismatch, so the check is
   * a runtime call before the request is built. */
  let protocol: IrExpr | null = null;
  for (const prop of optsNode.properties.nodes) {
    // Shorthand entries ({ port } for { port: port }) are the natural
    // spelling at these call sites — the shorthand's VALUE lowering
    // resolves the local binding (lowerShorthandValue), not the property
    // symbol.
    // The conditional-spread idiom `...(c ? { rejectUnauthorized: <bool>
    // } : {})` (either orientation) — the portless isProxyRunning shape:
    // the option applies exactly when c holds, and Node's default (true,
    // verify) is what the empty arm leaves in place, so the value lowers
    // as one ternary over c. Only the https-capable modes accept it (the
    // plain client has no TLS layer to configure).
    if (ts.isSpreadAssignment(prop)) {
      const cs = conditionalSpreadOf(prop.expression);
      if (
        cs !== null &&
        cs !== "unsupported" &&
        cs.props.length === 1 &&
        cs.props[0]!.name.text === "rejectUnauthorized" &&
        ts.isPropertyAssignment(cs.props[0]!) &&
        secureish
      ) {
        const cond = lowerer.lowerCondition(cs.cond);
        const v = lowerer.lowerExpr((cs.props[0] as ts.PropertyAssignment).initializer);
        if (v.type.kind !== "bool") {
          lowerer.noLowering(
            `a ${member} 'rejectUnauthorized' option of '${lowerer.fmt(v.type)}' values`,
            cs.props[0]!,
            "the option value must be a boolean",
          );
        }
        const dflt = boolLit(true, loc); /* Node's default: verify */
        reject = {
          kind: "ternary",
          cond,
          then: cs.whenTrue ? v : dflt,
          else_: cs.whenTrue ? dflt : v,
          type: BOOL,
          loc,
        };
        continue;
      }
      lowerer.noLowering(
        `${member} with this options spread`,
        prop,
        secureish
          ? "the one supported spread is the conditional `...(c ? { rejectUnauthorized: <bool> } : {})` (either orientation) — write other members inline"
          : "spreads have no lowering here — write each option inline",
      );
    }
    let initializer: ts.Expression | null;
    if (
      ts.isPropertyAssignment(prop) &&
      (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
    ) {
      initializer = prop.initializer;
    } else if (ts.isShorthandPropertyAssignment(prop)) {
      initializer = null;
    } else {
      lowerer.noLowering(
        `${member} options with computed keys`,
        prop,
        "each option must be a plain `name: value` (or shorthand) entry with a literal key",
      );
    }
    const key = (prop.name as ts.Identifier | ts.StringLiteral).text;
    const lowerVal = (want: "string" | "f64"): IrExpr => {
      const v =
        initializer !== null
          ? lowerer.lowerExpr(initializer)
          : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
      // A checked-dynamic value (an untyped JS binding carrying the
      // port/path through a helper): dynCheck validates it into the
      // option's type — a mismatch is the catchable path-annotated
      // TypeError, the boundary's stance.
      if (v.type.kind === "dyn") {
        return {
          kind: "dynCheck",
          value: v,
          type: want === "string" ? STRING : F64,
          loc: locOf(prop),
        };
      }
      if (v.type.kind !== want) {
        lowerer.noLowering(
          `a ${member} '${key}' option of '${lowerer.fmt(v.type)}' values`,
          prop,
          want === "string"
            ? "the option value must be a string"
            : "the option value must be a number",
        );
      }
      return v;
    };
    switch (key) {
      case "hostname":
      case "host":
        host = lowerVal("string");
        break;
      case "port":
        port = lowerVal("f64");
        break;
      case "path":
        path = lowerVal("string");
        break;
      case "method":
        method = lowerVal("string");
        break;
      case "timeout":
        timeout = lowerVal("f64");
        break;
      case "maxHeaderSize":
        maxHeaderSize = lowerVal("f64");
        break;
      case "servername":
        if (binding !== null) {
          lowerer.noLowering(
            `${member} option 'servername' through a module-function binding`,
            prop,
            "call https.request directly when passing servername",
          );
        }
        if (!secureish) {
          lowerer.noLowering(
            `${member} option 'servername'`,
            prop,
            "servername is an https.request option — the plain http client has no TLS layer",
          );
        }
        servername = lowerVal("string");
        break;
      case "signal": {
        const v =
          initializer !== null
            ? lowerer.lowerExpr(initializer)
            : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
        signal = lowerer.coerceToExpected(v, DYN);
        break;
      }
      case "headers": {
        // A shorthand `{ headers }` is the same option as `headers:
        // headers` — the entry's value, not the property symbol, is what
        // carries the record (lowerShorthandValue resolves it).
        const v =
          initializer !== null
            ? lowerClientHeadersOption(lowerer, initializer, true)
            : lowerClientHeadersValue(
                lowerer,
                lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment),
                prop,
                true,
              );
        headers = v;
        break;
      }
      case "protocol": {
        // Node's ClientRequest compares the declared scheme against the
        // agent's and throws ERR_INVALID_PROTOCOL before it dials; a
        // truthy non-matching value is the error, a falsy one means "the
        // agent's". The runtime check carries that comparison (any value
        // coerces, as Node's message does).
        const v =
          initializer !== null
            ? lowerer.lowerExpr(initializer)
            : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
        if (v.type.kind !== "string" && v.type.kind !== "dyn") {
          lowerer.noLowering(
            `a ${member} 'protocol' option of '${lowerer.fmt(v.type)}' values`,
            prop,
            "the option value must be a string ('http:' or 'https:')",
          );
        }
        protocol = v;
        break;
      }
      case "createConnection": {
        // The caller's own dialer: a `() => net.Socket` closure the
        // runtime invokes once, synchronously (the proxy's loopback
        // dial). https keeps the fence — the TLS client owns its socket —
        // and the binding mode inherits it (its https arm would).
        if (secureish) {
          lowerer.noLowering(
            `${member} with a createConnection option`,
            prop,
            "the https client dials its own TLS socket — pass hostname/port",
          );
        }
        if (initializer === null) {
          lowerer.noLowering(
            `${member} with a shorthand createConnection option`,
            prop,
            "spell it out: createConnection: theDialer",
          );
        }
        const v = lowerer.lowerExpr(initializer);
        if (
          v.type.kind !== "func" ||
          v.type.params.length !== 0 ||
          v.type.ret.kind !== "netSocket"
        ) {
          lowerer.noLowering(
            `a ${member} 'createConnection' option of '${lowerer.fmt(v.type)}' values`,
            prop,
            "the dialer is () => net.Socket — no arguments, returning the socket to use",
          );
        }
        connCb = v;
        break;
      }
      case "rejectUnauthorized": {
        if (!secureish) {
          lowerer.noLowering(
            `${member} option 'rejectUnauthorized'`,
            prop,
            "rejectUnauthorized is an https.request option — the plain http client has no TLS layer",
          );
        }
        const v =
          initializer !== null
            ? lowerer.lowerExpr(initializer)
            : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
        if (v.type.kind !== "bool") {
          lowerer.noLowering(
            `a ${member} 'rejectUnauthorized' option of '${lowerer.fmt(v.type)}' values`,
            prop,
            "the option value must be a boolean",
          );
        }
        reject = v;
        break;
      }
      case "ca": {
        if (!secureish) {
          lowerer.noLowering(
            `${member} option 'ca'`,
            prop,
            "ca is an https.request option — the plain http client has no TLS layer",
          );
        }
        const v =
          initializer !== null
            ? lowerer.lowerExpr(initializer)
            : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
        if (v.type.kind !== "string" && !(v.type.kind === "bytes" && v.type.elem === "u8")) {
          lowerer.noLowering(
            `a ${member} 'ca' option of '${lowerer.fmt(v.type)}' values`,
            prop,
            "the ca is a PEM string or Buffer here",
          );
        }
        ca = v;
        break;
      }
      case "agent": {
        // Node's agent option. `false` asks for a one-shot dial through a
        // throwaway Agent — exactly the compiled client's connection
        // model, so it LOWERS (as the `false` agent value below). null/undefined
        // pick the default agent, whose keep-alive request header the
        // compiled client already sends (socket REUSE stays the
        // documented divergence either way). An Agent VALUE (the lowered
        // `new http.Agent(...)` handle — a checked-dynamic value) threads
        // through the requestAgent rows: getName-keyed maxSockets
        // accounting over one-dial-per-request connections; a runtime
        // non-Agent value is Node's ERR_INVALID_ARG_TYPE.
        const e = initializer !== null ? withoutParenthesesAssertions(initializer) : null;
        if (e !== null && e.kind === ts.SyntaxKind.FalseKeyword) {
          agentClose = prop;
          break;
        }
        if (
          e !== null &&
          (e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined"))
        ) {
          break; // the default agent: what the agent-free call compiles
        }
        const v =
          initializer !== null
            ? lowerer.lowerExpr(initializer)
            : lowerer.lowerShorthandValue(prop as ts.ShorthandPropertyAssignment);
        if (v.type.kind !== "dyn") {
          lowerer.noLowering(
            `a ${member} 'agent' option of '${lowerer.fmt(v.type)}' values`,
            prop,
            "the agent is the checked-dynamic Agent handle new http.Agent(...) answers " +
              "(or false / null / undefined)",
          );
        }
        agentVal = v;
        break;
      }
      default:
        fenceOrDropOptionKey(
          lowerer,
          prop,
          key,
          member,
          secureish ? HTTPS_CLIENT_DOCUMENTED_OPTIONS : HTTP_CLIENT_DOCUMENTED_OPTIONS,
          secureish
            ? "hostname/host, port, path, method, timeout, headers, agent, signal, maxHeaderSize, protocol, rejectUnauthorized, ca, and servername are the supported options"
            : "hostname/host, port, path, method, timeout, headers, agent, signal, maxHeaderSize, and protocol are the supported options",
        );
    }
  }
  if (agentClose !== null && connCb === null && binding === null) {
    // agent: false is Node's throwaway Agent: the request does not go
    // through the global agent, its head asks the server to close AFTER
    // Host (where _storeHeader writes the field), and its own headers do
    // not list a Connection field. The runtime's agent slot takes `false`
    // for exactly that, so the literal passes it; the headers option may
    // be any record. The dialer and function-binding forms have no agent
    // slot and keep the header below.
    agentVal = { kind: "dynFrom", value: boolLit(false, loc), type: DYN, loc };
    agentClose = null;
  }
  /** A literal request carrying both a protocol option and an Agent VALUE
   * evaluates the agent expression once, into a hidden local: the protocol
   * check and the request then read the same object, as Node's options
   * object does. */
  let agentInit: IrExpr | null = null;
  let agentLocalId: string | null = null;
  if (protocol !== null && agentVal !== null) {
    const agentLocal = lowerer.declareHiddenLocal("%requestAgent", DYN);
    agentLocalId = agentLocal.id;
    agentInit = agentVal;
    agentVal = varRef(agentLocal.id, DYN, loc);
  }
  if (agentClose !== null) {
    // agent: false with a dialer or through a function binding, which
    // have no agent slot: Node sends `Connection: close` and tears the
    // socket down with the response — the compiled client already closes,
    // so the header is the whole lowering. A user-set connection header
    // wins, Node's rule; a non-literal headers record cannot be checked
    // for one, so the combo fences instead of double-sending.

    if (headers === null) {
      headers = {
        kind: "arrayLit",
        elems: [strLit("Connection", loc), strLit("close", loc)],
        type: arrayOf(STRING),
        loc,
      };
    } else if (headers.kind === "arrayLit") {
      const hasConnection = headers.elems.some(
        (el, i) => i % 2 === 0 && el.kind === "strLit" && el.value.toLowerCase() === "connection",
      );
      if (!hasConnection) {
        headers = {
          ...headers,
          elems: [...headers.elems, strLit("Connection", loc), strLit("close", loc)],
        };
      }
    } else {
      lowerer.noLowering(
        `${member} with agent: false and a non-literal headers record`,
        agentClose,
        "agent: false lowers by injecting Connection: close into a LITERAL headers object — " +
          'add connection: "close" to the record instead, or write the headers inline',
      );
    }
  }

  if (connCb !== null && (host !== null || port !== null)) {
    // Node would use host/port only for the Host header once a dialer
    // exists — a partial use with no warning; set headers.host instead.
    lowerer.noLowering(
      `${member} mixing createConnection with hostname/host/port`,
      optsNode,
      "the dialer supplies the socket — set the Host header via headers: { host: ... } instead",
    );
  }
  if (agentVal !== null && connCb !== null) {
    lowerer.noLowering(
      `${member} mixing an agent value with createConnection`,
      optsNode,
      "both own the dial — pass one or the other",
    );
  }
  if (agentVal !== null && binding !== null) {
    lowerer.noLowering(
      `${member} through a module-function binding with an agent value`,
      optsNode,
      "call http.request/https.request directly when passing an Agent",
    );
  }
  host ??= strLit("localhost", loc);
  // The binding mode's default port follows the runtime dial: 443 on the
  // TLS arm, 80 on the plain one — exactly each client's own default.
  // With an AGENT the sentinel -1 says "no port option": the runtime
  // consults the agent's (settable) defaultPort first, Node's merge.
  port ??=
    binding !== null
      ? {
          kind: "ternary",
          cond: secureExpr(),
          then: numLit(443, loc),
          else_: numLit(80, loc),
          type: F64,
          loc,
        }
      : agentVal !== null
        ? numLit(-1, loc)
        : numLit(secure === true ? 443 : 80, loc);
  path ??= strLit("/", loc);
  method ??= strLit("GET", loc);
  timeout ??= numLit(0, loc);
  headers ??= { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc };
  const autoEnd = boolLit(member === "get", loc);
  // options.signal is checked first: Node's constructor rejects a value
  // that is not an AbortSignal before it dials. servername is stored just
  // before construction (it selects the TLS name and which pooled sockets
  // the request may reuse); maxHeaderSize and the signal then apply to the
  // built request (an already aborted signal destroys it at once, like
  // Node's constructor).
  const withSignal = (request: IrExpr): IrExpr => {
    if (signal === null && servername === null && maxHeaderSize === null && protocol === null)
      return request;
    const local = lowerer.declareHiddenLocal("%requestOptions", HTTPCLIENTREQ_T);
    const ref = (): IrExpr => varRef(local.id, HTTPCLIENTREQ_T, loc);
    const steps: IrStmt[] = [];
    if (agentInit !== null && agentLocalId !== null) {
      steps.push({ kind: "varDecl", localId: agentLocalId, init: agentInit, loc });
    }
    let signalRef: (() => IrExpr) | null = null;
    if (signal !== null) {
      const signalLocal = lowerer.declareHiddenLocal("%requestSignal", DYN);
      signalRef = () => varRef(signalLocal.id, DYN, loc);
      steps.push({ kind: "varDecl", localId: signalLocal.id, init: signal, loc });
      steps.push({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "http.clientSignalCheck",
          args: [signalRef()],
          type: VOID,
          loc,
        },
        loc,
      });
    }
    if (protocol !== null) {
      // Node's constructor order: the signal's type, then the agent's
      // scheme against the declared protocol, then the request itself.
      // An Agent VALUE is the agent whose protocol counts; without one,
      // the calling module's (or the binding's, at run time).
      const secureArg: IrExpr = binding !== null ? secureExpr() : boolLit(secure === true, loc);
      // The runtime compares the coerced value, as Node's message does.
      const protocolArg = lowerer.coerceToExpected(protocol, DYN);
      steps.push({
        kind: "exprStmt",
        expr:
          agentVal !== null
            ? {
                kind: "libCall",
                fn: "http.clientProtocolCheckAgent",
                args: [protocolArg, secureArg, agentVal],
                type: VOID,
                loc,
              }
            : {
                kind: "libCall",
                fn: "http.clientProtocolCheck",
                args: [protocolArg, secureArg],
                type: VOID,
                loc,
              },
        loc,
      });
    }
    if (servername !== null) {
      steps.push({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "https.nextServername",
          args: [servername],
          type: VOID,
          loc,
        },
        loc,
      });
    }
    steps.push({ kind: "varDecl", localId: local.id, init: request, loc });
    if (maxHeaderSize !== null) {
      steps.push({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "http.clientMaxHeaderSize",
          args: [ref(), maxHeaderSize],
          type: VOID,
          loc,
        },
        loc,
      });
    }
    if (signalRef !== null) {
      steps.push({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "http.clientSignal",
          args: [ref(), signalRef()],
          type: VOID,
          loc,
        },
        loc,
      });
    }
    return { kind: "seqExpr", stmts: steps, result: ref(), type: HTTPCLIENTREQ_T, loc };
  };
  if (connCb !== null) {
    const base = [connCb, path, method, timeout, headers, autoEnd];
    if (args.length === 1) {
      return withSignal({
        kind: "libCall",
        fn: "http.requestConn",
        args: base,
        type: HTTPCLIENTREQ_T,
        loc,
      });
    }
    const { cb } = lowerCallbackArg(
      lowerer,
      args[1]!,
      "response callbacks",
      1,
      (p) => p.kind === "httpReq",
      "use (res) or ()",
      [HTTPREQ_T],
    );
    return withSignal({
      kind: "libCall",
      fn: "http.requestConnCb",
      args: [...base, cb],
      type: HTTPCLIENTREQ_T,
      loc,
    });
  }
  const base = [host, port, path, method, timeout, headers, autoEnd];
  if (secureish) {
    reject ??= boolLit(true, loc); /* Node's default: verify */
    ca ??= strLit("", loc); /* none: /etc/ssl/cert.pem stands in for Node's roots */
    base.push(reject, ca);
  }
  if (agentVal !== null) base.push(agentVal);
  if (binding !== null) base.unshift(secureExpr());
  if (args.length === 1) {
    const fn: IrLibFn =
      binding !== null
        ? "https.requestFn"
        : secure === true
          ? agentVal !== null
            ? "https.requestAgent"
            : "https.request"
          : agentVal !== null
            ? "http.requestAgent"
            : "http.request";
    return withSignal({ kind: "libCall", fn, args: base, type: HTTPCLIENTREQ_T, loc });
  }
  const { cb } = lowerCallbackArg(
    lowerer,
    args[1]!,
    "response callbacks",
    1,
    (p) => p.kind === "httpReq",
    "use (res) or ()",
    [HTTPREQ_T],
  );
  const fn: IrLibFn =
    binding !== null
      ? "https.requestFnCb"
      : secure === true
        ? agentVal !== null
          ? "https.requestAgentCb"
          : "https.requestCb"
        : agentVal !== null
          ? "http.requestAgentCb"
          : "http.requestCb";
  return withSignal({ kind: "libCall", fn, args: [...base, cb], type: HTTPCLIENTREQ_T, loc });
}

/** The headers option of http.request: an object literal with literal
 * keys and string values packs into the flat [k0, v0, k1, v1, ...] pairs
 * array directly; any other expression must be a Record whose values are
 * strings (or `string | undefined` — absent entries drop, the env-option
 * rule), flattened by the interned env.pairs helper. */
function lowerClientHeadersOption(
  lowerer: Lowerer,
  node: ts.Expression,
  markArrays = false,
  sensitiveOut: { value: IrExpr | null } | null = null,
): IrExpr {
  const loc = locOf(node);
  if (ts.isObjectLiteralExpression(node)) {
    const entries: { key: string; value: IrExpr; blame: ts.Expression }[] = [];
    const sensitiveAt = new Map<number, IrExpr[]>();
    for (const prop of node.properties.nodes) {
      if (sensitiveOut !== null) {
        const sensitiveEntry = h2SensitiveEntry(lowerer, prop);
        if (sensitiveEntry !== null) {
          const empty =
            ts.isArrayLiteralExpression(sensitiveEntry.value) &&
            sensitiveEntry.value.elements.nodes.length === 0;
          const list = empty ? h2EmptySensitiveArg(loc) : lowerer.lowerExpr(sensitiveEntry.value);
          if (list.type.kind !== "array" || list.type.elem.kind !== "string") {
            lowerer.noLowering(
              `a [http2.sensitiveHeaders] value of '${lowerer.fmt(list.type)}'`,
              sensitiveEntry.value,
              "pass an array of header names (string[])",
            );
          }
          const key = lowerer.lowerExpr(sensitiveEntry.key);
          const pending = sensitiveAt.get(entries.length);
          const init: IrExpr = {
            kind: "seqExpr",
            stmts: [{ kind: "exprStmt", expr: key, loc }],
            result: list,
            type: list.type,
            loc,
          };
          if (pending === undefined) sensitiveAt.set(entries.length, [init]);
          else pending.push(init);
          continue;
        }
      }
      const key = ts.isPropertyAssignment(prop) ? staticHeaderKeyOf(lowerer, prop) : null;
      if (!ts.isPropertyAssignment(prop) || key === null) {
        lowerer.noLowering(
          "request headers with dynamic keys, spreads, or shorthand entries",
          prop,
          "each header must be a `name: value` entry whose key is a literal (or a string-literal-typed const: [PORTLESS_HEADER])",
        );
      }
      /* A NUL in the name is Node's ERR_INVALID_HTTP_TOKEN, raised by the
       * call the header belongs to; the runtime checks names per entry, in
       * property order, as Node does. The marked request-header pairs array
       * cannot carry such a name as a pair name (a leading NUL is its array
       * marker), so the statement path below sends it as a sentinel VALUE
       * instead. */
      const raw = lowerer.lowerExpr(prop.initializer);
      if (
        raw.type.kind === "array" &&
        raw.type.elem.kind !== "string" &&
        raw.type.elem.kind !== "f64"
      ) {
        lowerer.noLowering(
          `request header values of type '${lowerer.fmt(raw.type)}'`,
          prop.initializer,
          "header values are strings, numbers, or arrays of strings or numbers",
        );
      }
      entries.push({ key, value: raw, blame: prop.initializer });
    }
    const elemText = (item: IrExpr): IrExpr =>
      item.type.kind === "f64" ? { kind: "toString", operand: item, type: STRING, loc } : item;
    /* A request header must stay known as an ARRAY even with one element
     * (getHeader(s) answer the array, though the wire has one line); the
     * runtime reads a leading NUL, which no header name may contain, as
     * that marker. Trailers and h2 header records need none. */
    const pairName = (key: string): string => (markArrays ? "\u0000" + key : key);
    /* An empty array is no wire line at all, but a request header set to an
     * array answers [] from getHeader(s): its marked name carries a lone NUL
     * value, which no header value may hold, as the marker for that entry. */
    const emptyArrayPair = (key: string, out: IrExpr[]): void => {
      if (!markArrays) return;
      out.push({ kind: "strLit", value: pairName(key), type: STRING, loc });
      out.push({ kind: "strLit", value: "\u0000", type: STRING, loc });
    };
    /* A request header name carrying a NUL, or an empty one, is Node's
     * ERR_INVALID_HTTP_TOKEN at construction; it travels as a sentinel pair
     * value, because a pair name could read as the array marker (a marked
     * empty name is exactly the sentinel's own name). So the pairs array is
     * built by pushes even when every value is known. */
    const needsNameSentinel = (key: string): boolean => key === "" || key.includes("\u0000");
    const hasNameSentinel = markArrays && entries.some((e) => needsNameSentinel(e.key));
    /* Every value known at compile time packs into the literal pairs array. */
    if (
      sensitiveAt.size === 0 &&
      !hasNameSentinel &&
      entries.every((e) => e.value.type.kind !== "array" || e.value.kind === "arrayLit")
    ) {
      const elems: IrExpr[] = [];
      for (const entry of entries) {
        const raw = entry.value;
        if (raw.type.kind === "array") {
          /* Node's array-valued header: one wire line per element (a cookie
           * array joins with "; "). Expanded into repeated pairs; the runtime
           * merges them back into one array-valued entry. */
          if (raw.kind !== "arrayLit") continue;
          if (raw.elems.length === 0) emptyArrayPair(entry.key, elems);
          for (const item of raw.elems) {
            elems.push({ kind: "strLit", value: pairName(entry.key), type: STRING, loc });
            elems.push(elemText(item));
          }
          continue;
        }
        let value = raw;
        if (value.type.kind === "f64") {
          // Node formats number values via String(n) — the same ToString.
          value = { kind: "toString", operand: value, type: STRING, loc };
        }
        if (value.type.kind !== "string") {
          lowerer.noLowering(
            `request header values of type '${lowerer.fmt(value.type)}'`,
            entry.blame,
            "header values are strings, numbers or literal string/number arrays here",
          );
        }
        elems.push({ kind: "strLit", value: entry.key, type: STRING, loc });
        elems.push(value);
      }
      return { kind: "arrayLit", elems, type: arrayOf(STRING), loc };
    }
    /* An array-valued header whose elements are only known at run time, or
     * an invalid NUL or empty name's sentinel: the pairs array is built by pushes so
     * the elements keep their place in the header order (a property after it
     * still lands after its lines). */
    const pairsT = arrayOf(STRING);
    const out = lowerer.declareHiddenLocal("%httpHeaderPairs", pairsT);
    const outRef = (): IrExpr => ({ kind: "varRef", localId: out.id, type: pairsT, loc });
    const push = (value: IrExpr): IrStmt => ({
      kind: "exprStmt",
      expr: {
        kind: "arrIntrinsic",
        method: "push",
        receiver: outRef(),
        args: [value],
        type: F64,
        loc,
      },
      loc,
    });
    const stmts: IrStmt[] = [
      {
        kind: "varDecl",
        localId: out.id,
        init: { kind: "arrayLit", elems: [], type: pairsT, loc },
        loc,
      },
    ];
    const names =
      sensitiveAt.size !== 0
        ? lowerer.declareHiddenLocal("%httpSensitiveNames", arrayOf(STRING), true)
        : null;
    if (names !== null)
      stmts.push({
        kind: "varDecl",
        localId: names.id,
        init: h2EmptySensitiveArg(loc),
        loc,
      });
    let position = 0;
    for (const entry of entries) {
      if (names !== null) {
        const at = sensitiveAt.get(position);
        if (at !== undefined)
          for (const init of at)
            stmts.push({ kind: "assign", localId: names.id, value: init, loc });
      }
      position++;
      const raw = entry.value;
      if (markArrays && needsNameSentinel(entry.key)) {
        /* The runtime raises Node's ERR_INVALID_HTTP_TOKEN when it checks
         * the entries, in property order, before any header is stored. The
         * rejected name rides as the sentinel pair's VALUE, never as a pair
         * name, so it cannot be read as the array marker. The value still
         * evaluates, as Node evaluates the whole headers object. */
        stmts.push({ kind: "exprStmt", expr: raw, loc });
        stmts.push(
          push({ kind: "strLit", value: "\u0000", type: STRING, loc }),
          push({ kind: "strLit", value: entry.key, type: STRING, loc }),
        );
        continue;
      }
      if (raw.type.kind !== "array") {
        let value = raw;
        if (value.type.kind === "f64") {
          value = { kind: "toString", operand: value, type: STRING, loc };
        }
        if (value.type.kind !== "string") {
          lowerer.noLowering(
            `request header values of type '${lowerer.fmt(value.type)}'`,
            entry.blame,
            "header values are strings, numbers or arrays of strings or numbers",
          );
        }
        stmts.push(push({ kind: "strLit", value: entry.key, type: STRING, loc }), push(value));
        continue;
      }
      const nameLit: IrExpr = { kind: "strLit", value: pairName(entry.key), type: STRING, loc };
      if (raw.kind === "arrayLit") {
        if (raw.elems.length === 0) {
          const pair: IrExpr[] = [];
          emptyArrayPair(entry.key, pair);
          for (const expr of pair) stmts.push(push(expr));
        }
        for (const item of raw.elems) stmts.push(push(nameLit), push(elemText(item)));
        continue;
      }
      const arr = lowerer.declareHiddenLocal("%httpHeaderValues", raw.type);
      const arrRef = (): IrExpr => ({ kind: "varRef", localId: arr.id, type: raw.type, loc });
      const len = lowerer.declareHiddenLocal("%httpHeaderCount", F64);
      const lenRef: IrExpr = { kind: "varRef", localId: len.id, type: F64, loc };
      const lengthOf = (): IrExpr => ({
        kind: "arrIntrinsic",
        method: "length",
        receiver: arrRef(),
        args: [],
        type: F64,
        loc,
      });
      const idx = lowerer.declareHiddenLocal("%httpHeaderIndex", F64, true);
      const idxRef: IrExpr = { kind: "varRef", localId: idx.id, type: F64, loc };
      stmts.push(
        { kind: "varDecl", localId: arr.id, init: raw, loc },
        { kind: "varDecl", localId: len.id, init: lengthOf(), loc },
      );
      /* The empty runtime array answers [] from getHeader(s) though the wire
       * stays empty: its marked name carries the lone NUL value. */
      if (markArrays) {
        stmts.push({
          kind: "if",
          cond: {
            kind: "bin",
            op: "===",
            left: lenRef,
            right: numLit(0, loc),
            type: BOOL,
            loc,
          },
          then: [push(nameLit), push({ kind: "strLit", value: "\u0000", type: STRING, loc })],
          else_: null,
          loc,
        });
      }
      stmts.push(
        { kind: "varDecl", localId: idx.id, init: numLit(0, loc), loc },
        {
          kind: "while",
          cond: { kind: "bin", op: "<", left: idxRef, right: lenRef, type: BOOL, loc },
          body: [
            push(nameLit),
            push(
              raw.type.elem.kind === "string"
                ? {
                    kind: "libCall",
                    /* a hole or a present undefined writes "undefined", as
                     * Node's iteration of the array produces */
                    fn: "http.headerArrayElement",
                    args: [arrRef(), idxRef],
                    type: STRING,
                    loc,
                  }
                : elemText({
                    kind: "arrayGet",
                    arr: arrRef(),
                    index: idxRef,
                    type: raw.type.elem,
                    loc,
                  }),
            ),
            {
              kind: "assign",
              localId: idx.id,
              value: { kind: "bin", op: "+", left: idxRef, right: numLit(1, loc), type: F64, loc },
              loc,
            },
          ],
          loc,
        },
      );
    }
    if (names !== null) {
      const last = sensitiveAt.get(entries.length);
      if (last !== undefined)
        for (const init of last)
          stmts.push({ kind: "assign", localId: names.id, value: init, loc });
    }
    if (sensitiveOut !== null && names !== null)
      sensitiveOut.value = { kind: "varRef", localId: names.id, type: arrayOf(STRING), loc };
    return { kind: "seqExpr", stmts, result: outRef(), type: pairsT, loc };
  }
  return lowerClientHeadersValue(lowerer, lowerer.lowerExpr(node), node, markArrays);
}

/** The non-literal arm: a Record whose values are strings (or
 * `string | undefined`), flattened by the interned env.pairs helper. */
function lowerClientHeadersValue(
  lowerer: Lowerer,
  v: IrExpr,
  blame: ts.Node,
  markArrays = false,
): IrExpr {
  const loc = locOf(blame);
  if (v.type.kind !== "record") {
    lowerer.noLowering(
      `request headers of '${lowerer.fmt(v.type)}' values`,
      blame,
      "pass an object literal or a Record<string, string>",
    );
  }
  const helper = lowerer.envToPairsHelper(v.type.shapeId, loc, markArrays);
  if (helper === null) {
    lowerer.noLowering(
      `request headers of '${lowerer.fmt(v.type)}' values`,
      blame,
      "header values must be strings (or string | undefined)",
    );
  }
  return { kind: "call", callee: helper, args: [v], type: arrayOf(STRING), loc };
}

/** OutgoingMessage.addTrailers accepts an object or a pair-list literal.
 * Flatten the latter in source order; non-literal nested arrays currently
 * fence rather than reaching the C runtime with the wrong wire shape. */
function lowerHttpTrailersOption(lowerer: Lowerer, node: ts.Expression): IrExpr {
  if (!ts.isArrayLiteralExpression(node)) return lowerClientHeadersOption(lowerer, node);
  const loc = locOf(node);
  const flat: IrExpr[] = [];
  for (const entry of node.elements.nodes) {
    if (!ts.isArrayLiteralExpression(entry) || entry.elements.nodes.length !== 2) {
      lowerer.noLowering(
        "addTrailers pair list",
        entry,
        "use an object/Record or literal [name, value] pairs",
      );
    }
    const pair = entry as ts.ArrayLiteralExpression;
    const name = pair.elements.nodes[0]!;
    const value = pair.elements.nodes[1]!;
    if (ts.isSpreadElement(name) || ts.isSpreadElement(value)) {
      lowerer.noLowering(
        "addTrailers pair with spread",
        entry,
        "use direct string name/value expressions",
      );
    }
    flat.push(lowerer.lowerExprExpecting(name, STRING), lowerer.lowerExprExpecting(value, STRING));
  }
  return { kind: "arrayLit", elems: flat, type: arrayOf(STRING), loc };
}

/** A listener whose event hands over several values, written without
 * types: a checked-dynamic callback, or a function whose parameters are
 * all checked-dynamic (a JavaScript source), adapts to the event's tuple
 * through the dynCheck function boundary, as lowerCallbackArg does for the
 * single-payload events. A typed listener passes through to the caller's
 * own shape checks. */
function adaptUntypedListener(
  lowerer: Lowerer,
  cb: IrExpr,
  node: ts.Expression,
  tuple: readonly IrType[],
): IrExpr {
  const loc = locOf(node);
  const toT = funcOf([...tuple], VOID);
  if (cb.type.kind === "dyn") return { kind: "dynCheck", value: cb, type: toT, loc };
  if (
    cb.type.kind === "func" &&
    cb.type.params.length > 0 &&
    cb.type.params.every((param) => param.kind === "dyn") &&
    canBoxFuncIntoDyn(
      cb.type,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  ) {
    const boxed: IrExpr = { kind: "dynFrom", value: cb, type: DYN, loc };
    return { kind: "dynCheck", value: boxed, type: toT, loc };
  }
  return cb;
}

/** Method calls on ClientRequest receivers: write/end/destroy and
 * on/once("response" | "error" | "timeout" | "close"). Null for other
 * receivers. */
function lowerHttpClientMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "httpClientReq") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const name = access.name.text;
  const loc = locOf(call);
  const args = call.arguments.nodes;
  if (name === "setHeaders") {
    if (args.length !== 1)
      lowerer.noLowering(
        `request.setHeaders arguments`,
        call,
        "pass a Map (or a Headers object) of header names to values",
      );
    const receiver = coerceToHandle(lowerer, access.expression, HTTPCLIENTREQ_T);
    const value = lowerer.lowerExpr(args[0]!);
    const headers: IrExpr =
      value.type.kind === "dyn" ? value : { kind: "dynFrom", value, type: DYN, loc };
    // Node's OutgoingMessage form answers the message itself.
    return receiverReturningCall(
      lowerer,
      "http.clientSetHeaders",
      [receiver, headers],
      HTTPCLIENTREQ_T,
      loc,
    );
  }
  if (name === "setHeader" || name === "appendHeader") {
    requireStatementPosition(lowerer, call, `request.${name}(...)`);
    if (args.length !== 2)
      lowerer.noLowering(
        `request.${name} arguments`,
        call,
        "pass a name and a string, number, null or array value",
      );
    const receiver = coerceToHandle(lowerer, access.expression, HTTPCLIENTREQ_T);
    const header = lowerer.lowerExprExpecting(args[0]!, STRING);
    const valueExpr = lowerer.lowerExpr(args[1]!);
    if (
      name === "setHeader" &&
      valueExpr.type.kind === "array" &&
      valueExpr.type.elem.kind === "string"
    ) {
      /* a typed string array crosses in its own entry: a hole or a present
       * undefined reads as the text "undefined" on the way, as Node writes
       * it, instead of trapping in the dynamic conversion */
      return {
        kind: "libCall",
        fn: "http.clientSetHeaderArray",
        args: [receiver, header, valueExpr],
        type: VOID,
        loc,
      };
    }
    const raw = lowerer.coerceToExpected(valueExpr, DYN);
    if (raw.type.kind !== "dyn")
      lowerer.noLowering(
        `request.${name} with a '${lowerer.fmt(raw.type)}' value that cannot cross the header boundary`,
        args[1]!,
        "the value is a string, number, null or an array of those",
      );
    return {
      kind: "libCall",
      fn: name === "setHeader" ? "http.clientSetHeaderDyn" : "http.clientAppendHeaderDyn",
      args: [receiver, header, raw],
      type: VOID,
      loc,
    };
  }
  if (name === "getHeader" || name === "hasHeader" || name === "removeHeader") {
    if (name === "removeHeader")
      requireStatementPosition(lowerer, call, "request.removeHeader(...)");
    if (args.length !== 1)
      lowerer.noLowering(`request.${name} arguments`, call, `pass one header name`);
    const receiver = coerceToHandle(lowerer, access.expression, HTTPCLIENTREQ_T);
    const header = lowerer.lowerExprExpecting(args[0]!, STRING);
    if (name === "getHeader") {
      // The value as set: number, string or string[] (undefined when
      // absent), checked against the declared result type.
      const value: IrExpr = {
        kind: "libCall",
        fn: "http.clientGetHeaderDyn",
        args: [receiver, header],
        type: DYN,
        loc,
      };
      const declared = lowerer.mapTypeOf(lowerer.typeOf(call));
      return declared === null || declared.kind === "dyn"
        ? value
        : lowerer.coerceInto(call, value, declared);
    }
    const fn: IrLibFn = name === "hasHeader" ? "http.clientHasHeader" : "http.clientRemoveHeader";
    const type = name === "hasHeader" ? BOOL : VOID;
    return { kind: "libCall", fn, args: [receiver, header], type, loc };
  }
  if (name === "getHeaderNames" || name === "getRawHeaderNames" || name === "getHeaders") {
    if (args.length !== 0)
      lowerer.noLowering(`request.${name} arguments`, call, `${name}() takes no arguments`);
    const receiver = coerceToHandle(lowerer, access.expression, HTTPCLIENTREQ_T);
    const fn: IrLibFn =
      name === "getHeaderNames"
        ? "http.clientGetHeaderNames"
        : name === "getRawHeaderNames"
          ? "http.clientGetRawHeaderNames"
          : "http.clientGetHeaders";
    return {
      kind: "libCall",
      fn,
      args: [receiver],
      type: name === "getHeaders" ? DYN : arrayOf(STRING),
      loc,
    };
  }
  if (name === "flushHeaders" || name === "cork" || name === "uncork") {
    requireStatementPosition(lowerer, call, `request.${name}()`);
    if (args.length !== 0)
      lowerer.noLowering(`request.${name} with arguments`, call, `${name}() takes no arguments`);
    const receiver = coerceToHandle(lowerer, access.expression, HTTPCLIENTREQ_T);
    const fn: IrLibFn =
      name === "flushHeaders"
        ? "http.clientFlushHeaders"
        : name === "cork"
          ? "http.clientCork"
          : "http.clientUncork";
    return { kind: "libCall", fn, args: [receiver], type: VOID, loc };
  }
  if (name === "setNoDelay") {
    requireStatementPosition(lowerer, call, "request.setNoDelay(...)");
    if (args.length > 1)
      lowerer.noLowering("request.setNoDelay arguments", call, "pass an optional boolean");
    const receiver = coerceToHandle(lowerer, access.expression, HTTPCLIENTREQ_T);
    const enable =
      args.length === 0 ? boolLit(true, loc) : lowerer.lowerExprExpecting(args[0]!, BOOL);
    return {
      kind: "libCall",
      fn: "http.clientSetNoDelay",
      args: [receiver, enable],
      type: VOID,
      loc,
    };
  }
  if (name === "setSocketKeepAlive") {
    requireStatementPosition(lowerer, call, "request.setSocketKeepAlive(...)");
    if (args.length > 2)
      lowerer.noLowering(
        "request.setSocketKeepAlive arguments",
        call,
        "pass an optional boolean and initial delay in milliseconds",
      );
    const receiver = coerceToHandle(lowerer, access.expression, HTTPCLIENTREQ_T);
    const enable =
      args.length === 0 ? boolLit(true, loc) : lowerer.lowerExprExpecting(args[0]!, BOOL);
    const delay = args.length < 2 ? numLit(0, loc) : lowerer.lowerExprExpecting(args[1]!, F64);
    return {
      kind: "libCall",
      fn: "http.clientSetSocketKeepAlive",
      args: [receiver, enable, delay],
      type: VOID,
      loc,
    };
  }
  if (name === "setTimeout") {
    if (args.length < 1 || args.length > 2)
      lowerer.noLowering(
        "request.setTimeout arguments",
        call,
        "pass milliseconds and an optional callback",
      );
    const receiver = coerceToHandle(lowerer, access.expression, HTTPCLIENTREQ_T);
    const ms = lowerer.lowerExprExpecting(args[0]!, F64);
    const cb =
      args.length === 2
        ? lowerCallbackArg(
            lowerer,
            args[1]!,
            "request timeout callbacks",
            0,
            () => false,
            "use ()",
            [],
          ).cb
        : null;
    const fn: IrLibFn = cb === null ? "http.clientSetTimeout" : "http.clientSetTimeoutCb";
    const callArgs = cb === null ? [receiver, ms] : [receiver, ms, cb];
    if (resultIsDiscarded(call)) return { kind: "libCall", fn, args: callArgs, type: VOID, loc };
    return receiverReturningCall(lowerer, fn, callArgs, HTTPCLIENTREQ_T, loc);
  }
  if (name === "addTrailers") {
    requireStatementPosition(lowerer, call, "request.addTrailers(...)");
    if (args.length !== 1)
      lowerer.noLowering(
        "request.addTrailers argument count",
        call,
        "pass one trailer object or pair-list literal",
      );
    const receiver = coerceToHandle(lowerer, access.expression, HTTPCLIENTREQ_T);
    const pairs = lowerHttpTrailersOption(lowerer, args[0]!);
    return {
      kind: "libCall",
      fn: "http.clientAddTrailers",
      args: [receiver, pairs],
      type: VOID,
      loc,
    };
  }
  if (name === "write" || name === "end") {
    // write() answers Node's boolean (the request's buffer is below its
    // high-water mark), so it may stand in an expression; end() still only
    // as a statement.
    if (name === "end") requireStatementPosition(lowerer, call, `request.${name}(...)`);
    const withExtraArgs = lowerWriteEndArgs(
      lowerer,
      name,
      () => lowerer.lowerExpr(access.expression),
      args,
      name === "write" ? "http.clientWriteArgs" : "http.clientEndArgs",
      name === "write" ? BOOL : VOID,
      loc,
    );
    if (withExtraArgs !== null) return withExtraArgs;
    const minArgs = name === "write" ? 1 : 0;
    if (args.length < minArgs || args.length > 1) {
      lowerer.noLowering(
        `${name} with ${args.length} arguments`,
        call,
        name === "write"
          ? "the supported form is write(data)"
          : "the supported forms are end() and end(data)",
      );
    }
    const receiver = lowerer.lowerExpr(access.expression);
    const resultType: IrType = name === "write" ? BOOL : VOID;
    if (args.length === 0) {
      return { kind: "libCall", fn: "http.clientEnd", args: [receiver], type: resultType, loc };
    }
    const data = lowerer.lowerExpr(args[0]!);
    if (data.type.kind === "string") {
      const fn: IrLibFn = name === "write" ? "http.clientWrite" : "http.clientEndStr";
      return { kind: "libCall", fn, args: [receiver, data], type: resultType, loc };
    }
    if (data.type.kind === "dyn") {
      // An untyped JS payload — the net.sockWriteDyn story.
      const fn: IrLibFn = name === "write" ? "http.clientWriteDyn" : "http.clientEndDyn";
      return { kind: "libCall", fn, args: [receiver, data], type: resultType, loc };
    }
    if (data.type.kind === "bytes" && data.type.elem === "u8") {
      const fn: IrLibFn = name === "write" ? "http.clientWriteBytes" : "http.clientEndBytes";
      return { kind: "libCall", fn, args: [receiver, data], type: resultType, loc };
    }
    lowerer.noLowering(
      `${name} of '${lowerer.fmt(data.type)}' data`,
      args[0] ?? call,
      NARROW_DATA_HINT,
    );
  }
  if (name === "pipe") {
    // OutgoingMessage.prototype.pipe overrides Stream's with a shape that
    // takes anything and ignores it: an outgoing message is not readable, so
    // Node evaluates the arguments and then emits ERR_STREAM_CANNOT_PIPE on
    // the request's 'error' list — or throws it at the call when no
    // listener is registered.
    requireStatementPosition(lowerer, call, "request.pipe(...)");
    const receiver = lowerer.lowerExpr(access.expression);
    return pipeWithArguments(
      lowerer,
      "%request.pipe",
      "http.clientPipe",
      receiver,
      args.map((arg) => lowerer.lowerExpr(arg)),
      loc,
    );
  }
  if (name === "destroy" && args.length === 1) {
    // destroy(err): err is the request's 'error' (an Error value here).
    // destroy(undefined) and destroy(null) are destroy(), as in Node.
    requireStatementPosition(lowerer, call, "request.destroy(err)");
    const receiver = lowerer.lowerExpr(access.expression);
    const arg = args[0]!;
    if (
      arg.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(arg) && arg.text === "undefined")
    ) {
      return {
        kind: "libCall",
        fn: "http.clientDestroy",
        args: [receiver],
        type: VOID,
        loc,
      };
    }
    const err = lowerer.lowerExpr(arg);
    if (err.type.kind !== "object") {
      lowerer.noLowering(
        `destroy with a '${lowerer.fmt(err.type)}' argument`,
        args[0]!,
        "pass an Error value, or call destroy() without one",
      );
    }
    return {
      kind: "libCall",
      fn: "http.clientDestroyError",
      args: [receiver, lowerer.coerceToExpected(err, ERROR_T)],
      type: VOID,
      loc,
    };
  }
  if (name === "destroy" || name === "abort") {
    requireStatementPosition(lowerer, call, `request.${name}()`);
    if (args.length !== 0) {
      lowerer.noLowering(
        `${name} with ${args.length} arguments`,
        call,
        `${name}() takes no arguments here`,
      );
    }
    const receiver = lowerer.lowerExpr(access.expression);
    return {
      kind: "libCall",
      fn: name === "destroy" ? "http.clientDestroy" : "http.clientAbort",
      args: [receiver],
      type: VOID,
      loc,
    };
  }
  if ((name === "on" || name === "once" || name === "addListener") && args.length === 2) {
    const once = boolLit(name === "once", loc);
    const evT = lowerer.typeOf(args[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    // Node's on() answers the request: unless the call is an expression
    // statement (a chained .on(...).end(), a concise arrow body), the
    // receiver is bound once and the registration answers it.
    const lowered = lowerer.lowerExpr(access.expression);
    const chained = ts.isExpressionStatement(call.parent)
      ? null
      : lowerer.declareHiddenLocal("%request", lowered.type);
    const receiver: IrExpr = chained === null ? lowered : varRef(chained.id, lowered.type, loc);
    const register = (): IrExpr => {
      if (event === "response") {
        const { cb } = lowerCallbackArg(
          lowerer,
          args[1]!,
          "response listeners",
          1,
          (p) => p.kind === "httpReq",
          "use (res) or ()",
          [HTTPREQ_T],
        );
        return {
          kind: "libCall",
          fn: "http.clientOnResponse",
          args: [receiver, cb, once],
          type: VOID,
          loc,
        };
      }
      if (event === "socket") {
        const { cb } = lowerCallbackArg(
          lowerer,
          args[1]!,
          "socket listeners",
          1,
          (p) => p.kind === "netSocket",
          "use (socket) or ()",
          [NETSOCKET_T],
        );
        return {
          kind: "libCall",
          fn: "http.clientOnSocket",
          args: [receiver, cb, once],
          type: VOID,
          loc,
        };
      }
      if (event === "error") {
        const { cb } = lowerCallbackArg(
          lowerer,
          args[1]!,
          "error listeners",
          1,
          (p) => p.kind === "object" && p.className === "%Error",
          "use (err) or ()",
          [ERROR_T],
        );
        return {
          kind: "libCall",
          fn: "http.clientOnError",
          args: [receiver, cb, once],
          type: VOID,
          loc,
        };
      }
      if (
        event === "timeout" ||
        event === "close" ||
        event === "finish" ||
        event === "abort" ||
        event === "continue" ||
        event === "drain"
      ) {
        const { cb } = lowerCallbackArg(
          lowerer,
          args[1]!,
          `${event} listeners`,
          0,
          () => false,
          "use ()",
          [],
        );
        const fn: IrLibFn =
          event === "timeout"
            ? "http.clientOnTimeout"
            : event === "close"
              ? "http.clientOnClose"
              : event === "abort"
                ? "http.clientOnAbort"
                : event === "continue"
                  ? "http.clientOnContinue"
                  : event === "drain"
                    ? "http.clientOnDrain"
                    : "http.clientOnFinish";
        return { kind: "libCall", fn, args: [receiver, cb, once], type: VOID, loc };
      }
      if (event === "information") {
        // Every 1xx response but 101 (Node's parserOnIncomingClient). The
        // event's argument is an ordinary object, so it crosses as a
        // checked-dynamic value: Node's seven keys, a real `headers` object.
        const { cb } = lowerCallbackArg(
          lowerer,
          args[1]!,
          "information listeners",
          1,
          (p) => p.kind === "dyn",
          "use (info) or ()",
          [DYN],
        );
        return {
          kind: "libCall",
          fn: "http.clientOnInformation",
          args: [receiver, cb, once],
          type: VOID,
          loc,
        };
      }
      if (event === "upgrade" || event === "connect") {
        // The client half of the WebSocket handover: a 101 response fires
        // (res, socket, head) INSTEAD of 'response'; no listener destroys
        // the connection, Node's default. 'connect' is the same handover
        // for the response to a CONNECT request, whatever its status.
        const cb = adaptUntypedListener(lowerer, lowerer.lowerExpr(args[1]!), args[1]!, [
          HTTPREQ_T,
          NETSOCKET_T,
          BYTES_U8,
        ]);
        if (cb.type.kind !== "func" || cb.type.params.length > 3) {
          lowerer.unsupported(
            "SC1090",
            args[1]!,
            `${event} listeners with more than three parameters (use (res, socket, head))`,
          );
        }
        if (cb.type.ret.kind !== "void") {
          lowerer.unsupported(
            "SC1090",
            args[1]!,
            `${event} listeners returning a value (make the callback body a block)`,
          );
        }
        const [p0, p1, p2] = cb.type.params;
        if (
          (p0 !== undefined && p0.kind !== "httpReq") ||
          (p1 !== undefined && p1.kind !== "netSocket") ||
          (p2 !== undefined && !(p2.kind === "bytes" && p2.elem === "u8"))
        ) {
          lowerer.unsupported(
            "SC1090",
            args[1]!,
            `${event} listeners whose parameters are not (res: IncomingMessage, socket: Socket, head: Buffer)`,
          );
        }
        return {
          kind: "libCall",
          fn: event === "upgrade" ? "http.clientOnUpgrade" : "http.clientOnConnect",
          args: [receiver, cb, once],
          type: VOID,
          loc,
        };
      }
      lowerer.noLowering(
        `request.${name}(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
        args[0]!,
        '"response", "socket", "upgrade", "connect", "continue", "information", "error", "timeout", "finish", "abort", and "close" are the supported request events (as literals)',
      );
    };
    const registration = register();
    if (chained === null) return registration;
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: chained.id, init: lowered, loc },
        { kind: "exprStmt", expr: registration, loc },
      ],
      result: varRef(chained.id, lowered.type, loc),
      type: lowered.type,
      loc,
    };
  }
  lowerer.noLowering(
    `ClientRequest.${name}`,
    call,
    "header reads/mutations, write, end, destroy, and on/once of response/error/timeout/close are the supported ClientRequest members",
    lowerer.checker.getSymbolAtLocation(access.name),
  );
}

/** True when `node` is the h2-only stream/session CALL shape —
 * `req.stream.destroy()` / `req.session.m(...)` on an identifier
 * receiver mapped httpReq (the lower-calls streamUndefCall precedent's
 * predicate, shared): on this lowering the member is always undefined,
 * so the CALL always throws — a concise arrow over it (`() =>
 * req.stream.destroy()`) is a throw-only body whose declared return type
 * (ServerHttp2Stream, unmappable) must not decide the lambda's ABI.
 * lambdaSignature consults this and takes void, the `never` stance. */
export function isStreamUndefCallExpr(lowerer: Lowerer, node: ts.Node): boolean {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isPropertyAccessExpression(node.expression.expression) &&
    !node.expression.expression.questionDotToken &&
    !node.expression.questionDotToken &&
    (node.expression.expression.name.text === "stream" ||
      node.expression.expression.name.text === "session") &&
    ts.isIdentifier(node.expression.expression.expression) &&
    lowerer.mapTypeOf(lowerer.typeOf(node.expression.expression.expression))?.kind === "httpReq" &&
    lowerer.isStdlibMember(node.expression.expression)
  );
}

/** `x instanceof net.Socket` over a UNION-typed x with a netSocket arm —
 * the h2 compat 'connect' listener's narrowing (`resOrSocket instanceof
 * net.Socket`): one runtime tag test; tsc's control-flow narrowing types
 * the branches and reads bridge through maybeNarrow's unionNarrow. Null
 * for every other shape (lower-exprs' fences stand). */
export function lowerSocketInstanceOf(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  loc: SrcLoc,
): IrExpr | null {
  const rhs = expr.right;
  const isNetSocketRef =
    (ts.isPropertyAccessExpression(rhs) &&
      rhs.name.text === "Socket" &&
      lowerer.builtinMemberOf(rhs)?.module === "net") ||
    (ts.isIdentifier(rhs) &&
      lowerer.builtinImportOf(rhs)?.module === "net" &&
      lowerer.builtinImportOf(rhs)?.member === "Socket");
  if (!isNetSocketRef) return null;
  const leftT = lowerer.mapTypeOf(lowerer.typeOf(expr.left));
  if (leftT?.kind !== "union") return null;
  const def = lowerer.unions.get(leftT.unionId);
  const tag = def ? def.arms.findIndex((a) => a.kind === "netSocket") : -1;
  if (tag < 0) return null;
  const left = lowerer.lowerExpr(expr.left);
  if (left.type.kind !== "union" || left.type.unionId !== leftT.unionId) return null;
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

/** True when `node` reads `.headers` off an IncomingMessage — the
 * receiver shape of both header-read forms. */
function httpReqFieldCollection(
  lowerer: Lowerer,
  node: ts.Expression,
): "headers" | "trailers" | "headersDistinct" | "trailersDistinct" | null {
  if (
    ts.isPropertyAccessExpression(node) &&
    !node.questionDotToken &&
    (node.name.text === "headers" ||
      node.name.text === "trailers" ||
      node.name.text === "headersDistinct" ||
      node.name.text === "trailersDistinct") &&
    lowerer.mapTypeOf(lowerer.typeOf(node.expression))?.kind === "httpReq" &&
    lowerer.isStdlibMember(node)
  )
    return node.name.text;
  return null;
}

/** `req.headers["x-name"]` — the element twin of the property read below;
 * called from lowerElementAccess (the process.env precedent). Answers the
 * interned `string | undefined` union; names match case-insensitively
 * (the runtime stores them lowercased, like Node). */
export function lowerHttpHeadersElement(
  lowerer: Lowerer,
  expr: ts.ElementAccessExpression,
): IrExpr | null {
  const collection = httpReqFieldCollection(lowerer, expr.expression);
  if (collection === null) return null;
  const recv = (expr.expression as ts.PropertyAccessExpression).expression;
  const key = lowerer.lowerExpr(expr.argumentExpression);
  if (key.type.kind !== "string") {
    lowerer.unsupported(
      "SC1090",
      expr.argumentExpression,
      `indexing req.${collection} with non-string keys`,
    );
  }
  const receiver = lowerer.lowerExpr(recv);
  const list = isSetCookieRead(lowerer, expr, collection, key);
  /* A headers read answers the live member: the string it holds or the
   * string[] a repeated name (or a program's write) stores. */
  const headerLive = collection === "headers" && !list;
  const headerListLive = collection === "headers" && list;
  const type =
    collection.endsWith("Distinct") || list
      ? lowerer.withUndefinedArm(arrayOf(STRING))
      : headerLive
        ? (lowerer.mapTypeOf(lowerer.typeOf(expr)) ?? lowerer.envValueType())
        : lowerer.envValueType();
  if (collection === "headers") {
    if (isJsSourceFile(ts.getSourceFileOfNode(expr))) return null;
    if (receiver.type.kind !== "httpReq")
      lowerer.unsupported(
        "SC1090",
        expr,
        "reading req.headers through a value the lowering cannot type as an IncomingMessage",
      );
    // An assigned headers object replaces the one a per-name read goes
    // through too, as Node's property read answers what was assigned.
    const loc = locOf(expr);
    const recvLocal = lowerer.declareHiddenLocal("%req", HTTPREQ_T);
    const keyLocal = lowerer.declareHiddenLocal("%reqName", STRING);
    const recvRef = (): IrExpr => varRef(recvLocal.id, HTTPREQ_T, loc);
    const keyRef = (): IrExpr => varRef(keyLocal.id, STRING, loc);
    const overrideValue: IrExpr = {
      kind: "dynKeyGet",
      key: keyRef(),
      value: {
        kind: "libCall",
        fn: "http.reqHeadersOverride",
        args: [recvRef()],
        type: DYN,
        loc,
      },
      type: DYN,
      loc,
    };
    /* The set-cookie array a program assigned is the live member: the
     * dynamic view adopts it, so in-place edits are visible. */
    const overrideRead: IrExpr = sharedDynConversion(lowerer, overrideValue, type, loc);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: recvLocal.id, init: receiver, loc },
        { kind: "varDecl", localId: keyLocal.id, init: key, loc },
      ],
      result: {
        kind: "ternary",
        cond: {
          kind: "libCall",
          fn: "http.reqHasHeadersOverride",
          args: [recvRef()],
          type: BOOL,
          loc,
        },
        then: overrideRead,
        else_: headerListLive
          ? sharedDynConversion(
              lowerer,
              {
                kind: "libCall",
                fn: "http.reqHeaderListValue",
                args: [recvRef(), keyRef()],
                type: DYN,
                loc,
              },
              type,
              loc,
            )
          : headerLive
            ? sharedDynConversion(
                lowerer,
                {
                  kind: "libCall",
                  fn: "http.reqHeaderValue",
                  args: [recvRef(), keyRef()],
                  type: DYN,
                  loc,
                },
                type,
                loc,
              )
            : {
                kind: "libCall",
                fn: list ? "http.reqHeaderValues" : "http.reqHeader",
                args: [recvRef(), keyRef()],
                type,
                loc,
              },
        type,
        loc,
      },
      type,
      loc,
    };
  }
  return {
    kind: "libCall",
    fn:
      collection === "trailers"
        ? "http.reqTrailer"
        : collection === "headersDistinct" || list
          ? "http.reqHeaderValues"
          : "http.reqTrailerValues",
    args: [receiver, key],
    type,
    loc: locOf(expr),
  };
}

/** `headers["set-cookie"]` reads Node's array of every Set-Cookie line,
 * the `string[] | undefined` that @types/node's IncomingHttpHeaders
 * declares. A read typed as a string (the bundled declarations type every
 * header as one) is refused, because Node's value is an array. */
function isSetCookieRead(
  lowerer: Lowerer,
  expr: ts.Expression,
  collection: string,
  key: IrExpr,
): boolean {
  if (collection !== "headers" || key.kind !== "strLit" || key.value !== "set-cookie") return false;
  const type = lowerer.mapTypeOf(lowerer.typeOf(expr));
  const array = lowerer.withUndefinedArm(arrayOf(STRING));
  if (type?.kind === "union" && array.kind === "union" && type.unionId === array.unionId)
    return true;
  // The widened IncomingHttpHeaders index signature types this read as
  // `string | string[] | undefined`; @types/node's own set-cookie member is
  // `string[] | undefined`. The string[] arm is what Node stores and what the
  // read answers.
  if (type?.kind === "array" && type.elem.kind === "string") return true;
  if (type?.kind === "union") {
    const def = lowerer.unions.get(type.unionId);
    if (def?.arms.some((a) => a.kind === "array" && a.elem.kind === "string")) return true;
  }
  lowerer.noLowering(
    "reading set-cookie through string-typed headers",
    expr,
    "Node stores set-cookie as an array: read headersDistinct['set-cookie'], or install @types/node, which types headers['set-cookie'] as string[]",
  );
}

/** Method calls on IncomingMessage receivers: on/once("data" | "end").
 * Null for other receivers. */
function lowerHttpReqMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "httpReq") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const name = access.name.text;
  const loc = locOf(call);
  const args = call.arguments.nodes;
  if (name === "setTimeout") {
    requireStatementPosition(lowerer, call, "message.setTimeout(...)");
    if (args.length < 1 || args.length > 2)
      lowerer.noLowering(
        "message.setTimeout arguments",
        call,
        "pass milliseconds and an optional callback",
      );
    const receiver = coerceToHandle(lowerer, access.expression, HTTPREQ_T);
    const ms = lowerer.lowerExprExpecting(args[0]!, F64);
    if (args.length === 1)
      return { kind: "libCall", fn: "http.reqSetTimeout", args: [receiver, ms], type: VOID, loc };
    const { cb } = lowerCallbackArg(
      lowerer,
      args[1]!,
      "message timeout callbacks",
      0,
      () => false,
      "use ()",
      [],
    );
    return {
      kind: "libCall",
      fn: "http.reqSetTimeoutCb",
      args: [receiver, ms, cb],
      type: VOID,
      loc,
    };
  }
  if (name === "destroy" && args.length === 1) {
    // destroy(err): the message reports err to its 'error' listeners on a
    // later sweep, before 'close'; destroy(undefined) and destroy(null) are
    // destroy(), as in Node.
    requireStatementPosition(lowerer, call, "req.destroy(err)");
    const receiver = coerceToHandle(lowerer, access.expression, HTTPREQ_T);
    const arg = args[0]!;
    if (
      arg.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(arg) && arg.text === "undefined")
    ) {
      return { kind: "libCall", fn: "http.reqDestroy", args: [receiver], type: VOID, loc };
    }
    const err = lowerer.lowerExpr(arg);
    if (err.type.kind !== "object") {
      lowerer.noLowering(
        `destroy with a '${lowerer.fmt(err.type)}' argument`,
        args[0]!,
        "pass an Error value, or call destroy() without one",
      );
    }
    return {
      kind: "libCall",
      fn: "http.reqDestroyError",
      args: [receiver, lowerer.coerceToExpected(err, ERROR_T)],
      type: VOID,
      loc,
    };
  }
  if (name === "resume" || name === "pause" || name === "destroy") {
    requireStatementPosition(lowerer, call, `req.${name}()`);
    if (args.length !== 0) {
      lowerer.noLowering(
        `${name} with ${args.length} arguments`,
        call,
        `${name}() takes no arguments here`,
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, HTTPREQ_T);
    const fn: IrLibFn =
      name === "resume" ? "http.reqResume" : name === "pause" ? "http.reqPause" : "http.reqDestroy";
    return { kind: "libCall", fn, args: [receiver], type: VOID, loc };
  }
  if (name === "setEncoding") {
    // setEncoding('utf8') — 'data' delivers strings (the chunk-encoding
    // window); other real encodings throw "not supported yet" at runtime, unknown
    // names throw Node's ERR_UNKNOWN_ENCODING.
    requireStatementPosition(lowerer, call, "req.setEncoding(...)");
    if (args.length !== 1) {
      lowerer.noLowering(
        `setEncoding with ${args.length} arguments`,
        call,
        "the supported form is setEncoding(encoding)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, HTTPREQ_T);
    const enc = lowerer.lowerExprExpecting(args[0]!, STRING);
    return { kind: "libCall", fn: "http.reqSetEncoding", args: [receiver, enc], type: VOID, loc };
  }
  if (name === "pipe") {
    // The proxy legs: req→res (the response body forward), req→clientReq
    // (the request body forward), req→socket (the upgrade-rejection
    // write) — plus socket→socket, which lives on the socket receiver.
    requireStatementPosition(lowerer, call, "req.pipe(...)");
    if (args.length !== 1) {
      lowerer.noLowering(
        `pipe with ${args.length} arguments`,
        call,
        "the supported form is pipe(destination)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, HTTPREQ_T);
    const dst = lowerer.lowerExpr(args[0]!);
    const fn: IrLibFn | null =
      dst.type.kind === "httpRes"
        ? "http.reqPipeRes"
        : dst.type.kind === "httpClientReq"
          ? "http.reqPipeClient"
          : dst.type.kind === "netSocket"
            ? "http.reqPipeSock"
            : null;
    if (fn === null) {
      lowerer.noLowering(
        `pipe into '${lowerer.fmt(dst.type)}' destinations`,
        args[0]!,
        "an IncomingMessage pipes into a ServerResponse, a ClientRequest, or a Socket",
      );
    }
    return { kind: "libCall", fn, args: [receiver, dst], type: VOID, loc };
  }
  if (name === "unpipe") {
    // req.unpipe(dest): the destination leaves the body forward; the
    // request keeps flowing to whatever other consumer remains.
    requireStatementPosition(lowerer, call, "req.unpipe(...)");
    if (args.length !== 1) {
      lowerer.noLowering(
        `unpipe with ${args.length} arguments`,
        call,
        "the supported form is unpipe(destination)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, HTTPREQ_T);
    const dst = lowerer.lowerExpr(args[0]!);
    const fn: IrLibFn | null =
      dst.type.kind === "httpRes"
        ? "http.reqUnpipeRes"
        : dst.type.kind === "httpClientReq"
          ? "http.reqUnpipeClient"
          : dst.type.kind === "netSocket"
            ? "http.reqUnpipeSock"
            : null;
    if (fn === null) {
      lowerer.noLowering(
        `unpipe of '${lowerer.fmt(dst.type)}' destinations`,
        args[0]!,
        "an IncomingMessage unpipes from a ServerResponse, a ClientRequest, or a Socket",
      );
    }
    return { kind: "libCall", fn, args: [receiver, dst], type: VOID, loc };
  }
  if ((name === "off" || name === "removeListener") && args.length === 2) {
    // req.off(event, cb): the LAST listener standing for the same function
    // leaves that event's list, Node's removeListener order.
    requireStatementPosition(lowerer, call, `req.${name}(...)`);
    const evT = lowerer.typeOf(args[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    const kind = event === null ? undefined : REQ_OFF_KINDS[event];
    if (kind === undefined) {
      lowerer.noLowering(
        `req.${name}(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
        args[0]!,
        '"data", "end", "error", "close", and "aborted" are the events off/removeListener removes (as literals)',
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, HTTPREQ_T);
    const listener = lowerer.lowerExpr(args[1]!);
    if (listener.type.kind !== "func") {
      lowerer.unsupported("SC1090", args[1]!, `req.${name} with a listener that is not a function`);
    }
    return withEvaluatedEventSelector(lowerer, args[0]!, receiver, (removalReceiver) => ({
      kind: "libCall",
      fn: "http.reqOff",
      args: [removalReceiver, listener, numLit(kind!, loc)],
      type: VOID,
      loc,
    }));
  }
  if ((name === "on" || name === "once" || name === "addListener") && args.length === 2) {
    requireStatementPosition(lowerer, call, `req.${name}(...)`);
    const once = boolLit(name === "once", loc);
    const evT = lowerer.typeOf(args[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    const receiver = coerceToHandle(lowerer, access.expression, HTTPREQ_T);
    if (event === "data") {
      const sigs = lowerer.checker.getCallSignatures(lowerer.typeOf(args[1]!));
      const firstParam = sigs.length === 1 ? sigs[0]!.getParameters()[0] : undefined;
      const param =
        firstParam !== undefined
          ? lowerer.mapTypeOf(lowerer.checker.getTypeOfSymbol(firstParam))
          : null;
      if (param !== null && param.kind === "string") {
        // A chunk typed string (the setEncoding('utf8') shape), as on a
        // socket: the listener takes the chunk through a checked
        // boundary, so a string arrives after setEncoding and a Buffer
        // without it fails the check instead of being decoded.
        const boxed = lowerSocketDynListener(lowerer, args[1]!, "data listeners");
        const cb: IrExpr = { kind: "dynCheck", value: boxed, type: funcOf([DYN], VOID), loc };
        return {
          kind: "libCall",
          fn: "http.reqOnData",
          args: [receiver, cb, once],
          type: VOID,
          loc,
        };
      }
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "data listeners",
        1,
        (p) => p.kind === "bytes" && p.elem === "u8",
        "use (chunk: Buffer) or ()",
        [DYN],
      );
      return { kind: "libCall", fn: "http.reqOnData", args: [receiver, cb, once], type: VOID, loc };
    }
    if (event === "end") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "end listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return { kind: "libCall", fn: "http.reqOnEnd", args: [receiver, cb, once], type: VOID, loc };
    }
    if (event === "error") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "error listeners",
        1,
        (p) => p.kind === "object" && p.className === "%Error",
        "use (err) or ()",
        [ERROR_T],
      );
      return {
        kind: "libCall",
        fn: "http.reqOnError",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "close") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "close listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: "http.reqOnClose",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "aborted") {
      // The h2 compat event (Http2ServerRequest 'aborted'); an http/1
      // request registers too and never fires — the parser lane's story.
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "aborted listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: "http.reqOnAborted",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    lowerer.noLowering(
      `req.${name}(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
      args[0]!,
      '"data", "end", "error", "close", and "aborted" are the supported request events (as literals)',
    );
  }
  lowerer.noLowering(
    `IncomingMessage.${name}`,
    call,
    "url, method, statusCode, statusMessage, socket, headers/rawHeaders reads, resume, destroy, pipe, unpipe, and on/once/off of data/end/error/close are the supported IncomingMessage members",
    lowerer.checker.getSymbolAtLocation(access.name),
  );
}

/** Method calls on ServerResponse receivers: setHeader/writeHead/write/
 * end. Null for other receivers. */
/** write/end with an encoding and/or a flush callback: the data, the
 * encoding (undefined when the call omits it) and the callback (undefined
 * when it omits that) cross as checked-dynamic values, so the runtime applies
 * Node's rules — an encoding applies to a string chunk only, and a callback
 * runs once the chunk has been flushed. Null when the arguments are not one
 * of those forms, which leaves them to the call's other shapes. */
function lowerWriteEndArgs(
  lowerer: Lowerer,
  name: "write" | "end",
  lowerReceiver: () => IrExpr,
  args: readonly ts.Expression[],
  fn: IrLibFn,
  resultType: IrType,
  loc: SrcLoc,
): IrExpr | null {
  const typeAt = (node: ts.Expression): IrType | null => lowerer.mapTypeOf(lowerer.typeOf(node));
  /* Node treats a present-but-undefined argument as absent: write(chunk,
   * undefined, cb), write(chunk, encoding, undefined) and end(data,
   * undefined) are the same calls without it. */
  const absent = (i: number): boolean =>
    i >= args.length || (lowerer.typeOf(args[i]!).flags & ts.TypeFlags.Undefined) !== 0;
  const dyn = (node: ts.Expression | undefined): IrExpr => {
    if (node === undefined) return dynUndefinedExpr(loc);
    const value = lowerer.lowerExpr(node);
    return value.type.kind === "dyn"
      ? value
      : { kind: "dynFrom", value, type: DYN, loc: locOf(node) };
  };
  // end(callback): the callback alone, with no data
  if (name === "end" && args.length === 1 && typeAt(args[0]!)?.kind === "func") {
    return {
      kind: "libCall",
      fn,
      args: [lowerReceiver(), dynUndefinedExpr(loc), dynUndefinedExpr(loc), dyn(args[0])],
      type: resultType,
      loc,
    };
  }
  if (args.length < 2 || args.length > 3) return null;
  const second = typeAt(args[1]!);
  const third = args.length === 3 ? typeAt(args[2]!) : null;
  const encodingForm = second?.kind === "string";
  // both calls take a callback second (a request's end(data, cb) included)
  const callbackForm = second?.kind === "func";
  if (!encodingForm && !callbackForm && !absent(1)) return null;
  if (third !== null && third.kind !== "func" && !absent(2)) return null;
  const receiver = lowerReceiver();
  const chunk = dyn(args[0]);
  /* A present argument whose value is undefined still evaluates, in its own
   * argument position — Node evaluates every argument before the call, and an
   * undefined-returning expression can carry a side effect. The expression
   * runs as a statement inside the slot and the constant undefined is what
   * the call sees (the runtime reads it as the argument's absence). */
  const undefinedArg = (node: ts.Expression): IrExpr => {
    const value = lowerer.lowerExpr(node);
    if (value.kind === "unitLit") return dynUndefinedExpr(loc);
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: value, loc: locOf(node) }],
      result: dynUndefinedExpr(loc),
      type: DYN,
      loc: locOf(node),
    };
  };
  const encoding = encodingForm
    ? dyn(args[1])
    : absent(1)
      ? undefinedArg(args[1]!)
      : dynUndefinedExpr(loc);
  const callback = callbackForm
    ? dyn(args[1])
    : third === null
      ? dynUndefinedExpr(loc)
      : third.kind === "func"
        ? dyn(args[2]!)
        : undefinedArg(args[2]!);
  return {
    kind: "libCall",
    fn,
    args: [receiver, chunk, encoding, callback],
    type: resultType,
    loc,
  };
}

function lowerHttpResMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "httpRes") return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const name = access.name.text;
  const loc = locOf(call);
  const args = call.arguments.nodes;
  if (name === "setTimeout") {
    if (args.length < 1 || args.length > 2) {
      lowerer.noLowering(
        `res.setTimeout with ${args.length} arguments`,
        call,
        "use setTimeout(milliseconds[, callback])",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    const ms = lowerer.lowerExprExpecting(args[0]!, F64);
    const cb =
      args.length === 2
        ? lowerCallbackArg(
            lowerer,
            args[1]!,
            "response timeout callbacks",
            0,
            () => false,
            "use ()",
            [],
          ).cb
        : null;
    const fn: IrLibFn = cb === null ? "http.resSetTimeout" : "http.resSetTimeoutCb";
    const callArgs = cb === null ? [receiver, ms] : [receiver, ms, cb];
    if (resultIsDiscarded(call)) return { kind: "libCall", fn, args: callArgs, type: VOID, loc };
    return receiverReturningCall(lowerer, fn, callArgs, HTTPRES_T, loc);
  }
  if (
    name === "writeContinue" ||
    name === "writeProcessing" ||
    name === "writeEarlyHints" ||
    name === "writeInformation"
  ) {
    // writeInformation answers write()'s boolean, so it may stand in an
    // expression; the three delegating forms are statements (an
    // Http2ServerResponse's informational sends answer a boolean too).
    const h2Compat =
      ts.symbolNameOf(lowerer.typeOf(access.expression).getSymbol()) === "Http2ServerResponse";
    if (!h2Compat && name !== "writeInformation")
      requireStatementPosition(lowerer, call, `res.${name}(...)`);
    if (h2Compat) {
      // The compat response's informational blocks ride the stream's
      // additionalHeaders: 100 (writeContinue), 103 (writeEarlyHints) or
      // the caller's status, sent only before the response starts.
      if (name === "writeProcessing") {
        lowerer.noLowering(
          "Http2ServerResponse.writeProcessing",
          call,
          "use writeContinue() or writeInformation(statusCode, headers)",
        );
      }
      const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
      if (name === "writeContinue") {
        if (args.length !== 0)
          lowerer.noLowering(
            "res.writeContinue arguments",
            call,
            "writeContinue() takes no arguments",
          );
        return {
          kind: "libCall",
          fn: "http2.responseWriteInformation",
          args: [
            receiver,
            numLit(100, loc),
            { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc } as IrExpr,
          ],
          type: BOOL,
          loc,
        };
      }
      if (name === "writeEarlyHints") {
        if (args.length !== 1)
          lowerer.noLowering("res.writeEarlyHints arguments", call, "pass one header object");
        return {
          kind: "libCall",
          fn: "http2.responseWriteEarlyHints",
          args: [receiver, h2HeaderPairsArg(lowerer, args[0]!, "writeEarlyHints headers")],
          type: BOOL,
          loc,
        };
      }
      if (args.length < 1 || args.length > 2)
        lowerer.noLowering(
          `res.writeInformation with ${args.length} arguments`,
          call,
          "use writeInformation(statusCode[, headers])",
        );
      const status = lowerer.lowerExprExpecting(args[0]!, F64);
      const pairs =
        args.length === 2
          ? h2HeaderPairsArg(lowerer, args[1]!, "writeInformation headers")
          : ({ kind: "arrayLit", elems: [], type: arrayOf(STRING), loc } as IrExpr);
      return {
        kind: "libCall",
        fn: "http2.responseWriteInformation",
        args: [receiver, status, pairs],
        type: BOOL,
        loc,
      };
    }
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    if (name === "writeContinue" || name === "writeProcessing") {
      /* the callback form fires once the informational head is written;
       * writeEarlyHints and writeInformation fall through below */
      if (args.length > 1)
        lowerer.noLowering(
          `res.${name} with ${args.length} arguments`,
          call,
          `use ${name}([callback])`,
        );
      if (args.length === 1) {
        const { cb } = lowerCallbackArg(
          lowerer,
          args[0]!,
          `${name} callbacks`,
          0,
          () => false,
          "use ()",
          [],
        );
        return {
          kind: "libCall",
          fn: name === "writeContinue" ? "http.resWriteContinueCb" : "http.resWriteProcessingCb",
          args: [receiver, cb],
          type: VOID,
          loc,
        };
      }
      return {
        kind: "libCall",
        fn: name === "writeContinue" ? "http.resWriteContinue" : "http.resWriteProcessing",
        args: [receiver],
        type: VOID,
        loc,
      };
    }
    /** The headers argument as the flat [name, value, ...] array the runtime
     * writes one line per pair from: an object literal's static keys, or a
     * Record<string, string> through the env.pairs helper. */
    const headerPairs = (node: ts.Expression, what: string): IrExpr => {
      if (ts.isObjectLiteralExpression(node)) {
        const elems: IrExpr[] = [];
        for (const prop of node.properties.nodes) {
          const key = ts.isPropertyAssignment(prop) ? staticHeaderKeyOf(lowerer, prop) : null;
          if (!ts.isPropertyAssignment(prop) || key === null) {
            lowerer.noLowering(
              `${what} headers with dynamic keys, spreads, or shorthand entries`,
              prop,
              "use literal header keys and string values",
            );
          }
          const value = lowerer.lowerExpr(prop.initializer);
          if (value.type.kind !== "string") {
            lowerer.noLowering(
              `${what} value of type '${lowerer.fmt(value.type)}'`,
              prop.initializer,
              "header values must be strings here",
            );
          }
          elems.push({ kind: "strLit", value: key, type: STRING, loc }, value);
        }
        return { kind: "arrayLit", elems, type: arrayOf(STRING), loc };
      }
      const value = lowerer.lowerExpr(node);
      if (value.type.kind !== "record") {
        lowerer.noLowering(
          `${what} headers of '${lowerer.fmt(value.type)}'`,
          node,
          "pass an object literal or a Record<string, string>",
        );
      }
      const helper = lowerer.envToPairsHelper(value.type.shapeId, loc);
      if (helper === null) {
        lowerer.noLowering(
          `${what} header values`,
          node,
          "use a Record<string, string> with string values",
        );
      }
      return { kind: "call", callee: helper, args: [value], type: arrayOf(STRING), loc };
    };
    /** Whether a headers record's slots may hold an array (`string[]`).
     * Informational headers stringify each value with String(value), which
     * joins an array with commas, while the env.pairs helper the static form
     * uses expands an array into one line per element (writeHead's rule). A
     * record that can hold an array takes the dynamic ladder, which coerces
     * the value the way Node does. */
    const recordHasArrayHeaderSlot = (shapeId: string): boolean => {
      const seen = new Set<string>();
      const isArray = (t: IrType): boolean => {
        if (t.kind === "array") return true;
        if (t.kind !== "union" || seen.has(t.unionId)) return false;
        seen.add(t.unionId);
        return (lowerer.unions.get(t.unionId)?.arms ?? []).some(isArray);
      };
      const shape = lowerer.shapes.get(shapeId);
      if (shape === undefined) return true;
      return (
        shape.fields.some((f) => isArray(f.type)) ||
        (shape.indexValue !== undefined && isArray(shape.indexValue))
      );
    };
    /** Whether a writeInformation call's arguments are the shapes the static
     * lowering reads: the status alone, or headers as an object literal of
     * static keys and string values, or a record the env.pairs helper
     * flattens. A JavaScript call site holding anything else — the callback
     * form, a flat array, an array of entries, or a headers value whose
     * shape only the run time knows — walks the runtime's own ladder over
     * the checked-dynamic arguments, exactly as a call through an untyped
     * value does. */
    const informationArgsAreStatic = (): boolean => {
      if (args.length === 0 || args.length > 2) return false;
      if (args.length === 1) return lowerer.mapTypeOf(lowerer.typeOf(args[0]!))?.kind === "f64";
      const headers = args[1]!;
      if (ts.isObjectLiteralExpression(headers)) {
        return headers.properties.nodes.every((prop) => {
          if (!ts.isPropertyAssignment(prop)) return false;
          if (staticHeaderKeyOf(lowerer, prop) === null) return false;
          return lowerer.mapTypeOf(lowerer.typeOf(prop.initializer))?.kind === "string";
        });
      }
      const t = lowerer.mapTypeOf(lowerer.typeOf(headers));
      if (t?.kind !== "record" || recordHasArrayHeaderSlot(t.shapeId)) return false;
      return lowerer.envToPairsHelper(t.shapeId, loc) !== null;
    };
    if (name === "writeInformation") {
      if (isJsSourceFile(ts.getSourceFileOfNode(call)) && !informationArgsAreStatic()) {
        return {
          kind: "dynInvoke",
          recv: lowerer.coerceToExpected(receiver, DYN),
          method: "writeInformation",
          calleeName: ts.getTextOfNode(access),
          args: args.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
          type: DYN,
          loc,
        };
      }
      if (args.length < 1 || args.length > 3) {
        lowerer.noLowering(
          `res.writeInformation with ${args.length} arguments`,
          call,
          "use writeInformation(status[, headers][, callback])",
        );
      }
      const status = lowerer.lowerExprExpecting(args[0]!, F64);
      const pairs: IrExpr =
        args.length >= 2
          ? headerPairs(args[1]!, "writeInformation")
          : { kind: "arrayLit", elems: [], type: arrayOf(STRING), loc };
      if (args.length === 3) {
        const { cb } = lowerCallbackArg(
          lowerer,
          args[2]!,
          "writeInformation callbacks",
          0,
          () => false,
          "use ()",
          [],
        );
        return {
          kind: "libCall",
          fn: "http.resWriteInformationCb",
          args: [receiver, status, pairs, cb],
          type: BOOL,
          loc,
        };
      }
      return {
        kind: "libCall",
        fn: "http.resWriteInformation",
        args: [receiver, status, pairs],
        type: BOOL,
        loc,
      };
    }
    if (args.length < 1 || args.length > 2)
      lowerer.noLowering(
        "res.writeEarlyHints arguments",
        call,
        "use writeEarlyHints(headers[, callback])",
      );
    const node = args[0]!;
    const pairs = headerPairs(node, "writeEarlyHints");
    if (args.length === 2) {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "writeEarlyHints callbacks",
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: "http.resWriteEarlyHintsCb",
        args: [receiver, pairs, cb],
        type: VOID,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "http.resWriteEarlyHints",
      args: [receiver, pairs],
      type: VOID,
      loc,
    };
  }
  if (name === "getHeaderNames" || name === "getRawHeaderNames" || name === "getHeaders") {
    if (args.length !== 0)
      lowerer.noLowering(`res.${name} arguments`, call, `${name}() takes no arguments`);
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    const fn: IrLibFn =
      name === "getHeaderNames"
        ? "http.resGetHeaderNames"
        : name === "getRawHeaderNames"
          ? "http.resGetRawHeaderNames"
          : "http.resGetHeaders";
    return {
      kind: "libCall",
      fn,
      args: [receiver],
      type: name === "getHeaders" ? DYN : arrayOf(STRING),
      loc,
    };
  }
  if (name === "flushHeaders" || name === "cork" || name === "uncork") {
    requireStatementPosition(lowerer, call, `res.${name}()`);
    if (args.length !== 0)
      lowerer.noLowering(`res.${name} with arguments`, call, `${name}() takes no arguments`);
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    const fn: IrLibFn =
      name === "flushHeaders"
        ? "http.resFlushHeaders"
        : name === "cork"
          ? "http.resCork"
          : "http.resUncork";
    return { kind: "libCall", fn, args: [receiver], type: VOID, loc };
  }
  if (name === "addTrailers") {
    requireStatementPosition(lowerer, call, "res.addTrailers(...)");
    if (args.length !== 1)
      lowerer.noLowering(
        "res.addTrailers argument count",
        call,
        "pass one trailer object or pair-list literal",
      );
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    const pairs = lowerHttpTrailersOption(lowerer, args[0]!);
    return { kind: "libCall", fn: "http.resAddTrailers", args: [receiver, pairs], type: VOID, loc };
  }
  if (name === "setHeader") {
    requireStatementPosition(lowerer, call, "res.setHeader(...)");
    if (args.length !== 2) {
      lowerer.noLowering(
        `setHeader with ${args.length} arguments`,
        call,
        "the supported form is setHeader(name, value)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    const header = lowerer.lowerExprExpecting(args[0]!, STRING);
    let value = lowerer.lowerExpr(args[1]!);
    if (
      lowerer.mapTypeOf(lowerer.typeOf(args[1]!))?.kind === "string" &&
      lowerer.runtimeOptionalWidening(value.type, STRING) !== null
    ) {
      // Missing-value propagation keeps an indexed/header read's storage
      // as string | undefined after TypeScript narrows this call site to
      // string. Treat setHeader's string overload as the typed consumer it
      // is: extract the proven arm through the ordinary checked coercion.
      // An unguarded optional value remains union-typed to the checker and
      // retains the setHeader refusal below.
      value = lowerer.coerceInto(args[1]!, value, STRING);
    }
    if (value.type.kind !== "string") {
      // Numbers and arrays keep their type for getHeader/getHeaders, like
      // Node's stored value; numbers serialize as String(n) and arrays as
      // one line per element.
      return {
        kind: "libCall",
        fn: "http.resSetHeaderDyn",
        args: [receiver, header, lowerer.coerceToExpected(value, DYN)],
        type: VOID,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "http.resSetHeader",
      args: [receiver, header, value],
      type: VOID,
      loc,
    };
  }
  if (name === "appendHeader") {
    requireStatementPosition(lowerer, call, "res.appendHeader(...)");
    if (args.length !== 2) {
      lowerer.noLowering(
        `appendHeader with ${args.length} arguments`,
        call,
        "the supported form is appendHeader(name, value)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    const header = lowerer.lowerExprExpecting(args[0]!, STRING);
    const value = lowerer.lowerExpr(args[1]!);
    return {
      kind: "libCall",
      fn: "http.resAppendHeader",
      args: [receiver, header, lowerer.coerceToExpected(value, DYN)],
      type: VOID,
      loc,
    };
  }
  if (name === "writeHead") {
    if (args.length < 1 || args.length > 3) {
      lowerer.noLowering(
        `writeHead with ${args.length} arguments`,
        call,
        "the supported forms are writeHead(status[, statusMessage][, headers]) — headers as a literal object, a Record, or a flat [name, value, ...] array",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    const status = lowerer.lowerExprExpecting(args[0]!, F64);
    // The optional statusMessage: a string-typed second argument is the
    // reason phrase (Node's overload split); it rides the composing
    // helper as a resStatusMsgSet prefix before the head goes out.
    let msg: IrExpr | null = null;
    let headersNode: ts.Expression | undefined;
    if (args.length === 2) {
      if (lowerer.mapTypeOf(lowerer.typeOf(args[1]!))?.kind === "string")
        msg = lowerer.lowerExprExpecting(args[1]!, STRING);
      else headersNode = args[1];
    } else if (args.length === 3) {
      // writeHead(status, undefined | null, headers): Node takes a reason
      // that is not a string as absent and reads the third argument.
      const reason = args[1]!;
      const absent =
        reason.kind === ts.SyntaxKind.NullKeyword ||
        (ts.isIdentifier(reason) && reason.text === "undefined");
      if (!absent) msg = lowerer.lowerExprExpecting(reason, STRING);
      headersNode = args[2];
    }
    // Node answers the response (`return this` — the chaining shape
    // res.writeHead(...).end(...)): statement position keeps the plain
    // void call; a consumed result (or a statusMessage prefix) rides the
    // receiver-returning helper.
    const h2Res =
      ts.symbolNameOf(lowerer.typeOf(access.expression).getSymbol()) === "Http2ServerResponse";
    const headResult = (fn: IrLibFn, callArgs: IrExpr[]): IrExpr => {
      if (msg === null && ts.isExpressionStatement(call.parent)) {
        return { kind: "libCall", fn, args: callArgs, type: VOID, loc };
      }
      if (msg === null) return receiverReturningCall(lowerer, fn, callArgs, HTTPRES_T, loc);
      // With a message the helper's parameter list gains the msg at slot
      // 1 (feeding the resStatusMsgSet prefix); the head call itself
      // re-selects around it. An HTTP/2 response has no reason phrase: the
      // value is evaluated, the runtime warns once, and nothing is stored.
      const withMsg = [
        callArgs[0]!,
        h2Res ? lowerer.coerceToExpected(msg, DYN) : msg,
        ...callArgs.slice(1),
      ];
      return receiverReturningCall(lowerer, fn, withMsg, HTTPRES_T, loc, {
        prefix: {
          fn: h2Res ? "http2.statusMessageUnsupported" : "http.resStatusMsgSet",
          argIndices: [0, 1],
        },
        mainArgIndices: [0, ...callArgs.slice(1).map((_, i) => i + 2)],
      });
    };
    if (headersNode === undefined) {
      return headResult("http.resWriteHead", [receiver, status]);
    }
    // The headers argument: an OBJECT LITERAL with identifier or
    // string-literal keys and string-typed values, packed into parallel
    // name/value arrays (evaluation order is the literal's own) — any
    // RECORD whose values are strings / `string | undefined` (absent
    // entries drop), flattened through the interned env.pairs helper —
    // or Node's FLAT ARRAY form ([name, value, name, value, ...]: a
    // string[] value, repeated names writing one line each).
    if (!ts.isObjectLiteralExpression(headersNode)) {
      const v = lowerer.lowerExpr(headersNode);
      // Node's array-of-[name, value] entries: flatten to the same pairs
      // array (each entry becomes one line; a repeated name appends). The
      // syntax decides the shape — a JavaScript literal's inferred element
      // type need not spell the nested array the source wrote.
      if (
        v.kind === "arrayLit" &&
        v.elems.length > 0 &&
        v.elems.every((entry) => entry.kind === "arrayLit")
      ) {
        const flat: IrExpr[] = [];
        for (const entry of v.elems) {
          if (entry.kind !== "arrayLit" || entry.elems.length < 2) {
            lowerer.noLowering(
              "writeHead header entries with fewer than two values",
              headersNode,
              "each entry is [name, value]",
            );
            continue;
          }
          const name = entry.elems[0]!;
          let value = entry.elems[1]!;
          if (name.type.kind !== "string") {
            lowerer.noLowering(
              `writeHead header entry names of type '${lowerer.fmt(name.type)}'`,
              headersNode,
              "header entry names are strings",
            );
            continue;
          }
          if (value.type.kind === "f64") {
            value = { kind: "toString", operand: value, type: STRING, loc };
          }
          if (value.type.kind !== "string") {
            lowerer.noLowering(
              `writeHead header entry values of type '${lowerer.fmt(value.type)}'`,
              headersNode,
              "header entry values are strings or numbers here",
            );
            continue;
          }
          flat.push(name, value);
        }
        return headResult("http.resWriteHeadPairs", [
          receiver,
          status,
          { kind: "arrayLit", elems: flat, type: arrayOf(STRING), loc },
        ]);
      }
      if (v.type.kind === "array" && v.type.elem.kind === "string") {
        return headResult("http.resWriteHeadPairs", [receiver, status, v]);
      }
      if (v.type.kind === "dyn") {
        // A checked-dynamic headers value (an untyped JS helper's
        // parameter — the suite's test(headers) idiom): the runtime OBJ
        // walk sets each entry and throws ERR_INVALID_ARG_TYPE for
        // non-string/number values.
        return headResult("http.resWriteHeadDyn", [receiver, status, v]);
      }
      if (v.type.kind !== "record") {
        lowerer.noLowering(
          `writeHead with a '${lowerer.fmt(v.type)}' headers argument`,
          headersNode,
          "pass an object literal, a Record<string, string>, or a flat [name, value, ...] string array — or call setHeader per entry before writeHead(status)",
        );
      }
      const helper = lowerer.envToPairsHelper(v.type.shapeId, locOf(headersNode));
      if (helper === null) {
        lowerer.noLowering(
          `writeHead headers of '${lowerer.fmt(v.type)}' values`,
          headersNode,
          "header values must be strings (or string | undefined) — convert numbers with String(n)",
        );
      }
      const pairs: IrExpr = { kind: "call", callee: helper, args: [v], type: arrayOf(STRING), loc };
      return headResult("http.resWriteHeadPairs", [receiver, status, pairs]);
    }
    // The object form keeps each property's value whole (a string, number
    // or string array): the runtime applies Node's fast path (keys as
    // written, arrays one line per element) or, once headers exist, its
    // progressive path (remove every listed key, then setHeader in order).
    const names: IrExpr[] = [];
    const values: IrExpr[] = [];
    for (const prop of headersNode.properties.nodes) {
      const key = ts.isPropertyAssignment(prop) ? staticHeaderKeyOf(lowerer, prop) : null;
      if (!ts.isPropertyAssignment(prop) || key === null) {
        lowerer.noLowering(
          "writeHead headers with dynamic keys, spreads, or shorthand entries",
          prop,
          "each header must be a `name: value` entry whose key is a literal (or a string-literal-typed const: [PORTLESS_HEADER])",
        );
      }
      const raw = lowerer.lowerExpr(prop.initializer);
      const scalar = raw.type.kind === "string" || raw.type.kind === "f64";
      const stringArray = raw.type.kind === "array" && raw.type.elem.kind === "string";
      if (!scalar && !stringArray) {
        lowerer.noLowering(
          `writeHead header values of type '${lowerer.fmt(raw.type)}'`,
          prop.initializer,
          "header values are strings, numbers, or string arrays here",
        );
      }
      const value = lowerer.coerceToExpected(raw, DYN);
      if (value.type.kind !== "dyn") {
        lowerer.noLowering(
          `writeHead header values of type '${lowerer.fmt(raw.type)}'`,
          prop.initializer,
          "header values are strings, numbers, or string arrays here",
        );
      }
      names.push({ kind: "strLit", value: key, type: STRING, loc });
      values.push(value);
    }
    const namesArr: IrExpr = { kind: "arrayLit", elems: names, type: arrayOf(STRING), loc };
    const valuesArr: IrExpr = { kind: "arrayLit", elems: values, type: arrayOf(DYN), loc };
    return headResult("http.resWriteHeadObject", [receiver, status, namesArr, valuesArr]);
  }
  if (name === "write" || name === "end") {
    // write() answers Node's boolean (the buffer is below its high-water
    // mark), so it may stand in an expression; end() still only as a
    // statement.
    if (name === "end") requireStatementPosition(lowerer, call, `res.${name}(...)`);
    const withExtraArgs = lowerWriteEndArgs(
      lowerer,
      name,
      () => coerceToHandle(lowerer, access.expression, HTTPRES_T),
      args,
      name === "write" ? "http.resWriteArgs" : "http.resEndArgs",
      name === "write" ? BOOL : VOID,
      loc,
    );
    if (withExtraArgs !== null) return withExtraArgs;
    const minArgs = name === "write" ? 1 : 0;
    const maxArgs = name === "write" ? 3 : 2;
    if (args.length < minArgs || args.length > maxArgs) {
      lowerer.noLowering(
        `${name} with ${args.length} arguments`,
        call,
        name === "write"
          ? "the supported form is write(data)"
          : "the supported forms are end(), end(data), end(callback), and end(data, callback)",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    const resultType: IrType = name === "write" ? BOOL : VOID;
    // end's callback forms — end(cb) / end(data, cb): the callback fires
    // deferred once the body went out (just before Node's 'finish' emit),
    // through the resOnEndCallback slot registered just before the end
    // call in an interned composing helper.
    let cbArg: IrExpr | null = null;
    let dataNode: ts.Expression | undefined = args[0];
    /* Arguments this surface reads and drops are still evaluated, like
     * Node's call does: their side effects and throws happen. */
    const skippedEffects: ts.Expression[] = [];
    if (name === "write" && args.length >= 2) {
      // write(data[, "utf8" | "utf-8"][, callback]): the encoding names the
      // bytes this surface already writes, so it is read and dropped; an
      // explicit undefined is Node's absent encoding.
      const second = args[1]!;
      const secondType = lowerer.typeOf(second);
      const secondMapped = lowerer.mapTypeOf(secondType);
      let cbIndex: number | null = null;
      if (secondType.isStringLiteralType() || secondMapped?.kind === "string") {
        if (
          !secondType.isStringLiteralType() ||
          (secondType.value !== "utf8" && secondType.value !== "utf-8")
        ) {
          lowerer.noLowering(
            "res.write with an encoding other than utf8",
            second,
            "write(data), write(data, 'utf8'), write(data, 'utf8', callback) or write(data, callback)",
          );
        }
        if (!sideEffectFreeOptionValue(second)) skippedEffects.push(second);
        if (args.length === 3) cbIndex = 2;
      } else if (
        secondMapped !== null &&
        (secondMapped.kind === "undefinedT" ||
          secondMapped.kind === "void" ||
          secondMapped.kind === "nullT")
      ) {
        if (!sideEffectFreeOptionValue(second)) skippedEffects.push(second);
        if (args.length === 3) cbIndex = 2;
      } else {
        if (args.length === 3) {
          lowerer.noLowering(
            "res.write with an encoding argument that is not the literal 'utf8'",
            second,
            "write(data, callback) or write(data, 'utf8', callback)",
          );
        }
        cbIndex = 1;
      }
      const cbType = cbIndex === null ? null : lowerer.mapTypeOf(lowerer.typeOf(args[cbIndex]!));
      if (
        cbIndex !== null &&
        (cbType === null ||
          (cbType.kind !== "undefinedT" && cbType.kind !== "void" && cbType.kind !== "nullT"))
      ) {
        const { cb } = lowerCallbackArg(
          lowerer,
          args[cbIndex]!,
          "write callbacks",
          0,
          () => false,
          "use ()",
          [],
        );
        cbArg = cb;
      } else if (cbIndex !== null) {
        const cbNode = args[cbIndex]!;
        if (!sideEffectFreeOptionValue(cbNode)) skippedEffects.push(cbNode);
      }
    } else if (name === "end" && args.length === 2) {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "end callbacks",
        0,
        () => false,
        "use ()",
        [],
      );
      cbArg = cb;
    } else if (
      name === "end" &&
      args.length === 1 &&
      lowerer.mapTypeOf(lowerer.typeOf(args[0]!))?.kind !== "string" &&
      lowerer.mapTypeOf(lowerer.typeOf(args[0]!))?.kind !== "bytes"
    ) {
      const probe = lowerer.typeOf(args[0]!);
      if (
        lowerer.mapTypeOf(probe)?.kind === "func" ||
        lowerer.mapTypeOf(probe) === null ||
        lowerer.mapTypeOf(probe)?.kind === "dyn"
      ) {
        const { cb } = lowerCallbackArg(
          lowerer,
          args[0]!,
          "end callbacks",
          0,
          () => false,
          "use ()",
          [],
        );
        cbArg = cb;
        dataNode = undefined;
      }
    }
    const withCb = (
      register: IrLibFn,
      fn: IrLibFn,
      callArgs: IrExpr[],
      cb: IrExpr,
      ret: IrType,
    ): IrExpr => {
      const all = [...callArgs, cb];
      const key = `server.cb:${register}:${fn}:${typeKey(ret)}:${all.map((a) => typeKey(a.type)).join(",")}`;
      const existing = lowerer.arrHofHelpers.get(key);
      const helper = existing ?? keyedHelperName(lowerer, "%server.endcb", key);
      if (!existing) {
        lowerer.arrHofHelpers.set(key, helper);
        const params = all.map((a, i) => ({ localId: `p${i}.0`, name: `p${i}`, type: a.type }));
        const returns = ret.kind === "bool";
        const call: IrExpr = {
          kind: "libCall",
          fn,
          args: callArgs.map((_, i) => varRef(params[i]!.localId, params[i]!.type, loc)),
          type: ret,
          loc,
        };
        lowerer.liftedFns.push({
          name: helper,
          params,
          returnType: ret,
          locals: [
            ...params.map((p) => ({
              id: p.localId,
              name: p.name,
              type: p.type,
              mutable: false,
            })),
            ...(returns ? [{ id: "r.0", name: "r", type: ret, mutable: false }] : []),
          ],
          body: [
            {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: register,
                args: [
                  varRef(params[0]!.localId, params[0]!.type, loc),
                  varRef(params[all.length - 1]!.localId, params[all.length - 1]!.type, loc),
                ],
                type: VOID,
                loc,
              },
              loc,
            },
            ...(returns
              ? [
                  { kind: "varDecl", localId: "r.0", init: call, loc } as IrStmt,
                  {
                    kind: "return",
                    value: varRef("r.0", ret, loc),
                    loc,
                  } as IrStmt,
                ]
              : [{ kind: "exprStmt", expr: call, loc } as IrStmt]),
          ],
          loc,
        });
      }
      return { kind: "call", callee: helper, args: all, type: ret, loc };
    };
    if (dataNode === undefined) {
      if (cbArg !== null)
        return withCb("http.resOnEndCallback", "http.resEnd", [receiver], cbArg, resultType);
      return { kind: "libCall", fn: "http.resEnd", args: [receiver], type: resultType, loc };
    }
    let loweredData: IrExpr | null = null;
    if (skippedEffects.length > 0) {
      /* Node evaluates data, then the encoding and callback expressions
       * before the call: keep that order through a hidden local. */
      const value = lowerer.lowerExpr(dataNode);
      const saved = lowerer.declareHiddenLocal("%writeData", value.type);
      const stmts: IrStmt[] = [
        { kind: "varDecl", localId: saved.id, init: value, loc: locOf(dataNode) },
        ...skippedEffects.map((arg): IrStmt => ({
          kind: "exprStmt",
          expr: lowerer.lowerExpr(arg),
          loc: locOf(arg),
        })),
      ];
      loweredData = {
        kind: "seqExpr",
        stmts,
        result: varRef(saved.id, value.type, loc),
        type: value.type,
        loc: locOf(dataNode),
      };
    }
    const data = loweredData ?? lowerer.lowerExpr(dataNode);
    if (data.type.kind === "string") {
      const fn: IrLibFn = name === "write" ? "http.resWrite" : "http.resEndStr";
      if (cbArg !== null)
        return withCb(
          name === "write" ? "http.resOnWriteFlush" : "http.resOnEndCallback",
          fn,
          [receiver, data],
          cbArg,
          resultType,
        );
      return { kind: "libCall", fn, args: [receiver, data], type: resultType, loc };
    }
    if (data.type.kind === "bytes" && data.type.elem === "u8") {
      const fn: IrLibFn = name === "write" ? "http.resWriteBytes" : "http.resEndBytes";
      if (cbArg !== null)
        return withCb(
          name === "write" ? "http.resOnWriteFlush" : "http.resOnEndCallback",
          fn,
          [receiver, data],
          cbArg,
          resultType,
        );
      return { kind: "libCall", fn, args: [receiver, data], type: resultType, loc };
    }
    if (data.type.kind === "dyn") {
      // An untyped JS payload — the net.sockWriteDyn story.
      const fn: IrLibFn = name === "write" ? "http.resWriteDyn" : "http.resEndDyn";
      if (cbArg !== null)
        return withCb(
          name === "write" ? "http.resOnWriteFlush" : "http.resOnEndCallback",
          fn,
          [receiver, data],
          cbArg,
          resultType,
        );
      return { kind: "libCall", fn, args: [receiver, data], type: resultType, loc };
    }
    // end(payload ? text : undefined): an absent chunk ends without data,
    // as end() does. The checked-dynamic end takes each arm at run time.
    // write(chunk!) where the declared parameter accepts undefined
    // (`chunk: any` under @types/node, which leaves the assertion's union
    // in place): the checked-dynamic write takes the string or bytes arm
    // and throws Node's ERR_INVALID_ARG_TYPE for undefined. A null chunk
    // is an 'error' event in Node, not a throw, and stays refused.
    if (data.type.kind === "union" && lowerer.dynConvertible(data.type)) {
      const arms = lowerer.unions.get(data.type.unionId)?.arms ?? [];
      if (
        arms.every(
          (arm) =>
            arm.kind === "string" ||
            (arm.kind === "bytes" && arm.elem === "u8") ||
            arm.kind === "undefinedT" ||
            (name === "end" && arm.kind === "nullT"),
        )
      ) {
        const dynData: IrExpr = { kind: "dynFrom", value: data, type: DYN, loc: locOf(dataNode) };
        const fn: IrLibFn = name === "write" ? "http.resWriteDyn" : "http.resEndDyn";
        if (cbArg !== null)
          return withCb(
            name === "write" ? "http.resOnWriteFlush" : "http.resOnEndCallback",
            fn,
            [receiver, dynData],
            cbArg,
            resultType,
          );
        return { kind: "libCall", fn, args: [receiver, dynData], type: resultType, loc };
      }
    }
    lowerer.noLowering(
      `${name} of '${lowerer.fmt(data.type)}' data`,
      dataNode ?? call,
      NARROW_DATA_HINT,
    );
  }
  if (name === "setHeaders") {
    // Node's OutgoingMessage.setHeaders(headers): a Map (or Headers) whose
    // entries go through setHeader in iteration order, set-cookie's values
    // collected into one array. It answers the response, so a chained
    // `res.setHeaders(map).end()` keeps Node's shape.
    if (args.length !== 1) {
      lowerer.noLowering(
        `setHeaders with ${args.length} arguments`,
        call,
        "the supported form is setHeaders(headers) with a Map",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    const value = lowerer.lowerExpr(args[0]!);
    if (value.type.kind !== "dyn" && !lowerer.dynConvertible(value.type)) {
      lowerer.noLowering(
        `setHeaders headers of '${lowerer.fmt(value.type)}'`,
        args[0]!,
        "pass a Map (or a Headers object) of header names to values",
      );
    }
    const headers: IrExpr =
      value.type.kind === "dyn"
        ? value
        : { kind: "dynFrom", value, type: DYN, loc: locOf(args[0]!) };
    // The call always answers the response, as Node's `return this` does:
    // a concise arrow body (`() => res.setHeaders(map)`) hands it on even
    // when only the arrow's caller decides whether to use it.
    return receiverReturningCall(
      lowerer,
      "http.resSetHeaders",
      [receiver, headers],
      HTTPRES_T,
      loc,
    );
  }
  if (name === "pipe") {
    // OutgoingMessage.prototype.pipe: Stream's shape takes anything and
    // ignores it — a response is write-only, so Node emits
    // ERR_STREAM_CANNOT_PIPE (an unhandled 'error' is the throw at the
    // call). Node evaluates every argument before the call runs, so their
    // side effects and throws happen first.
    requireStatementPosition(lowerer, call, "res.pipe(...)");
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    return pipeWithArguments(
      lowerer,
      "%server.pipe",
      "http.resPipe",
      receiver,
      args.map((arg) => lowerer.lowerExpr(arg)),
      loc,
    );
  }
  if (name === "getHeader" || name === "hasHeader" || name === "removeHeader") {
    // The header CRUD trio (setHeader's readers): getHeader answers the
    // value as set (a number, string or string[]); removeHeader drops
    // every case-insensitive match before the head goes out; hasHeader is
    // the boolean probe.
    if (name === "removeHeader") requireStatementPosition(lowerer, call, "res.removeHeader(...)");
    if (args.length !== 1) {
      lowerer.noLowering(
        `${name} with ${args.length} arguments`,
        call,
        `the supported form is ${name}(name)`,
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    const header = lowerer.lowerExprExpecting(args[0]!, STRING);
    if (name === "getHeader") {
      // The value as set: number, string or string[] (undefined when
      // absent), checked against the declared result type.
      const value: IrExpr = {
        kind: "libCall",
        fn: "http.resGetHeaderDyn",
        args: [receiver, header],
        type: DYN,
        loc,
      };
      const declared = lowerer.mapTypeOf(lowerer.typeOf(call));
      return declared === null || declared.kind === "dyn"
        ? value
        : lowerer.coerceInto(call, value, declared);
    }
    if (name === "hasHeader") {
      return {
        kind: "libCall",
        fn: "http.resHasHeader",
        args: [receiver, header],
        type: BOOL,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: "http.resRemoveHeader",
      args: [receiver, header],
      type: VOID,
      loc,
    };
  }
  if (name === "destroy" && args.length === 1) {
    // destroy(err): the teardown is the same as destroy(); Node reports the
    // error nowhere on the response. destroy(undefined) and destroy(null)
    // are destroy(), as in Node.
    requireStatementPosition(lowerer, call, "res.destroy(err)");
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    const arg = args[0]!;
    if (
      arg.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(arg) && arg.text === "undefined")
    ) {
      return { kind: "libCall", fn: "http.resDestroy", args: [receiver], type: VOID, loc };
    }
    const err = lowerer.lowerExpr(arg);
    if (err.type.kind !== "object") {
      lowerer.noLowering(
        `destroy with a '${lowerer.fmt(err.type)}' argument`,
        args[0]!,
        "pass an Error value, or call destroy() without one",
      );
    }
    return {
      kind: "libCall",
      fn: "http.resDestroyError",
      args: [receiver, lowerer.coerceToExpected(err, ERROR_T)],
      type: VOID,
      loc,
    };
  }
  if (name === "destroy") {
    requireStatementPosition(lowerer, call, "res.destroy()");
    if (args.length !== 0) {
      lowerer.noLowering(
        `destroy with ${args.length} arguments`,
        call,
        "destroy() takes no arguments here",
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    return { kind: "libCall", fn: "http.resDestroy", args: [receiver], type: VOID, loc };
  }
  if ((name === "off" || name === "removeListener") && args.length === 2) {
    // res.off(event, cb): the LAST listener standing for the same function
    // leaves that event's list, Node's removeListener order.
    requireStatementPosition(lowerer, call, `res.${name}(...)`);
    const evT = lowerer.typeOf(args[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    const kind = event === null ? undefined : RES_OFF_KINDS[event];
    if (kind === undefined) {
      lowerer.noLowering(
        `res.${name}(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
        args[0]!,
        '"close", "finish", "prefinish", and "drain" are the events off/removeListener removes (as literals)',
      );
    }
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    const listener = lowerer.lowerExpr(args[1]!);
    if (listener.type.kind !== "func") {
      lowerer.unsupported("SC1090", args[1]!, `res.${name} with a listener that is not a function`);
    }
    return withEvaluatedEventSelector(lowerer, args[0]!, receiver, (removalReceiver) => ({
      kind: "libCall",
      fn: "http.resOff",
      args: [removalReceiver, listener, numLit(kind!, loc)],
      type: VOID,
      loc,
    }));
  }
  if ((name === "on" || name === "once" || name === "addListener") && args.length === 2) {
    requireStatementPosition(lowerer, call, `res.${name}(...)`);
    const once = boolLit(name === "once", loc);
    const evT = lowerer.typeOf(args[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    const receiver = coerceToHandle(lowerer, access.expression, HTTPRES_T);
    if (event === "close") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "close listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: "http.resOnClose",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "finish") {
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "finish listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return { kind: "libCall", fn: "http.resOnFinish", args: [receiver, cb], type: VOID, loc };
    }
    if (event === "prefinish") {
      // Emitted inside end(), once the last bytes are handed to the
      // socket and before 'finish'.
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "prefinish listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: "http.resOnPrefinish",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    if (event === "drain") {
      // OutgoingMessage's backpressure event: fires once a write() that
      // answered false has its bytes out.
      const { cb } = lowerCallbackArg(
        lowerer,
        args[1]!,
        "drain listeners",
        0,
        () => false,
        "use ()",
        [],
      );
      return {
        kind: "libCall",
        fn: "http.resOnDrain",
        args: [receiver, cb, once],
        type: VOID,
        loc,
      };
    }
    lowerer.noLowering(
      `res.${name}(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
      args[0]!,
      '"close", "finish", "prefinish", and "drain" are the supported response events (as literals)',
    );
  }
  lowerer.noLowering(
    `ServerResponse.${name}`,
    call,
    "setHeader, appendHeader, getHeader, hasHeader, removeHeader, writeHead, writeContinue, writeProcessing, writeEarlyHints, setTimeout, write, end, destroy, response state reads, and on/once/off of close/finish/prefinish/drain are the supported ServerResponse members",
    lowerer.checker.getSymbolAtLocation(access.name),
  );
}

/** `server[Symbol.asyncDispose]()`: Node's `promisify(this.close)()`, the
 * promise of 'close' (fulfilled at once for a server that never listened).
 * Null for other element-access calls. */
export function lowerNetServerAsyncDisposeCall(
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
  if (lowerer.mapTypeOf(lowerer.typeOf(access.expression))?.kind !== "netServer") return null;
  if (call.arguments.nodes.length > 0) {
    lowerer.noLowering("net.Server[Symbol.asyncDispose] with arguments", call);
  }
  const receiver = coerceToHandle(lowerer, access.expression, NETSERVER_T);
  return {
    kind: "libCall",
    fn: "net.serverAsyncDispose",
    args: [receiver],
    type: { kind: "promise", inner: VOID },
    loc: locOf(call),
  };
}
