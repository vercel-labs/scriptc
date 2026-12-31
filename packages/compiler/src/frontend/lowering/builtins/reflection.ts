import { nodeThrowExpr, varRef } from "../../../ir/build.js";
import * as ts from "../../ts7/adapter.js";
import { type Lowerer, jsFuncNameOf } from "../lowerer.js";
import { isJsSourceFile, locOf } from "../../program.js";
import { builtinModuleFnOf, stdlibGlobalNameOf } from "../surfaces.js";
import { hasRuntimeStatics } from "../class-runtime-statics.js";
import { lowerInGlobalObject } from "../expressions/relational.js";
import { boxedHandleDeleteReceiver } from "../handle-properties.js";
import { noteUntypedIntegrity } from "../frozen-records.js";
import { lowerProcessEnvDefineProperty } from "./process.js";
import {
  BOOL,
  CAUGHT,
  DYN,
  F64,
  type IrExpr,
  type IrLocal,
  type IrStmt,
  type IrType,
  STRING,
  type SrcLoc,
  VOID,
  arrayOf,
  canConvertToDyn,
  isUnitType,
} from "../../../ir/ir.js";

const str = (value: string, loc: SrcLoc): IrExpr => ({ kind: "strLit", value, type: STRING, loc });

/** `Type(target) is Object`: objects and functions, never null. This is the
 * test every Reflect member applies before its operation, answering Node's
 * TypeError when it fails. */
function isObjectTarget(target: IrExpr, loc: SrcLoc): IrExpr {
  return {
    kind: "logical",
    op: "||",
    left: { kind: "dynTest", test: "function", value: target, type: BOOL, loc },
    right: {
      kind: "logical",
      op: "&&",
      left: { kind: "dynTest", test: "object", value: target, type: BOOL, loc },
      right: { kind: "dynTest", test: "null", negated: true, value: target, type: BOOL, loc },
      type: BOOL,
      loc,
    },
    type: BOOL,
    loc,
  };
}

/** Node's TypeError for a Reflect target that is not an object. */
function nonObjectThrow(member: string, type: IrType, loc: SrcLoc): IrExpr {
  return nodeThrowExpr(1, "", `Reflect.${member} called on non-object`, type, loc);
}

/** Evaluates `node` once into a hidden checked-dynamic local and runs
 * `operation` on it when it is an object, throwing `Reflect.<member>`'s
 * non-object TypeError otherwise. The same shape the member values use. */
function withObjectTarget(
  lowerer: Lowerer,
  member: string,
  node: ts.Expression,
  resultType: IrType,
  loc: SrcLoc,
  operation: (target: IrExpr) => IrExpr,
  prelude: IrStmt[] = [],
): IrExpr {
  const local = lowerer.declareHiddenLocal("%reflectTarget", DYN);
  const target = varRef(local.id, DYN, loc);
  return {
    kind: "seqExpr",
    stmts: [
      {
        kind: "varDecl",
        localId: local.id,
        init: lowerer.lowerExprExpecting(node, DYN),
        loc,
      },
      ...prelude,
    ],
    result: {
      kind: "ternary",
      cond: isObjectTarget(target, loc),
      then: operation(target),
      else_: nonObjectThrow(member, resultType, loc),
      type: resultType,
      loc,
    },
    type: resultType,
    loc,
  };
}

/** The value the hidden actual-argument array holds at `index`, or undefined
 * past its length: a member value sees only the arguments its caller
 * passed, exactly like Node's own function. */
const actualArgument = (args: IrExpr, index: number, loc: SrcLoc): IrExpr => ({
  kind: "dynKeyGet",
  value: args,
  key: str(String(index), loc),
  type: DYN,
  loc,
});

/** How many arguments the caller actually passed (`arguments.length`); a
 * member whose receiver defaults only when the argument is ABSENT reads
 * this (`Reflect.get(t, k)` vs `Reflect.get(t, k, undefined)`). */
const actualArity = (args: IrExpr, loc: SrcLoc): IrExpr => ({
  kind: "dynCheck",
  value: { kind: "dynKeyGet", value: args, key: str("length", loc), type: DYN, loc },
  type: F64,
  loc,
});

const arityAtLeast = (args: IrExpr, count: number, loc: SrcLoc): IrExpr => ({
  kind: "bin",
  op: ">=",
  left: actualArity(args, loc),
  right: { kind: "numLit", value: count, type: F64, loc },
  type: BOOL,
  loc,
});

/** One Reflect member as a function value. `arguments` is the hidden
 * actual-argument array (argumentsAll), so the closure sees the arity its
 * caller used; `build` declares the locals it needs. The boxed value keeps
 * Node's name and length and stays checked-dynamic, so calls through it
 * convert arguments the way Node's own member function does. */
function reflectMemberFunction(
  lowerer: Lowerer,
  member: string,
  ret: IrType,
  length: number,
  loc: SrcLoc,
  build: (args: IrExpr, locals: IrLocal[]) => IrStmt[],
): IrExpr {
  const name = `%builtin.Reflect.${member}`;
  if (lowerer.liftedFnNamed(name) === undefined) {
    const locals: IrLocal[] = [{ id: "args", name: "args", type: DYN, mutable: false }];
    const body = build(varRef("args", DYN, loc), locals);
    lowerer.liftedFns.push({
      name,
      // The one parameter is the hidden actual-argument array (argumentsAll):
      // the member declares none, and reads every argument from it.
      params: [{ localId: "args", name: "args", type: DYN }],
      returnType: ret,
      locals,
      body,
      loc,
    });
  }
  return {
    kind: "dynFrom",
    value: {
      kind: "closure",
      fnName: name,
      captures: [],
      type: { kind: "func", params: [], ret, rest: true, argumentsAll: true },
      loc,
    },
    fnName: member,
    fnLength: length,
    type: DYN,
    loc,
  };
}

/** The runtime TypeErrors that mean setPrototypeOf was REJECTED, where
 * Reflect answers false but Object throws. Every other failure (a primitive
 * target, a user trap's own error) keeps its throw. */
const SET_PROTOTYPE_REJECTIONS: readonly string[] = [
  "Cyclic __proto__ value",
  "Cannot set prototype of a non-extensible object",
];

/** Runs `attempt`, which returns from the lifted function on success, and
 * answers false instead when it threw one of `rejections` (a TypeError with
 * that message, the split Object's throwing form and Reflect's false form
 * share). Any other failure is rethrown with its original payload. */
function answerFalseOnRejection(
  locals: IrLocal[],
  loc: SrcLoc,
  attempt: IrStmt[],
  rejections: readonly string[],
): IrStmt {
  const error: IrLocal = {
    id: "%reflectError",
    name: "%reflectError",
    type: CAUGHT,
    mutable: false,
  };
  const caught: IrLocal = {
    id: "%reflectCaught",
    name: "%reflectCaught",
    type: DYN,
    mutable: false,
  };
  const name: IrLocal = {
    id: "%reflectErrorName",
    name: "%reflectErrorName",
    type: STRING,
    mutable: false,
  };
  const message: IrLocal = {
    id: "%reflectErrorMessage",
    name: "%reflectErrorMessage",
    type: STRING,
    mutable: false,
  };
  locals.push(error, caught, name, message);
  const field = (key: string): IrExpr => ({
    kind: "libCall",
    fn: "dyn.toStringCoerce",
    args: [
      {
        kind: "dynKeyGet",
        key: str(key, loc),
        value: varRef(caught.id, DYN, loc),
        type: DYN,
        loc,
      },
    ],
    type: STRING,
    loc,
  });
  const matches = rejections.map((prefix): IrExpr => ({
    kind: "strIntrinsic",
    method: "startsWith",
    receiver: varRef(message.id, STRING, loc),
    args: [str(prefix, loc)],
    type: BOOL,
    loc,
  }));
  const anyMatch = matches.reduce((left, right) => ({
    kind: "logical",
    op: "||",
    left,
    right,
    type: BOOL,
    loc,
  }));
  return {
    kind: "tryCatch",
    tryBody: attempt,
    catchBody: [
      {
        kind: "varDecl",
        localId: caught.id,
        init: { kind: "caughtToDyn", value: varRef(error.id, CAUGHT, loc), type: DYN, loc },
        loc,
      },
      {
        kind: "if",
        // A thrown primitive has no fields to read; it is not a rejection.
        cond: isObjectTarget(varRef(caught.id, DYN, loc), loc),
        then: [
          { kind: "varDecl", localId: name.id, init: field("name"), loc },
          { kind: "varDecl", localId: message.id, init: field("message"), loc },
          {
            kind: "if",
            cond: {
              kind: "logical",
              op: "&&",
              left: {
                kind: "strEq",
                negated: false,
                left: varRef(name.id, STRING, loc),
                right: str("TypeError", loc),
                type: BOOL,
                loc,
              },
              right: anyMatch,
              type: BOOL,
              loc,
            },
            then: [
              { kind: "return", value: { kind: "boolLit", value: false, type: BOOL, loc }, loc },
            ],
            else_: null,
            loc,
          },
        ],
        else_: null,
        loc,
      },
      { kind: "rethrow", localId: error.id, loc },
    ],
    catchLocalId: error.id,
    finallyBody: null,
    loc,
  };
}

/** The function value of the Reflect member `member`, or null for a member
 * whose call form this file does not model. */
export function reflectMemberValue(lowerer: Lowerer, member: string, loc: SrcLoc): IrExpr | null {
  const memberLocal = (locals: IrLocal[], ident: string, label: string): IrExpr => {
    locals.push({ id: ident, name: label, type: DYN, mutable: false });
    return varRef(ident, DYN, loc);
  };
  // The target check every guarded member shares, after reading argument 0.
  const guard = (target: IrExpr): IrStmt => ({
    kind: "if",
    cond: {
      kind: "unary",
      op: "!",
      operand: isObjectTarget(target, loc),
      type: BOOL,
      loc,
    },
    then: [{ kind: "exprStmt", expr: nonObjectThrow(member, VOID, loc), loc }],
    else_: null,
    loc,
  });
  switch (member) {
    case "construct":
      // The member as a value (`const construct = Reflect.construct`, React's
      // feature test — where `newTarget` is the third argument's PRESENCE):
      // the same checked-dynamic construction the direct call lowers to.
      return reflectMemberFunction(lowerer, member, DYN, 2, loc, (args, locals) => {
        const target = memberLocal(locals, "t.0", "target");
        const list = memberLocal(locals, "l.0", "list");
        const newTarget = memberLocal(locals, "n.0", "newTarget");
        return [
          { kind: "varDecl", localId: "t.0", init: actualArgument(args, 0, loc), loc },
          { kind: "varDecl", localId: "l.0", init: actualArgument(args, 1, loc), loc },
          { kind: "varDecl", localId: "n.0", init: actualArgument(args, 2, loc), loc },
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn: "dyn.reflectConstruct",
              args: [target, list, newTarget, arityAtLeast(args, 3, loc)],
              type: DYN,
              loc,
            },
            loc,
          },
        ];
      });
    case "isExtensible":
      // The handle-aware query: the target arrives untyped, so it may be a
      // native handle whose integrity the handle property table tracks (a
      // program that adds own properties to handles installs it). The plain
      // dyn.isExtensible entry answers false for every handle; the query
      // answers from the table, and refuses a handle whose integrity nothing
      // tracks, as Object.isExtensible does.
      return reflectMemberFunction(lowerer, member, BOOL, 1, loc, (args, locals) => {
        const target = memberLocal(locals, "t.0", "target");
        return [
          { kind: "varDecl", localId: "t.0", init: actualArgument(args, 0, loc), loc },
          guard(target),
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn: "dyn.isExtensibleQuery",
              args: [target],
              type: BOOL,
              loc,
            },
            loc,
          },
        ];
      });
    case "preventExtensions":
      // The member function can prevent extensions of any untyped value it
      // is passed, so the program keeps integrity words on untyped values
      // (as Object.freeze as a value does).
      lowerer.untypedIntegrity = true;
      return reflectMemberFunction(lowerer, member, BOOL, 1, loc, (args, locals) => {
        const target = memberLocal(locals, "t.0", "target");
        return [
          { kind: "varDecl", localId: "t.0", init: actualArgument(args, 0, loc), loc },
          guard(target),
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "dyn.preventExtensions",
              args: [target],
              type: DYN,
              loc,
            },
            loc,
          },
          { kind: "return", value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
        ];
      });
    case "getOwnPropertyDescriptor":
      return reflectMemberFunction(lowerer, member, DYN, 2, loc, (args, locals) => {
        const target = memberLocal(locals, "t.0", "target");
        return [
          { kind: "varDecl", localId: "t.0", init: actualArgument(args, 0, loc), loc },
          guard(target),
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn: "dyn.getOwnPropertyDescriptor",
              args: [target, actualArgument(args, 1, loc)],
              type: DYN,
              loc,
            },
            loc,
          },
        ];
      });
    case "has":
      return reflectMemberFunction(lowerer, member, BOOL, 2, loc, (args, locals) => {
        const target = memberLocal(locals, "t.0", "target");
        return [
          { kind: "varDecl", localId: "t.0", init: actualArgument(args, 0, loc), loc },
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "dyn.reflectHasTarget",
              args: [target],
              type: VOID,
              loc,
            },
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn: "dyn.hasKeyComputed",
              args: [target, actualArgument(args, 1, loc)],
              type: BOOL,
              loc,
            },
            loc,
          },
        ];
      });
    case "deleteProperty":
      return reflectMemberFunction(lowerer, member, BOOL, 2, loc, (args, locals) => {
        const target = memberLocal(locals, "t.0", "target");
        return [
          { kind: "varDecl", localId: "t.0", init: actualArgument(args, 0, loc), loc },
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn: "dyn.reflectDeleteProperty",
              args: [target, actualArgument(args, 1, loc)],
              type: BOOL,
              loc,
            },
            loc,
          },
        ];
      });
    case "get":
      return reflectMemberFunction(lowerer, member, DYN, 2, loc, (args, locals) => {
        const target = memberLocal(locals, "t.0", "target");
        const receiver = memberLocal(locals, "r.0", "receiver");
        return [
          { kind: "varDecl", localId: "t.0", init: actualArgument(args, 0, loc), loc },
          {
            kind: "varDecl",
            localId: "r.0",
            init: {
              kind: "ternary",
              cond: arityAtLeast(args, 3, loc),
              then: actualArgument(args, 2, loc),
              else_: target,
              type: DYN,
              loc,
            },
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn: "dyn.reflectGet",
              args: [target, actualArgument(args, 1, loc), receiver],
              type: DYN,
              loc,
            },
            loc,
          },
        ];
      });
    case "set":
      return reflectMemberFunction(lowerer, member, BOOL, 3, loc, (args, locals) => {
        const target = memberLocal(locals, "t.0", "target");
        const receiver = memberLocal(locals, "r.0", "receiver");
        return [
          { kind: "varDecl", localId: "t.0", init: actualArgument(args, 0, loc), loc },
          {
            kind: "varDecl",
            localId: "r.0",
            init: {
              kind: "ternary",
              cond: arityAtLeast(args, 4, loc),
              then: actualArgument(args, 3, loc),
              else_: target,
              type: DYN,
              loc,
            },
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn: "dyn.reflectSet",
              args: [target, actualArgument(args, 1, loc), actualArgument(args, 2, loc), receiver],
              type: BOOL,
              loc,
            },
            loc,
          },
        ];
      });
    case "apply":
      // Node's order: the target must be callable, then the list must be an
      // object, and only then is the list read. The runtime entry of the
      // direct call builds the list from any array-like and calls the target
      // with the receiver as `this`; it takes a missing list as empty, which
      // is Function.prototype.apply's rule and not Reflect.apply's, so both
      // checks happen here.
      return reflectMemberFunction(lowerer, member, DYN, 3, loc, (args, locals) => {
        const target = memberLocal(locals, "t.0", "target");
        const list = memberLocal(locals, "l.0", "list");
        const is = (test: "function" | "null" | "object" | "symbol", value: IrExpr): IrExpr => ({
          kind: "dynTest",
          test,
          value,
          type: BOOL,
          loc,
        });
        const throwTypeError = (message: IrExpr): IrStmt => ({
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "error.nodeThrow",
            args: [{ kind: "numLit", value: 1, type: F64, loc }, str("", loc), message],
            type: VOID,
            loc,
          },
          loc,
        });
        const when = (cond: IrExpr, then: IrStmt[]): IrStmt => ({
          kind: "if",
          cond,
          then,
          else_: null,
          loc,
        });
        const not = (operand: IrExpr): IrExpr => ({
          kind: "unary",
          op: "!",
          operand,
          type: BOOL,
          loc,
        });
        const concat = (left: IrExpr, right: IrExpr): IrExpr => ({
          kind: "strConcat",
          left,
          right,
          type: STRING,
          loc,
        });
        const called = "Function.prototype.apply was called on ";
        return [
          { kind: "varDecl", localId: "t.0", init: actualArgument(args, 0, loc), loc },
          { kind: "varDecl", localId: "l.0", init: actualArgument(args, 2, loc), loc },
          when(not(is("function", target)), [
            when(is("null", target), [
              throwTypeError(str(`${called}null, which is null and not a function`, loc)),
            ]),
            // An object or a symbol: Node names it the way V8 prints a value
            // in a message (`#<Shelf>`, `[object Array]`), which nothing
            // here renders; the TypeError keeps the runtime's wording for a
            // receiver of Function.prototype.apply that is not callable.
            when(
              {
                kind: "logical",
                op: "||",
                left: is("object", target),
                right: is("symbol", target),
                type: BOOL,
                loc,
              },
              [throwTypeError(str(`${called}a non-callable value`, loc))],
            ),
            throwTypeError(
              concat(
                concat(
                  concat(
                    concat(str(called, loc), {
                      kind: "libCall",
                      fn: "dyn.toStringCoerce",
                      args: [target],
                      type: STRING,
                      loc,
                    }),
                    str(", which is a ", loc),
                  ),
                  { kind: "libCall", fn: "dyn.typeof", args: [target], type: STRING, loc },
                ),
                str(" and not a function", loc),
              ),
            ),
          ]),
          when(not(isObjectTarget(list, loc)), [
            throwTypeError(str("CreateListFromArrayLike called on non-object", loc)),
          ]),
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn: "dyn.reflectApply",
              args: [target, actualArgument(args, 1, loc), list],
              type: DYN,
              loc,
            },
            loc,
          },
        ];
      });
    case "defineProperty":
      // Reflect.defineProperty is Object.defineProperty that answers false
      // where the Object operation throws for a REJECTED definition (a
      // non-extensible target, a non-configurable property's incompatible
      // descriptor, a falsish Proxy trap) and still throws for an invalid
      // descriptor or an unsupported target, Node's split too. The runtime
      // records which TypeErrors its throwing form raises for a rejection,
      // so a user error with similar text propagates unchanged.
      return reflectMemberFunction(lowerer, member, BOOL, 3, loc, (args, locals): IrStmt[] => {
        const target = memberLocal(locals, "t.0", "target");
        return [
          { kind: "varDecl", localId: "t.0", init: actualArgument(args, 0, loc), loc },
          guard(target),
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn: "dyn.reflectDefineProperty",
              args: [target, actualArgument(args, 1, loc), actualArgument(args, 2, loc)],
              type: BOOL,
              loc,
            },
            loc,
          },
        ];
      });
    case "setPrototypeOf":
      // The wrapper's target is a checked-dynamic value, so it can be an
      // array of any element kind: stamp every kind before the program runs.
      // Each array of a stamped kind is born with the collector header, and
      // the prototype it stores is a traced edge the collector walks.
      for (const kind of [0, 1, 2, 3, 4, 5]) lowerer.prototypeArrayKinds.add(kind);
      // Reflect.setPrototypeOf's order: a primitive target throws, then a
      // primitive prototype throws (the runtime's own TypeError), an
      // unchanged prototype answers true (touching nothing, so a
      // non-extensible target and Object.prototype itself are fine), and a
      // change answers false where Object.setPrototypeOf throws for a
      // non-extensible target or a cyclic link.
      return reflectMemberFunction(lowerer, member, BOOL, 2, loc, (args, locals): IrStmt[] => {
        const target = memberLocal(locals, "t.0", "target");
        const prototype = memberLocal(locals, "p.0", "prototype");
        const invalidPrototype: IrExpr = {
          kind: "logical",
          op: "&&",
          left: {
            kind: "unary",
            op: "!",
            operand: isObjectTarget(prototype, loc),
            type: BOOL,
            loc,
          },
          right: {
            kind: "dynTest",
            test: "null",
            negated: true,
            value: prototype,
            type: BOOL,
            loc,
          },
          type: BOOL,
          loc,
        };
        return [
          { kind: "varDecl", localId: "t.0", init: actualArgument(args, 0, loc), loc },
          guard(target),
          { kind: "varDecl", localId: "p.0", init: actualArgument(args, 1, loc), loc },
          {
            kind: "if",
            cond: invalidPrototype,
            then: [
              {
                kind: "exprStmt",
                expr: {
                  kind: "libCall",
                  fn: "dyn.setPrototype",
                  args: [target, prototype],
                  type: DYN,
                  loc,
                },
                loc,
              },
            ],
            else_: null,
            loc,
          },
          // An unchanged prototype answers true without touching the
          // target (a non-extensible object, even Object.prototype itself).
          // A Proxy target skips this shortcut: its setPrototypeOf trap
          // runs even when the prototype is unchanged.
          {
            kind: "if",
            cond: {
              kind: "libCall",
              fn: "util.typeIs",
              args: [target, str("isProxy", loc)],
              type: BOOL,
              loc,
            },
            then: [],
            else_: [
              {
                kind: "if",
                cond: {
                  kind: "libCall",
                  fn: "dyn.sameValue",
                  args: [
                    prototype,
                    {
                      kind: "libCall",
                      fn: "dyn.getPrototype",
                      args: [target],
                      type: DYN,
                      loc,
                    },
                  ],
                  type: BOOL,
                  loc,
                },
                then: [
                  {
                    kind: "return",
                    value: { kind: "boolLit", value: true, type: BOOL, loc },
                    loc,
                  },
                ],
                else_: null,
                loc,
              },
            ],
            loc,
          },
          answerFalseOnRejection(
            locals,
            loc,
            [
              {
                kind: "exprStmt",
                expr: {
                  kind: "libCall",
                  fn: "dyn.setPrototype",
                  args: [target, prototype],
                  type: DYN,
                  loc,
                },
                loc,
              },
              { kind: "return", value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
            ],
            SET_PROTOTYPE_REJECTIONS,
          ),
        ];
      });
    case "getPrototypeOf":
      // The direct call's two steps: Reflect's TypeError for a primitive
      // target, then the prototype edge of the checked-dynamic view.
      return reflectMemberFunction(lowerer, member, DYN, 1, loc, (args, locals) => {
        const target = memberLocal(locals, "t.0", "target");
        return [
          { kind: "varDecl", localId: "t.0", init: actualArgument(args, 0, loc), loc },
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "dyn.reflectGetPrototypeTarget",
              args: [target],
              type: VOID,
              loc,
            },
            loc,
          },
          {
            kind: "return",
            value: { kind: "libCall", fn: "dyn.getPrototype", args: [target], type: DYN, loc },
            loc,
          },
        ];
      });
    case "ownKeys": {
      const value = lowerer.lowerNativeCallableValue(
        {
          fn: "dyn.ownKeys",
          params: [DYN],
          result: DYN,
          valueParams: [{ mode: "required", type: DYN }],
        },
        "Reflect.ownKeys",
        loc,
      )!;
      return { kind: "dynFrom", value, fnName: "ownKeys", type: DYN, loc };
    }
    default:
      return null;
  }
}

/** Object.getPrototypeOf / Reflect.getPrototypeOf (and their setPrototypeOf
 * twins) over a dyn-convertible value: the checked-dynamic prototype edge,
 * so a class instance, plain object, function or array all answer Node's
 * prototype of their boxed view. The identity-only flag marks a producer
 * the runtime can answer without materializing the prototype (a `===`).
 * Null when the value has no checked-dynamic form (the caller's fence). */
/** The SCR_ELEM_* kind a native array of `elem` allocates as (the runtime's
 * scr_arr_new kind argument; anything else is SCR_ELEM_REF). */
function arrayElemKindNumber(elem: IrType): number {
  switch (elem.kind) {
    case "f64":
      return 0;
    case "bool":
      return 1;
    case "string":
      return 2;
    case "array":
      return 3;
    case "bytes":
      return 4;
    default:
      return 5;
  }
}

/** `Object.getPrototypeOf(value) === Object.prototype`, and its `!==`, with
 * parentheses around either side: the plain-object test programs write
 * (ui-sdk's `isRecord`). Answering the whole comparison keeps a primitive, a
 * Date, an array or a class instance's view out of the prototype edge, which
 * has no prototype object for those and refused at run time. Null when the
 * comparison is not this shape. */
export function plainObjectPrototypeComparison(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  loc: SrcLoc,
): IrExpr | null {
  const op = expr.operatorToken.kind;
  const equals = op === ts.SyntaxKind.EqualsEqualsEqualsToken;
  if (!equals && op !== ts.SyntaxKind.ExclamationEqualsEqualsToken) return null;
  const call =
    prototypeOfCallIn(lowerer, expr.left, expr.right) ??
    prototypeOfCallIn(lowerer, expr.right, expr.left);
  if (call === null) return null;
  let object = lowerer.lowerExpr(call.arguments.nodes[0]!);
  if (
    object.type.kind !== "dyn" &&
    canConvertToDyn(
      object.type,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  )
    object = lowerer.coerceInto(call.arguments.nodes[0]!, object, DYN);
  if (object.type.kind !== "dyn") return null;
  // A record's or array's checked view is rebuilt from the native value every
  // time it is boxed, so a boxing that copies it would miss a prototype
  // Object.setPrototypeOf gave it: the question views the live receiver.
  if (
    object.kind === "dynFrom" &&
    (object.value.type.kind === "record" || object.value.type.kind === "array")
  )
    object.liveRef = true;
  const test: IrExpr = {
    kind: "libCall",
    fn: "dyn.isPlainObject",
    args: [object],
    type: BOOL,
    loc,
  };
  return equals ? test : { kind: "unary", op: "!", operand: test, type: BOOL, loc };
}

/** The `Object.getPrototypeOf(arg)` call on `side`, when `other` is
 * `Object.prototype`. */
function prototypeOfCallIn(
  lowerer: Lowerer,
  side: ts.Expression,
  other: ts.Expression,
): ts.CallExpression | null {
  let node: ts.Node = side;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (!ts.isCallExpression(node) || node.arguments.nodes.length !== 1) return null;
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "getPrototypeOf") return null;
  if (stdlibGlobalNameOf(lowerer, callee.expression) !== "Object") return null;
  let read = other;
  while (ts.isParenthesizedExpression(read)) read = read.expression;
  if (!ts.isPropertyAccessExpression(read) || read.name.text !== "prototype") return null;
  return stdlibGlobalNameOf(lowerer, read.expression) === "Object" ? node : null;
}

/** Whether the checker types `node` as the standard library's Date
 * interface itself — not a subclass, a union, or a program's own class of
 * that name — so the value is a native Date in whatever compiled form. */
function stdlibDateValue(lowerer: Lowerer, node: ts.Expression): boolean {
  const symbol = lowerer.typeOf(node).getSymbol();
  return (
    symbol !== undefined &&
    ts.symbolName(symbol) === "Date" &&
    symbol.declarations.some(
      (d) => ts.isInterfaceDeclaration(d) && lowerer.isStdlibFile(d.getSourceFile()),
    )
  );
}

/** Reflect.getPrototypeOf's refusal of a target that is not an object, which
 * Object.getPrototypeOf does not make: it boxes the primitive instead. */
function primitiveTargetRefusal(target: IrExpr, loc: SrcLoc): IrStmt {
  return {
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "dyn.reflectGetPrototypeTarget",
      args: [target],
      type: VOID,
      loc,
    },
    loc,
  };
}

/** `answer` over the checked-dynamic target, binding it once when the refusal
 * or a statement before the answer needs it, so Reflect refuses a primitive
 * target whichever edge answers. */
function checkedPrototypeAnswer(
  lowerer: Lowerer,
  value: IrExpr,
  loc: SrcLoc,
  rejectPrimitiveTarget: boolean,
  answer: (target: IrExpr) => IrExpr,
  options: { localName?: string; before?: IrStmt[] } = {},
): IrExpr {
  const before = options.before ?? [];
  if (!rejectPrimitiveTarget && before.length === 0) return answer(value);
  const local = lowerer.declareHiddenLocal(options.localName ?? "%reflectProtoTarget", DYN);
  const target = varRef(local.id, DYN, loc);
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: local.id, init: value, loc },
      ...(rejectPrimitiveTarget ? [primitiveTargetRefusal(target, loc)] : []),
      ...before,
    ],
    result: answer(target),
    type: DYN,
    loc,
  };
}

export function lowerPrototypeReflectionCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  member: "getPrototypeOf" | "setPrototypeOf",
  loc: SrcLoc,
  rejectPrimitiveTarget = false,
): IrExpr | null {
  let object = lowerer.lowerExpr(call.arguments.nodes[0]!);
  if (member === "getPrototypeOf" && stdlibDateValue(lowerer, call.arguments.nodes[0]!)) {
    return checkedPrototypeAnswer(
      lowerer,
      lowerer.coerceToExpected(object, DYN),
      loc,
      rejectPrimitiveTarget,
      (target) => ({ kind: "libCall", fn: "dyn.getPrototype", args: [target], type: DYN, loc }),
      {
        localName: "%prototypeTarget",
        before: [
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "dyn.stdlibPrototype",
              args: [str("Date", loc)],
              type: DYN,
              loc,
            },
            loc,
          },
        ],
      },
    );
  }
  // A generator object's prototype has no value here; the runtime refuses the
  // edge by name, as it did before the checked-dynamic generator capsule
  // existed (which would otherwise answer a null prototype or a wrapper).
  if (member === "getPrototypeOf" && object.type.kind === "generator") {
    const name = "%getPrototypeOf.generatorFence";
    if (lowerer.liftedFnNamed(name) === undefined)
      lowerer.liftedFns.push({
        name,
        params: [],
        returnType: DYN,
        locals: [],
        loc,
        body: [
          {
            kind: "runtimeFence",
            code: "SC2020",
            message: "Object.getPrototypeOf on this value is not supported yet",
            loc,
          },
        ],
      });
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: object, loc }],
      result: { kind: "call", callee: name, args: [], type: DYN, loc },
      type: DYN,
      loc,
    };
  }
  // The runtime's getPrototypeOf refuses a built-in constructor's function
  // value when it runs (another function answers once the program has set
  // its prototype): the build names the statement (SC6015).
  if (
    member === "getPrototypeOf" &&
    (object.type.kind === "func" || object.type.kind === "dyn") &&
    lowerer.holdsBuiltinConstructor(call.arguments.nodes[0]!)
  )
    lowerer.noteDeferredRefusal(
      call,
      "Object.getPrototypeOf of a held built-in constructor is not supported yet",
      "ask `typeof value` where the question is whether the value is a function",
    );
  if (object.type.kind === "func") {
    const fnName = jsFuncNameOf(call.arguments.nodes[0]!, lowerer);
    object = {
      kind: "dynFrom",
      value: object,
      type: DYN,
      loc,
      ...(fnName !== null ? { fnName } : {}),
    };
  }
  // A JavaScript source asks about a native Set, Map, WeakMap or WeakSet:
  // the runtime answers %<Class>.prototype% so Symbol.toStringTag and the
  // prototype's methods are reachable (a typed source keeps the refusal
  // below). The weak collections live in checked-dynamic storage, so their
  // argument is already a dynamic handle; the runtime dispatches on it.
  if (
    member === "getPrototypeOf" &&
    isJsSourceFile(ts.getSourceFileOfNode(call)) &&
    (object.type.kind === "set" ||
      object.type.kind === "map" ||
      (object.type.kind === "dyn" &&
        lowerer.weakCollectionNamesOf(lowerer.typeOf(call.arguments.nodes[0]!)) !== null))
  ) {
    const boxed = lowerer.coerceInto(call.arguments.nodes[0]!, object, DYN);
    if (boxed.type.kind === "dyn")
      return checkedPrototypeAnswer(lowerer, boxed, loc, rejectPrimitiveTarget, (target) => ({
        kind: "libCall",
        fn: "dyn.collectionGetPrototype",
        args: [target],
        type: DYN,
        loc,
      }));
  }
  if (
    object.type.kind !== "dyn" &&
    canConvertToDyn(
      object.type,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  )
    object = lowerer.coerceInto(call.arguments.nodes[0]!, object, DYN);
  if (object.type.kind !== "dyn") return null;
  // The prototype a record or array carries lives on the receiver itself,
  // not on a copy of it, so both reads box the live value. Setting one also
  // records the array's element kind: every array of a kind the program
  // prototypes is born with the collector header, so the reference the array
  // owns is an edge the collector walks.
  if (
    object.kind === "dynFrom" &&
    (object.value.type.kind === "record" || object.value.type.kind === "array")
  )
    object.liveRef = true;
  // The array keeps the prototype on its own metadata, and the reference is
  // only visible to the collector when the array carries the header: the
  // kinds the program prototypes are stamped before the program runs. A
  // receiver held as a checked-dynamic value (or a union that can hold an
  // array) can be an array of any kind, so every kind is stamped.
  if (member === "setPrototypeOf") {
    const receiverType = object.kind === "dynFrom" ? object.value.type : null;
    if (receiverType?.kind === "array")
      lowerer.prototypeArrayKinds.add(arrayElemKindNumber(receiverType.elem));
    else if (
      receiverType === null ||
      (receiverType.kind === "union" &&
        (lowerer.unions.get(receiverType.unionId)?.arms.some((arm) => arm.kind === "array") ??
          false))
    )
      for (const kind of [0, 1, 2, 3, 4, 5]) lowerer.prototypeArrayKinds.add(kind);
  }
  if (member === "getPrototypeOf") {
    let parent: ts.Node | undefined = call.parent;
    while (parent && ts.isParenthesizedExpression(parent)) parent = parent.parent;
    const identityOnly =
      !!parent &&
      ts.isBinaryExpression(parent) &&
      [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(
        parent.operatorToken.kind,
      );
    return checkedPrototypeAnswer(lowerer, object, loc, rejectPrimitiveTarget, (target) => ({
      kind: "libCall",
      fn: "dyn.getPrototype",
      args: [target],
      type: DYN,
      loc,
      ...(identityOnly ? { prototypeIdentityOnly: true as const } : {}),
    }));
  }
  const prototype = lowerer.lowerExprExpecting(call.arguments.nodes[1]!, DYN);
  if (prototype.type.kind !== "dyn") return null;
  return { kind: "libCall", fn: "dyn.setPrototype", args: [object, prototype], type: DYN, loc };
}

/** Reflect.ownKeys uses native computed-key reflection. Reflect.apply(target,
 * thisArg, argsList) where the TARGET is a builtin
 * rest-parameter table fn (path.join / path.resolve — test/common
 * fixtures.js's fixturesPath forwards its rest args exactly this way):
 * the packed libCall over a validated string[] extraction of argsList.
 * The builtins ignore the receiver, so thisArg must be an effect-free
 * spelling (`this`, an identifier, a unit literal) whose dropped
 * evaluation is unobservable; every other Reflect.apply keeps the
 * fence. Null when this isn't a supported Reflect call. */
export function lowerReflectCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (
    !call.questionDotToken &&
    !access.questionDotToken &&
    lowerer.stdlibGlobalMember(access, "Reflect") === "ownKeys" &&
    call.arguments.nodes.length === 1 &&
    !ts.isSpreadElement(call.arguments.nodes[0]!)
  ) {
    return {
      kind: "libCall",
      fn: "dyn.ownKeys",
      args: [lowerer.lowerExprExpecting(call.arguments.nodes[0]!, DYN)],
      type: DYN,
      loc: locOf(call),
    };
  }
  if (call.questionDotToken) return null;
  const reflectMember = lowerer.stdlibGlobalMember(access, "Reflect");
  if (reflectMember === "defineProperty" && !call.arguments.nodes.some(ts.isSpreadElement)) {
    const envDefine = lowerProcessEnvDefineProperty(lowerer, call, true);
    if (envDefine !== null) return envDefine;
  }
  // Reflect.construct, Reflect.defineProperty and Reflect.setPrototypeOf as
  // direct calls: the same closure the member answers as a value, so the
  // arity rules, target checks and false-for-a-rejected-operation answer
  // cannot drift apart from it.
  if (
    (reflectMember === "construct" ||
      reflectMember === "defineProperty" ||
      reflectMember === "setPrototypeOf") &&
    !call.arguments.nodes.some(ts.isSpreadElement)
  ) {
    const loc = locOf(call);
    const value = reflectMemberValue(lowerer, reflectMember, loc);
    if (value !== null) {
      const invoked: IrExpr = {
        kind: "dynCall",
        callee: value,
        calleeName: `Reflect.${reflectMember}`,
        args: call.arguments.nodes.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
        type: DYN,
        loc,
      };
      return reflectMember === "construct"
        ? invoked
        : { kind: "dynCheck", value: invoked, type: BOOL, loc };
    }
  }
  // Reflect.getPrototypeOf(target) — the prototype object of the target's
  // checked-dynamic view, exactly Object.getPrototypeOf's answer.
  if (
    reflectMember === "getPrototypeOf" &&
    call.arguments.nodes.length === 1 &&
    !ts.isSpreadElement(call.arguments.nodes[0]!)
  ) {
    return lowerPrototypeReflectionCall(lowerer, call, "getPrototypeOf", locOf(call), true);
  }
  // Reflect.isExtensible / preventExtensions over an object target: the
  // Object operation, behind Reflect's non-object TypeError.
  // preventExtensions answers Node's boolean rather than the runtime's
  // object.
  if (
    (reflectMember === "isExtensible" || reflectMember === "preventExtensions") &&
    call.arguments.nodes.length === 1 &&
    !ts.isSpreadElement(call.arguments.nodes[0]!)
  ) {
    const target = call.arguments.nodes[0]!;
    if (reflectMember === "isExtensible")
      return withObjectTarget(lowerer, reflectMember, target, BOOL, locOf(call), (object) => ({
        kind: "libCall",
        // The target is a checked-dynamic value, so the handle-aware query
        // answers a native handle from the handle property table (and
        // refuses one nothing tracks) instead of the plain entry's false for
        // every handle.
        fn: "dyn.isExtensibleQuery",
        args: [object],
        type: BOOL,
        loc: locOf(call),
      }));
    // The target can be any untyped value the program holds, so hierarchies
    // reachable that way keep integrity words (as Object.preventExtensions's
    // untyped form does).
    noteUntypedIntegrity(lowerer, target);
    return withObjectTarget(lowerer, reflectMember, target, BOOL, locOf(call), (object) => ({
      kind: "seqExpr",
      stmts: [
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "dyn.preventExtensions",
            args: [object],
            type: DYN,
            loc: locOf(call),
          },
          loc: locOf(call),
        },
      ],
      result: { kind: "boolLit", value: true, type: BOOL, loc: locOf(call) },
      type: BOOL,
      loc: locOf(call),
    }));
  }
  // Reflect.has(target, key) — the `in` operator's presence query over
  // the target's checked-dynamic view (own and inherited names, proxy
  // `has` traps included). A primitive target is Node's TypeError
  // ("Reflect.has called on non-object"): a statically primitive target
  // is refused, and a target held as any, unknown or a union is checked
  // at run time (dyn.reflectHasTarget).
  if (
    reflectMember === "has" &&
    call.arguments.nodes.length === 2 &&
    !call.arguments.nodes.some(ts.isSpreadElement)
  ) {
    const loc = locOf(call);
    // The global object answers `in` through its own presence query
    // (lowerInGlobalObject): Reflect.has is the same question.
    {
      const inGlobal = lowerInGlobalObject(
        lowerer,
        call.arguments.nodes[1]!,
        call.arguments.nodes[0]!,
        loc,
      );
      if (inGlobal !== null) return inGlobal;
    }
    const target = lowerer.lowerExpr(call.arguments.nodes[0]!);
    const primitive =
      isUnitType(target.type) ||
      ["bool", "f64", "string", "bigint", "symbol"].includes(target.type.kind);
    if (primitive)
      lowerer.noLowering(
        "Reflect.has on a primitive target",
        call.arguments.nodes[0]!,
        "Node throws a TypeError for a primitive target; narrow to an object first",
      );
    if (!lowerer.dynConvertible(target.type))
      lowerer.noLowering("Reflect.has on this target", call.arguments.nodes[0]!);
    const key = lowerer.lowerExprExpecting(call.arguments.nodes[1]!, DYN);
    if (target.type.kind !== "dyn" && target.type.kind !== "union") {
      return {
        kind: "libCall",
        fn: "dyn.hasKeyComputed",
        args: [lowerer.coerceToExpected(target, DYN), key],
        type: BOOL,
        loc,
      };
    }
    // A target held as any, unknown or a union may be a primitive at run
    // time: both arguments are evaluated, then the target is checked.
    const targetLocal = lowerer.declareHiddenLocal("%reflectHasTarget", DYN);
    const keyLocal = lowerer.declareHiddenLocal("%reflectHasKey", DYN);
    const targetRef = varRef(targetLocal.id, DYN, loc);
    return {
      kind: "seqExpr",
      stmts: [
        {
          kind: "varDecl",
          localId: targetLocal.id,
          init: lowerer.coerceToExpected(target, DYN),
          loc,
        },
        { kind: "varDecl", localId: keyLocal.id, init: key, loc },
        {
          kind: "exprStmt",
          expr: { kind: "libCall", fn: "dyn.reflectHasTarget", args: [targetRef], type: VOID, loc },
          loc,
        },
      ],
      result: {
        kind: "libCall",
        fn: "dyn.hasKeyComputed",
        args: [targetRef, varRef(keyLocal.id, DYN, loc)],
        type: BOOL,
        loc,
      },
      type: BOOL,
      loc,
    };
  }
  // Reflect.getOwnPropertyDescriptor over checked objects: the Object
  // operation behind Reflect's non-object TypeError (where the Object form
  // boxes a primitive, this one throws).
  if (
    reflectMember === "getOwnPropertyDescriptor" &&
    call.arguments.nodes.length === 2 &&
    !call.arguments.nodes.some(ts.isSpreadElement)
  ) {
    const loc = locOf(call);
    const key = lowerer.declareHiddenLocal("%reflectKey", DYN);
    return withObjectTarget(
      lowerer,
      reflectMember,
      call.arguments.nodes[0]!,
      DYN,
      loc,
      (target) => ({
        kind: "libCall",
        fn: "dyn.getOwnPropertyDescriptor",
        args: [target, varRef(key.id, DYN, loc)],
        type: DYN,
        loc,
      }),
      [
        {
          kind: "varDecl",
          localId: key.id,
          init: lowerer.lowerExprExpecting(call.arguments.nodes[1]!, DYN),
          loc,
        },
      ],
    );
  }
  // Reflect.deleteProperty over a value with a live property table: a
  // checked-dynamic value, or a JavaScript class whose statics are runtime
  // properties of its constructor
  // (`Reflect.deleteProperty(Response, "getResponseState")`).
  if (
    reflectMember === "deleteProperty" &&
    call.arguments.nodes.length === 2 &&
    !call.arguments.nodes.some(ts.isSpreadElement)
  ) {
    const loc = locOf(call);
    let target = lowerer.lowerExpr(call.arguments.nodes[0]!);
    const info =
      target.type.kind === "classval" ? lowerer.classes.get(target.type.className) : undefined;
    // A primitive target throws the TypeError, so it boxes as is.
    const primitive =
      isUnitType(target.type) ||
      ["bool", "f64", "string", "bigint", "symbol"].includes(target.type.kind);
    if (
      primitive ||
      (info !== undefined && hasRuntimeStatics(info) && lowerer.dynConvertible(target.type))
    )
      target = lowerer.coerceToExpected(target, DYN);
    if (target.type.kind !== "dyn") {
      const boxed = boxedHandleDeleteReceiver(lowerer, target);
      if (boxed) target = boxed;
    }
    if (target.type.kind !== "dyn") return null;
    return {
      kind: "libCall",
      fn: "dyn.reflectDeleteProperty",
      args: [target, lowerer.lowerExprExpecting(call.arguments.nodes[1]!, DYN)],
      type: BOOL,
      loc,
    };
  }
  if (reflectMember === "get" || reflectMember === "set") {
    const required = reflectMember === "get" ? 2 : 3;
    if (
      call.arguments.nodes.length < required ||
      call.arguments.nodes.length > required + 1 ||
      call.arguments.nodes.some(ts.isSpreadElement)
    ) {
      lowerer.noLowering(
        `Reflect.${reflectMember} with this argument shape`,
        call,
        `use Reflect.${reflectMember}(target, key${reflectMember === "set" ? ", value" : ""}, receiver?)`,
      );
    }
    const loc = locOf(call);
    const args = call.arguments.nodes.map((arg) => lowerer.lowerExprExpecting(arg, DYN));
    const target =
      call.arguments.nodes.length === required
        ? lowerer.declareHiddenLocal("%reflectTarget", DYN)
        : null;
    const operation: IrExpr = {
      kind: "libCall",
      fn: reflectMember === "get" ? "dyn.reflectGet" : "dyn.reflectSet",
      args: target
        ? [varRef(target.id, DYN, loc), ...args.slice(1), varRef(target.id, DYN, loc)]
        : args,
      type: reflectMember === "get" ? DYN : BOOL,
      loc,
    };
    return target
      ? {
          kind: "seqExpr",
          stmts: [{ kind: "varDecl", localId: target.id, init: args[0]!, loc }],
          result: operation,
          type: operation.type,
          loc,
        }
      : operation;
  }
  if (lowerer.stdlibGlobalMember(access, "Reflect") !== "apply") return null;
  const loc = locOf(call);
  const fenceHint =
    "the lowered form is Reflect.apply(path.join | path.resolve, <effect-free this>, args) — call other functions directly (f(...args))";
  if (call.arguments.nodes.length !== 3 || call.arguments.nodes.some(ts.isSpreadElement)) {
    lowerer.noLowering("Reflect.apply with this argument shape", call, fenceHint);
  }
  const targetNode = call.arguments.nodes[0]!;
  const bi = ts.isPropertyAccessExpression(targetNode) ? lowerer.builtinMemberOf(targetNode) : null;
  const fn = bi ? builtinModuleFnOf(lowerer, bi.module, bi.member) : null;
  if (!fn || fn.variadicPack !== true) {
    const target = lowerer.lowerExprExpecting(targetNode, DYN);
    const receiver = lowerer.lowerExprExpecting(call.arguments.nodes[1]!, DYN);
    const argumentsList = lowerer.lowerExprExpecting(call.arguments.nodes[2]!, DYN);
    return {
      kind: "libCall",
      fn: "dyn.reflectApply",
      args: [target, receiver, argumentsList],
      type: DYN,
      loc,
    };
  }
  const thisNode = call.arguments.nodes[1]!;
  const effectFree =
    thisNode.kind === ts.SyntaxKind.ThisKeyword ||
    ts.isIdentifier(thisNode) ||
    thisNode.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(thisNode) && thisNode.text === "undefined");
  if (!effectFree) {
    lowerer.noLowering(
      "Reflect.apply with a computed thisArg",
      thisNode,
      "the target ignores its receiver, so only effect-free spellings drop honestly (`this`, a binding, null, undefined)",
    );
  }
  const packed = lowerer.lowerExprExpecting(call.arguments.nodes[2]!, arrayOf(STRING));
  return { kind: "libCall", fn: fn.fn, args: [packed], type: fn.result, loc };
}
