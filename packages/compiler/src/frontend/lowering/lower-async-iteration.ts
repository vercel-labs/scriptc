import { dynUndefinedExpr } from "../../ir/build.js";
/* Static async-iterator consumers shared by Node Readable and Web
 * ReadableStream. Both lower through one completion discipline: an
 * `active` flag is set only while user loop-body code owns a yielded value,
 * and a try/finally performs IteratorClose on every abrupt completion while
 * leaving normal exhaustion alone. */
import * as ts from "../ts7/adapter.js";
import { withoutParenthesesAssertionsNonNull } from "../outer-expressions.js";
import { InternalCompilerError } from "../../errors.js";
import type { Lowerer } from "./lowerer.js";
import {
  BOOL,
  DIR_T,
  DYN,
  F64,
  type IrExpr,
  type IrStmt,
  type IrType,
  NULL_T,
  STRING,
  VOID,
  WATCHEVENTS_T,
} from "../../ir/ir.js";
import { locOf } from "../program.js";
import { checkedIterableSpread } from "./checked-iterable-spread.js";
import { extractIteratorValue, type GenType } from "./lower-generators.js";
import {
  streamSidesOf,
  streamSymbolAccessorOnChain,
  streamSymbolMethodOverriders,
} from "./lower-stream.js";
import { staticReadableStreamElementType } from "./lower-stdlib.js";
import { genResultRecord } from "../type-mapper.js";
import { sideEffectFreeOptionValue } from "./surfaces.js";
import { isReadlineTyped } from "./builtins/readline.js";
import { lowerForOfDyn } from "./lower-stmts.js";

interface NodeReadablePlan {
  source: ts.Expression;
  type: IrType & { kind: "object" };
  destroyOnReturn: boolean;
  /** The member the loop opens: the stream value itself (Symbol.asyncIterator),
   * an explicit `s[Symbol.asyncIterator]()`, or `s.iterator(options)` — a
   * method of its own that a Symbol.asyncIterator override does not change.
   * A bridged request body opens no member of the source at all. */
  shape: "value" | "symbol" | "iterator" | "request";
  /** An http.IncomingMessage (a server request or a client response): the
   * loop consumes the Readable the runtime bridges from the message's body
   * events (http.reqBodyStream), not a stream value the source holds. */
  requestBody?: boolean;
}

/** The Readable the bridge call answers: the built-in readable class, whose
 * stream spoke owns nextChunk/iteratorClose. */
const BRIDGE_READABLE_T: IrType & { kind: "object" } = { kind: "object", className: "%Readable" };

interface WebReadablePlan {
  source: ts.Expression;
  element: IrType;
  preventCancel: boolean;
}

interface ClassAsyncIteratorPlan {
  source: ts.Expression;
  sourceType: IrType & { kind: "object" };
  iteratorType: IrType & { kind: "object" };
  resultType: IrType & { kind: "record" };
  valueType: IrType;
  hasDone: boolean;
  closeResult: IrType | null;
}

function propertyName(node: ts.ObjectLiteralElementLike): string | null {
  if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node)) {
    return null;
  }
  const name = node.name;
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return null;
}

/** The iterator options are deliberately static: a literal boolean decides
 * which cleanup graph is emitted. Unknown keys follow Node/WebIDL's ignore
 * rule only when dropping their value is observably safe. */
function literalBooleanOption(
  lowerer: Lowerer,
  call: ts.CallExpression,
  option: string,
  fallback: boolean,
  api: string,
): boolean {
  if (call.arguments.nodes.length === 0) return fallback;
  const argumentNode = call.arguments.nodes[0];
  if (
    call.arguments.nodes.length !== 1 ||
    argumentNode === undefined ||
    ts.isSpreadElement(argumentNode)
  ) {
    lowerer.unsupported("SC1090", call, `${api} with this argument shape`);
    return fallback;
  }
  const argument = withoutParenthesesAssertionsNonNull(argumentNode);
  if (!ts.isObjectLiteralExpression(argument)) {
    lowerer.unsupported(
      "SC1090",
      argumentNode,
      `${api} with runtime-computed options (use an object literal with a boolean '${option}')`,
    );
    return fallback;
  }
  let answer = fallback;
  for (const member of argument.properties.nodes) {
    const name = propertyName(member);
    if (name !== option) {
      const value = ts.isPropertyAssignment(member) ? member.initializer : null;
      if (value === null || !sideEffectFreeOptionValue(value)) {
        lowerer.unsupported(
          "SC1090",
          member,
          `${api} option entries outside the static '${option}' boolean`,
        );
      }
      continue;
    }
    if (!ts.isPropertyAssignment(member)) {
      lowerer.unsupported(
        "SC1090",
        member,
        `${api} with a runtime '${option}' value (write '${option}: true' or '${option}: false')`,
      );
    }
    const value = withoutParenthesesAssertionsNonNull(member.initializer);
    if (value.kind === ts.SyntaxKind.TrueKeyword) answer = true;
    else if (value.kind === ts.SyntaxKind.FalseKeyword) answer = false;
    else {
      lowerer.unsupported(
        "SC1090",
        member.initializer,
        `${api} with a runtime '${option}' value (use a boolean literal)`,
      );
    }
  }
  return answer;
}

function nodeReadablePlan(lowerer: Lowerer, expression: ts.Expression): NodeReadablePlan | null {
  const direct =
    lowerer.receiverTypeOverrides.get(expression) ??
    lowerer.stageSourceType(expression) ??
    lowerer.mapTypeOf(lowerer.typeOf(expression));
  if (direct?.kind === "httpReq") {
    // `for await (const chunk of req)`: the message body as a Readable,
    // bridged from its data/end events by the runtime.
    return {
      source: expression,
      type: BRIDGE_READABLE_T,
      destroyOnReturn: true,
      shape: "request",
      requestBody: true,
    };
  }
  if (direct?.kind === "object") {
    const sides = streamSidesOf(lowerer, lowerer.classes.get(direct.className));
    if (sides === "r" || sides === "rw") {
      return { source: expression, type: direct, destroyOnReturn: true, shape: "value" };
    }
  }
  const call = withoutParenthesesAssertionsNonNull(expression);
  if (!ts.isCallExpression(call) || call.questionDotToken) return null;
  const iteratorCall =
    ts.isPropertyAccessExpression(call.expression) &&
    !call.expression.questionDotToken &&
    call.expression.name.text === "iterator";
  const asyncIteratorCall = symbolAsyncIteratorCall(lowerer, expression) !== null;
  if (!iteratorCall && !asyncIteratorCall) return null;
  const source = (call.expression as ts.PropertyAccessExpression | ts.ElementAccessExpression)
    .expression;
  const type = lowerer.mapTypeOf(lowerer.typeOf(source));
  if (type?.kind !== "object") return null;
  const sides = streamSidesOf(lowerer, lowerer.classes.get(type.className));
  if (sides !== "r" && sides !== "rw") return null;
  return {
    source,
    type,
    destroyOnReturn: iteratorCall
      ? literalBooleanOption(lowerer, call, "destroyOnReturn", true, "readable.iterator")
      : true,
    shape: iteratorCall ? "iterator" : "symbol",
  };
}

function symbolAsyncIteratorCall(
  lowerer: Lowerer,
  expression: ts.Expression,
): ts.CallExpression | null {
  const call = withoutParenthesesAssertionsNonNull(expression);
  if (
    !ts.isCallExpression(call) ||
    call.questionDotToken ||
    !ts.isElementAccessExpression(call.expression) ||
    call.expression.questionDotToken
  ) {
    return null;
  }
  const key = withoutParenthesesAssertionsNonNull(call.expression.argumentExpression);
  if (
    !ts.isPropertyAccessExpression(key) ||
    key.name.text !== "asyncIterator" ||
    !lowerer.isStdlibGlobal(key.expression, "Symbol")
  ) {
    return null;
  }
  return call;
}

function webReadablePlan(lowerer: Lowerer, expression: ts.Expression): WebReadablePlan | null {
  const directElement = staticReadableStreamElementType(lowerer, expression);
  if (directElement) {
    return { source: expression, element: directElement, preventCancel: false };
  }
  const unwrapped = withoutParenthesesAssertionsNonNull(expression);
  const propertyCall =
    ts.isCallExpression(unwrapped) &&
    !unwrapped.questionDotToken &&
    ts.isPropertyAccessExpression(unwrapped.expression) &&
    !unwrapped.expression.questionDotToken &&
    unwrapped.expression.name.text === "values"
      ? unwrapped
      : null;
  const symbolCall = symbolAsyncIteratorCall(lowerer, expression);
  const call = propertyCall ?? symbolCall;
  if (!call) return null;
  const access = call.expression as ts.PropertyAccessExpression | ts.ElementAccessExpression;
  const source = access.expression;
  const element = staticReadableStreamElementType(lowerer, source);
  if (!element) return null;
  return {
    source,
    element,
    preventCancel: literalBooleanOption(
      lowerer,
      call,
      "preventCancel",
      false,
      propertyCall ? "ReadableStream.values" : "ReadableStream[Symbol.asyncIterator]",
    ),
  };
}

/** `stream.values(...)` or `stream[Symbol.asyncIterator](...)` on a web
 * ReadableStream — the view `lowerWebReadable` consumes directly. Its TYPE
 * is AsyncIterableIterator<T>, which the type mapper lowers like any other
 * async iteration protocol, so the loop checks this first: the stream view
 * takes its own lowering, not the async-generator one. */
export function isWebReadableIteratorSource(lowerer: Lowerer, expression: ts.Expression): boolean {
  return webReadablePlan(lowerer, expression) !== null;
}

/** `readable.iterator(...)` or `readable[Symbol.asyncIterator](...)` on a
 * Node readable — the view `lowerNodeReadable` consumes directly. Its TYPE
 * is AsyncIterableIterator<T> too, and the loop must reach that lowering
 * rather than lower the call as an async-generator value. */
export function isNodeReadableIteratorSource(lowerer: Lowerer, expression: ts.Expression): boolean {
  return nodeReadablePlan(lowerer, expression) !== null;
}

function classAsyncIteratorPlan(
  lowerer: Lowerer,
  expression: ts.Expression,
): ClassAsyncIteratorPlan | null {
  const sourceType = lowerer.mapTypeOf(lowerer.typeOf(expression));
  if (sourceType?.kind !== "object") return null;
  const sourceInfo = lowerer.classes.get(sourceType.className);
  const open = sourceInfo ? lowerer.findMethodOn(sourceInfo, "sym:asyncIterator") : null;
  if (
    !open ||
    open.sig.abstract === true ||
    open.sig.params.length !== 0 ||
    open.sig.ret.kind !== "object"
  ) {
    return null;
  }
  const iteratorType = open.sig.ret;
  const iteratorInfo = lowerer.classes.get(iteratorType.className);
  const next = iteratorInfo ? lowerer.findMethodOn(iteratorInfo, "next") : null;
  if (
    !next ||
    next.sig.abstract === true ||
    next.sig.params.length !== 0 ||
    next.sig.ret.kind !== "promise" ||
    next.sig.ret.inner.kind !== "record"
  ) {
    return null;
  }
  const resultType = next.sig.ret.inner;
  const resultShape = lowerer.shapes.get(resultType.shapeId);
  const value = resultShape?.fields.find((field) => field.name === "value");
  const done = resultShape?.fields.find((field) => field.name === "done");
  if (!resultShape || !value || (done && done.type.kind !== "bool")) return null;
  const close = iteratorInfo ? lowerer.findMethodOn(iteratorInfo, "return") : null;
  let closeResult: IrType | null = null;
  if (close) {
    if (
      close.sig.abstract === true ||
      close.sig.params.length !== 0 ||
      close.sig.ret.kind !== "promise" ||
      close.sig.ret.inner.kind !== "record"
    ) {
      return null;
    }
    closeResult = close.sig.ret.inner;
  }
  return {
    source: expression,
    sourceType,
    iteratorType,
    resultType,
    valueType: value.type,
    hasDone: done !== undefined,
    closeResult,
  };
}

/** `for await (const x of obj)` where obj's class declares (or inherits)
 * `async *[Symbol.asyncIterator]()`: the loop opens the iterator with that
 * method call, evaluated once, and then drives the async generator it
 * returns exactly like `for await (const x of obj[Symbol.asyncIterator]())`
 * (pi's EventStream). Null for other sources. */
export function classAsyncGeneratorIterator(
  lowerer: Lowerer,
  expression: ts.Expression,
): (IrExpr & { type: GenType }) | null {
  const sourceType = lowerer.mapTypeOf(lowerer.typeOf(expression));
  if (sourceType?.kind !== "object") return null;
  const info = lowerer.classes.get(sourceType.className);
  const open = info ? lowerer.findMethodOn(info, "sym:asyncIterator") : null;
  if (
    !open ||
    open.sig.abstract === true ||
    open.sig.params.length !== 0 ||
    open.sig.ret.kind !== "generator" ||
    !open.sig.ret.async
  )
    return null;
  const retT = open.sig.ret;
  const source = lowerer.lowerExpr(expression);
  if (source.type.kind !== "object") return null;
  return {
    ...lowerer.accessorCall(
      sourceType.className,
      "sym:asyncIterator",
      source,
      [],
      retT,
      locOf(expression),
    ),
    type: retT,
  };
}

export function checkForAwaitBinding(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
): { declaration: ts.VariableDeclaration & { name: ts.Identifier }; mutable: boolean } {
  if (!lowerer.ctx.isAsync) {
    lowerer.unsupported("SC1090", stmt, "top-level 'for await' (await outside async functions)");
  }
  if (!ts.isVariableDeclarationList(stmt.initializer)) {
    lowerer.unsupported(
      "SC1090",
      stmt.initializer,
      "for-await over a pre-declared variable (declare the loop variable in the loop: for await (const value of ...))",
    );
  }
  const list = stmt.initializer;
  if ((list.flags & ts.NodeFlags.Using) !== 0) {
    lowerer.unsupported("SC1090", list, "'await using' loop bindings over async iterators");
  }
  const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
  const isLet = (list.flags & ts.NodeFlags.Let) !== 0;
  if (!isConst && !isLet) {
    lowerer.unsupported("SC1030", list, "'var' loop bindings in 'for await' (use const)");
  }
  const declaration = list.declarations.nodes[0];
  if (!declaration) throw new InternalCompilerError("for-await declaration list has no binding");
  if (!ts.isIdentifier(declaration.name)) lowerer.unsupported("SC1031", declaration.name);
  return {
    declaration: declaration as ts.VariableDeclaration & { name: ts.Identifier },
    mutable: isLet,
  };
}

function boolRef(localId: string, loc: ReturnType<typeof locOf>): IrExpr {
  return { kind: "varRef", localId, type: BOOL, loc };
}

/** The loop's stream: a JavaScript value typed as a stream can arrive as a
 * checked-dynamic value (returned through an untyped function), which
 * checks back into the stream class, or as a union with it (an element
 * read), which narrows to it. */
function streamSource(
  lowerer: Lowerer,
  plan: NodeReadablePlan,
  loc: ReturnType<typeof locOf>,
): IrExpr {
  if (plan.requestBody === true) {
    return {
      kind: "libCall",
      fn: "http.reqBodyStream",
      args: [lowerer.lowerExpr(plan.source)],
      type: plan.type,
      loc,
    };
  }
  const v = lowerer.lowerExpr(plan.source);
  if (v.type.kind === "union") return lowerer.coerceToExpected(v, plan.type);
  if (v.type.kind !== "dyn") return v;
  return { kind: "dynCheck", value: v, type: plan.type, loc };
}

function lowerNodeReadable(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  plan: NodeReadablePlan,
): IrStmt {
  const binding = checkForAwaitBinding(lowerer, stmt);
  const loc = locOf(stmt);
  lowerer.scopes.push(new Map());
  try {
    const stream = lowerer.declareHiddenLocal("%faStream", plan.type);
    const active = lowerer.declareHiddenLocal("%faActive", BOOL);
    active.mutable = true;
    const promiseT: IrType = { kind: "promise", inner: DYN };
    const promise = lowerer.declareHiddenLocal("%streamNext", promiseT);
    const chunk = lowerer.declareLocal(
      binding.declaration.name,
      binding.declaration.name.text,
      DYN,
      binding.mutable,
    );
    const streamRef = (): IrExpr => ({ kind: "varRef", localId: stream.id, type: plan.type, loc });
    const chunkRef: IrExpr = { kind: "varRef", localId: chunk.id, type: DYN, loc };
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement));
    const loop: IrStmt = {
      kind: "while",
      cond: { kind: "boolLit", value: true, type: BOOL, loc },
      body: [
        {
          kind: "assign",
          localId: active.id,
          value: { kind: "boolLit", value: false, type: BOOL, loc },
          loc,
        },
        {
          kind: "varDecl",
          localId: promise.id,
          init: {
            kind: "libCall",
            fn: "readable.nextChunkDyn",
            args: [streamRef()],
            type: promiseT,
            loc,
          },
          loc,
        },
        {
          kind: "varDecl",
          localId: chunk.id,
          init: {
            kind: "awaitExpr",
            value: { kind: "varRef", localId: promise.id, type: promiseT, loc },
            type: DYN,
            loc,
          },
          loc,
        },
        {
          kind: "if",
          // the end is the done marker: an object-mode stream can yield
          // undefined
          cond: { kind: "libCall", fn: "stream.chunkDone", args: [chunkRef], type: BOOL, loc },
          then: [{ kind: "break", loc }],
          else_: null,
          loc,
        },
        {
          kind: "assign",
          localId: active.id,
          value: { kind: "boolLit", value: true, type: BOOL, loc },
          loc,
        },
        ...body,
      ],
      loc,
    };
    const guarded: IrStmt = plan.destroyOnReturn
      ? {
          kind: "tryCatch",
          tryBody: [loop],
          catchBody: null,
          catchLocalId: null,
          finallyBody: [
            {
              kind: "if",
              cond: boolRef(active.id, loc),
              then: [
                {
                  kind: "exprStmt",
                  expr: {
                    kind: "libCall",
                    fn: "stream.iteratorClose",
                    args: [streamRef()],
                    type: plan.type,
                    loc,
                  },
                  loc,
                },
              ],
              else_: null,
              loc,
            },
          ],
          loc,
        }
      : loop;
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: stream.id, init: streamSource(lowerer, plan, loc), loc },
        {
          kind: "varDecl",
          localId: active.id,
          init: { kind: "boolLit", value: false, type: BOOL, loc },
          loc,
        },
        guarded,
      ],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

function lowerWebReadable(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  plan: WebReadablePlan,
): IrStmt {
  const binding = checkForAwaitBinding(lowerer, stmt);
  const loc = locOf(stmt);
  const resultT = genResultRecord(plan.element, VOID, lowerer.shapes, lowerer.unions);
  if (!resultT) {
    lowerer.unsupported(
      "SC1090",
      stmt.expression,
      `for-await over a ReadableStream yielding '${lowerer.fmt(plan.element)}' (no IteratorResult representation exists)`,
    );
    throw new InternalCompilerError("ReadableStream iteration has no result record");
  }
  const shape = lowerer.shapes.get(resultT.shapeId);
  if (!shape) throw new InternalCompilerError("ReadableStream iteration result shape is missing");
  const valueField = shape.fields.find((field) => field.name === "value");
  if (!valueField)
    throw new InternalCompilerError("ReadableStream iteration result has no value field");
  const valueT = valueField.type;
  const promiseT: IrType = { kind: "promise", inner: resultT };
  lowerer.scopes.push(new Map());
  try {
    const stream = lowerer.declareHiddenLocal("%faWebStream", DYN);
    const reader = lowerer.declareHiddenLocal("%faWebReader", DYN);
    const active = lowerer.declareHiddenLocal("%faActive", BOOL);
    active.mutable = true;
    const promise = lowerer.declareHiddenLocal("%webStreamNext", promiseT);
    const result = lowerer.declareHiddenLocal("%webStreamResult", resultT);
    const value = lowerer.declareLocal(
      binding.declaration.name,
      binding.declaration.name.text,
      plan.element,
      binding.mutable,
    );
    const streamRef = (): IrExpr => ({ kind: "varRef", localId: stream.id, type: DYN, loc });
    const readerRef = (): IrExpr => ({ kind: "varRef", localId: reader.id, type: DYN, loc });
    const resultRef = (): IrExpr => ({ kind: "varRef", localId: result.id, type: resultT, loc });
    const rawValue: IrExpr = {
      kind: "recordGet",
      obj: resultRef(),
      shapeId: resultT.shapeId,
      field: "value",
      type: valueT,
      loc,
    };
    const extracted = extractIteratorValue(lowerer, plan.element, valueT, rawValue, loc);
    if (!extracted) {
      lowerer.unsupported(
        "SC1090",
        stmt.expression,
        `for-await over a ReadableStream yielding '${lowerer.fmt(plan.element)}' (no per-element extraction exists)`,
      );
      throw new InternalCompilerError("ReadableStream iteration cannot extract its value");
    }
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement));
    const loop: IrStmt = {
      kind: "while",
      cond: { kind: "boolLit", value: true, type: BOOL, loc },
      body: [
        {
          kind: "assign",
          localId: active.id,
          value: { kind: "boolLit", value: false, type: BOOL, loc },
          loc,
        },
        {
          kind: "varDecl",
          localId: promise.id,
          init: {
            kind: "libCall",
            fn: "fetch.readerRead",
            args: [readerRef()],
            type: promiseT,
            loc,
          },
          loc,
        },
        {
          kind: "varDecl",
          localId: result.id,
          init: {
            kind: "awaitExpr",
            value: { kind: "varRef", localId: promise.id, type: promiseT, loc },
            type: resultT,
            loc,
          },
          loc,
        },
        {
          kind: "if",
          cond: {
            kind: "recordGet",
            obj: resultRef(),
            shapeId: resultT.shapeId,
            field: "done",
            type: BOOL,
            loc,
          },
          then: [{ kind: "break", loc }],
          else_: null,
          loc,
        },
        { kind: "varDecl", localId: value.id, init: extracted, loc },
        {
          kind: "assign",
          localId: active.id,
          value: { kind: "boolLit", value: true, type: BOOL, loc },
          loc,
        },
        ...body,
      ],
      loc,
    };
    const cancel: IrStmt = {
      kind: "if",
      cond: boolRef(active.id, loc),
      then: [
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "async.awaitDyn",
            args: [
              {
                kind: "dynInvoke",
                recv: readerRef(),
                method: "cancel",
                calleeName: "ReadableStream async iterator return",
                args: [dynUndefinedExpr(loc)],
                type: DYN,
                loc,
              },
            ],
            type: DYN,
            loc,
          },
          loc,
        },
      ],
      else_: null,
      loc,
    };
    const release: IrStmt = {
      kind: "exprStmt",
      expr: {
        kind: "dynInvoke",
        recv: readerRef(),
        method: "releaseLock",
        calleeName: "ReadableStream async iterator releaseLock",
        args: [],
        type: DYN,
        loc,
      },
      loc,
    };
    const cleanup: IrStmt = plan.preventCancel
      ? release
      : {
          kind: "tryCatch",
          tryBody: [cancel],
          catchBody: null,
          catchLocalId: null,
          finallyBody: [release],
          loc,
        };
    return {
      kind: "block",
      body: [
        {
          kind: "varDecl",
          localId: stream.id,
          init: lowerer.lowerExprExpecting(plan.source, DYN),
          loc,
        },
        {
          kind: "varDecl",
          localId: reader.id,
          init: {
            kind: "dynInvoke",
            recv: streamRef(),
            method: "getReader",
            calleeName: "ReadableStream async iterator",
            args: [],
            type: DYN,
            loc,
          },
          loc,
        },
        {
          kind: "varDecl",
          localId: active.id,
          init: { kind: "boolLit", value: false, type: BOOL, loc },
          loc,
        },
        {
          kind: "tryCatch",
          tryBody: [loop],
          catchBody: null,
          catchLocalId: null,
          finallyBody: [cleanup],
          loc,
        },
      ],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

function lowerClassAsyncIterator(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  plan: ClassAsyncIteratorPlan,
): IrStmt {
  const binding = checkForAwaitBinding(lowerer, stmt);
  const loc = locOf(stmt);
  const nextPromiseT: IrType = { kind: "promise", inner: plan.resultType };
  lowerer.scopes.push(new Map());
  try {
    const source = lowerer.declareHiddenLocal("%faSource", plan.sourceType);
    const iterator = lowerer.declareHiddenLocal("%faIterator", plan.iteratorType);
    const active = lowerer.declareHiddenLocal("%faActive", BOOL);
    active.mutable = true;
    const promise = lowerer.declareHiddenLocal("%faNext", nextPromiseT);
    const result = lowerer.declareHiddenLocal("%faResult", plan.resultType);
    const value = lowerer.declareLocal(
      binding.declaration.name,
      binding.declaration.name.text,
      plan.valueType,
      binding.mutable,
    );
    const sourceRef = (): IrExpr => ({
      kind: "varRef",
      localId: source.id,
      type: plan.sourceType,
      loc,
    });
    const iteratorRef = (): IrExpr => ({
      kind: "varRef",
      localId: iterator.id,
      type: plan.iteratorType,
      loc,
    });
    const resultRef = (): IrExpr => ({
      kind: "varRef",
      localId: result.id,
      type: plan.resultType,
      loc,
    });
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement));
    const loopBody: IrStmt[] = [
      {
        kind: "assign",
        localId: active.id,
        value: { kind: "boolLit", value: false, type: BOOL, loc },
        loc,
      },
      {
        kind: "varDecl",
        localId: promise.id,
        init: lowerer.accessorCall(
          plan.iteratorType.className,
          "next",
          iteratorRef(),
          [],
          nextPromiseT,
          loc,
        ),
        loc,
      },
      {
        kind: "varDecl",
        localId: result.id,
        init: {
          kind: "awaitExpr",
          value: { kind: "varRef", localId: promise.id, type: nextPromiseT, loc },
          type: plan.resultType,
          loc,
        },
        loc,
      },
      ...(plan.hasDone
        ? [
            {
              kind: "if",
              cond: {
                kind: "recordGet",
                obj: resultRef(),
                shapeId: plan.resultType.shapeId,
                field: "done",
                type: BOOL,
                loc,
              },
              then: [{ kind: "break", loc }],
              else_: null,
              loc,
            } satisfies IrStmt,
          ]
        : []),
      {
        kind: "varDecl",
        localId: value.id,
        init: {
          kind: "recordGet",
          obj: resultRef(),
          shapeId: plan.resultType.shapeId,
          field: "value",
          type: plan.valueType,
          loc,
        },
        loc,
      },
      {
        kind: "assign",
        localId: active.id,
        value: { kind: "boolLit", value: true, type: BOOL, loc },
        loc,
      },
      ...body,
    ];
    const loop: IrStmt = {
      kind: "while",
      cond: { kind: "boolLit", value: true, type: BOOL, loc },
      body: loopBody,
      loc,
    };
    const guarded: IrStmt = plan.closeResult
      ? {
          kind: "tryCatch",
          tryBody: [loop],
          catchBody: null,
          catchLocalId: null,
          finallyBody: [
            {
              kind: "if",
              cond: boolRef(active.id, loc),
              then: [
                {
                  kind: "exprStmt",
                  expr: {
                    kind: "awaitExpr",
                    value: lowerer.accessorCall(
                      plan.iteratorType.className,
                      "return",
                      iteratorRef(),
                      [],
                      { kind: "promise", inner: plan.closeResult },
                      loc,
                    ),
                    type: plan.closeResult,
                    loc,
                  },
                  loc,
                },
              ],
              else_: null,
              loc,
            },
          ],
          loc,
        }
      : loop;
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: source.id, init: lowerer.lowerExpr(plan.source), loc },
        {
          kind: "varDecl",
          localId: iterator.id,
          init: lowerer.accessorCall(
            plan.sourceType.className,
            "sym:asyncIterator",
            sourceRef(),
            [],
            plan.iteratorType,
            loc,
          ),
          loc,
        },
        {
          kind: "varDecl",
          localId: active.id,
          init: { kind: "boolLit", value: false, type: BOOL, loc },
          loc,
        },
        guarded,
      ],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

/** `for await (const entry of dir)`: Node's Dir.entries() reads with
 * dir.read() until it answers null and closes the Dir with dir.close() in a
 * finally, so a break, a throw or normal exhaustion all close it, and a Dir
 * the body already closed rejects that close with ERR_DIR_CLOSED. */
function lowerDirEntries(lowerer: Lowerer, stmt: ts.ForOfStatement): IrStmt {
  const binding = checkForAwaitBinding(lowerer, stmt);
  const loc = locOf(stmt);
  const entryT = lowerer.mapTypeOf(lowerer.typeOf(binding.declaration.name));
  if (entryT?.kind !== "record") {
    lowerer.unsupported(
      "SC1070",
      stmt,
      "'for await' over an fs.Dir whose entries are not typed as Dirent",
    );
  }
  const resultT: IrType = { kind: "union", unionId: lowerer.unions.intern([entryT, NULL_T]) };
  const nullTag = lowerer.armTag(resultT.unionId, NULL_T);
  const entryTag = lowerer.armTag(resultT.unionId, entryT);
  const readT: IrType = { kind: "promise", inner: resultT };
  const closeT: IrType = { kind: "promise", inner: VOID };
  lowerer.scopes.push(new Map());
  try {
    const dir = lowerer.declareHiddenLocal("%faDir", DIR_T);
    const promise = lowerer.declareHiddenLocal("%faDirRead", readT);
    const result = lowerer.declareHiddenLocal("%faDirEntry", resultT);
    const entry = lowerer.declareLocal(
      binding.declaration.name,
      binding.declaration.name.text,
      entryT,
      binding.mutable,
    );
    const dirRef = (): IrExpr => ({ kind: "varRef", localId: dir.id, type: DIR_T, loc });
    const resultRef = (): IrExpr => ({ kind: "varRef", localId: result.id, type: resultT, loc });
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement));
    const loop: IrStmt = {
      kind: "while",
      cond: { kind: "boolLit", value: true, type: BOOL, loc },
      body: [
        {
          kind: "varDecl",
          localId: promise.id,
          init: { kind: "libCall", fn: "dir.read", args: [dirRef()], type: readT, loc },
          loc,
        },
        {
          kind: "varDecl",
          localId: result.id,
          init: {
            kind: "awaitExpr",
            value: { kind: "varRef", localId: promise.id, type: readT, loc },
            type: resultT,
            loc,
          },
          loc,
        },
        {
          kind: "if",
          cond: {
            kind: "unionIsTag",
            unionId: resultT.unionId,
            tag: nullTag,
            negated: false,
            value: resultRef(),
            type: BOOL,
            loc,
          },
          then: [{ kind: "break", loc }],
          else_: null,
          loc,
        },
        {
          kind: "varDecl",
          localId: entry.id,
          init: {
            kind: "unionNarrow",
            unionId: resultT.unionId,
            tag: entryTag,
            value: resultRef(),
            type: entryT,
            loc,
          },
          loc,
        },
        ...body,
      ],
      loc,
    };
    return {
      kind: "block",
      body: [
        {
          kind: "varDecl",
          localId: dir.id,
          init: lowerer.lowerExprExpecting(stmt.expression, DIR_T),
          loc,
        },
        {
          kind: "tryCatch",
          tryBody: [loop],
          catchBody: null,
          catchLocalId: null,
          finallyBody: [
            {
              kind: "exprStmt",
              expr: {
                kind: "awaitExpr",
                value: { kind: "libCall", fn: "dir.close", args: [dirRef()], type: closeT, loc },
                type: VOID,
                loc,
              },
              loc,
            },
          ],
          loc,
        },
      ],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

/** Claims the built-in static async-iterator families. Typed async
 * generators and process.stdin retain their specialized drivers; this is
 * the common stream protocol path. */
/** The readline Interface a for-await iterates: the interface itself or
 * an explicit rl[Symbol.asyncIterator]() call. */
function readlinePlan(lowerer: Lowerer, expression: ts.Expression): ts.Expression | null {
  if (isReadlineTyped(lowerer, expression)) return expression;
  const call = symbolAsyncIteratorCall(lowerer, expression);
  if (call === null) return null;
  const source = (call.expression as ts.PropertyAccessExpression | ts.ElementAccessExpression)
    .expression;
  return isReadlineTyped(lowerer, source) ? source : null;
}

/** for await (const line of rl): the interface's one async iterator
 * (events.on over 'line' — scr_readline.c). Each line binds as a string;
 * an abrupt completion while the body owns a line calls return(), which
 * stops the iterator listening while queued lines stay readable. */
function lowerReadlineLines(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  source: ts.Expression,
): IrStmt {
  const binding = checkForAwaitBinding(lowerer, stmt);
  const loc = locOf(stmt);
  lowerer.scopes.push(new Map());
  try {
    const rl = lowerer.declareHiddenLocal("%faReadline", F64);
    const active = lowerer.declareHiddenLocal("%faActive", BOOL);
    active.mutable = true;
    const promiseT: IrType = { kind: "promise", inner: DYN };
    const promise = lowerer.declareHiddenLocal("%rlNext", promiseT);
    const value = lowerer.declareHiddenLocal("%rlValue", DYN);
    const line = lowerer.declareLocal(
      binding.declaration.name,
      binding.declaration.name.text,
      STRING,
      binding.mutable,
    );
    const rlRef = (): IrExpr => ({ kind: "varRef", localId: rl.id, type: F64, loc });
    const valueRef = (): IrExpr => ({ kind: "varRef", localId: value.id, type: DYN, loc });
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement));
    const loop: IrStmt = {
      kind: "while",
      cond: { kind: "boolLit", value: true, type: BOOL, loc },
      body: [
        {
          kind: "assign",
          localId: active.id,
          value: { kind: "boolLit", value: false, type: BOOL, loc },
          loc,
        },
        {
          kind: "varDecl",
          localId: promise.id,
          init: { kind: "libCall", fn: "rl.iterNext", args: [rlRef()], type: promiseT, loc },
          loc,
        },
        {
          kind: "varDecl",
          localId: value.id,
          init: {
            kind: "awaitExpr",
            value: { kind: "varRef", localId: promise.id, type: promiseT, loc },
            type: DYN,
            loc,
          },
          loc,
        },
        {
          kind: "if",
          cond: { kind: "dynTest", test: "undefined", value: valueRef(), type: BOOL, loc },
          then: [{ kind: "break", loc }],
          else_: null,
          loc,
        },
        {
          kind: "varDecl",
          localId: line.id,
          init: { kind: "dynCheck", value: valueRef(), type: STRING, loc },
          loc,
        },
        {
          kind: "assign",
          localId: active.id,
          value: { kind: "boolLit", value: true, type: BOOL, loc },
          loc,
        },
        ...body,
      ],
      loc,
    };
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: rl.id, init: lowerer.lowerExprExpecting(source, F64), loc },
        {
          kind: "exprStmt",
          expr: { kind: "libCall", fn: "rl.iterOpen", args: [rlRef()], type: VOID, loc },
          loc,
        },
        {
          kind: "varDecl",
          localId: active.id,
          init: { kind: "boolLit", value: false, type: BOOL, loc },
          loc,
        },
        {
          kind: "tryCatch",
          tryBody: [loop],
          catchBody: null,
          catchLocalId: null,
          finallyBody: [
            {
              kind: "if",
              cond: boolRef(active.id, loc),
              then: [
                {
                  kind: "exprStmt",
                  expr: { kind: "libCall", fn: "rl.iterReturn", args: [rlRef()], type: VOID, loc },
                  loc,
                },
              ],
              else_: null,
              loc,
            },
          ],
          loc,
        },
      ],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

/** The `fsPromises.watch(path, options)` call an iteration source is, when
 * the source is that call itself (the only supported shape: Node's async
 * generator is consumed where it is created). */
function watchEventsCall(lowerer: Lowerer, expression: ts.Expression): ts.CallExpression | null {
  const call = withoutParenthesesAssertionsNonNull(expression);
  if (!ts.isCallExpression(call) || call.questionDotToken) return null;
  const callee = call.expression;
  const bi =
    ts.isPropertyAccessExpression(callee) && !callee.questionDotToken
      ? lowerer.builtinMemberOf(callee)
      : ts.isIdentifier(callee)
        ? lowerer.builtinImportOf(callee)
        : null;
  return bi !== null && bi.module === "fs/promises" && bi.member === "watch" ? call : null;
}

/** `for await (const info of fsPromises.watch(path))`: Node's async
 * generator waits for an entry, yields it and closes the watch in its
 * `finally`. The compiled loop is the same shape — a bool promise the
 * runtime settles when an entry is queued (true) or the watch closed
 * (false), then a take of the oldest entry — closed in a finally so a
 * break or a throw ends the watch as the generator's return does. Each
 * entry arrives as the dynamic `{ eventType, filename }` object the
 * runtime queued, checked into the record this surface can produce
 * (dynCheck): it only iterates utf8, where the platform names the entry as
 * a string, so the record is `{ eventType: string; filename: string | null }`
 * with no Buffer arm. */
function lowerWatchEvents(lowerer: Lowerer, stmt: ts.ForOfStatement): IrStmt {
  const binding = checkForAwaitBinding(lowerer, stmt);
  const loc = locOf(stmt);
  const entryT: IrType & { kind: "record" } = {
    kind: "record",
    shapeId: lowerer.shapes.intern(
      [
        { name: "eventType", type: STRING },
        {
          name: "filename",
          type: { kind: "union", unionId: lowerer.unions.intern([STRING, NULL_T]) },
        },
      ],
      false,
      undefined,
      ["eventType", "filename"],
    ),
  };
  const waitT: IrType = { kind: "promise", inner: BOOL };
  lowerer.scopes.push(new Map());
  try {
    const iter = lowerer.declareHiddenLocal("%faWatch", WATCHEVENTS_T);
    const promise = lowerer.declareHiddenLocal("%faWatchWait", waitT);
    const ready = lowerer.declareHiddenLocal("%faWatchReady", BOOL);
    const raw = lowerer.declareHiddenLocal("%faWatchDyn", DYN);
    const entry = lowerer.declareLocal(
      binding.declaration.name,
      binding.declaration.name.text,
      entryT,
      binding.mutable,
    );
    const iterRef = (): IrExpr => ({ kind: "varRef", localId: iter.id, type: WATCHEVENTS_T, loc });
    const body = lowerer.inCtl("loop", () => lowerer.lowerScopedBlock(stmt.statement));
    const loop: IrStmt = {
      kind: "while",
      cond: { kind: "boolLit", value: true, type: BOOL, loc },
      body: [
        {
          kind: "varDecl",
          localId: promise.id,
          init: { kind: "libCall", fn: "watchEvents.wait", args: [iterRef()], type: waitT, loc },
          loc,
        },
        {
          kind: "varDecl",
          localId: ready.id,
          init: {
            kind: "awaitExpr",
            value: { kind: "varRef", localId: promise.id, type: waitT, loc },
            type: BOOL,
            loc,
          },
          loc,
        },
        {
          kind: "if",
          cond: {
            kind: "unary",
            op: "!",
            operand: { kind: "varRef", localId: ready.id, type: BOOL, loc },
            type: BOOL,
            loc,
          },
          then: [{ kind: "break", loc }],
          else_: null,
          loc,
        },
        {
          kind: "varDecl",
          localId: raw.id,
          init: { kind: "libCall", fn: "watchEvents.take", args: [iterRef()], type: DYN, loc },
          loc,
        },
        {
          kind: "varDecl",
          localId: entry.id,
          init: {
            kind: "dynCheck",
            value: { kind: "varRef", localId: raw.id, type: DYN, loc },
            type: entryT,
            loc,
          },
          loc,
        },
        ...body,
      ],
      loc,
    };
    return {
      kind: "block",
      body: [
        {
          kind: "varDecl",
          localId: iter.id,
          init: lowerer.lowerExprExpecting(stmt.expression, WATCHEVENTS_T),
          loc,
        },
        {
          kind: "tryCatch",
          tryBody: [loop],
          catchBody: null,
          catchLocalId: null,
          finallyBody: [
            {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: "watchEvents.close",
                args: [iterRef()],
                type: VOID,
                loc,
              },
              loc,
            },
          ],
          loc,
        },
      ],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

/** A for-await over a stream value whose static class has subclasses that
 * override [Symbol.asyncIterator]: Node opens the member on the instance, so
 * the loop must run the override (a filtering or permission-checking
 * iterator) and fall back to the stream's own iterator only for the exact
 * class. The value is bound once and each concrete overrider below the
 * static type is tested, as the explicit member call dispatches. Null when
 * no subclass overrides it, where the native stream loop serves. */
function lowerNodeReadableOverrides(
  lowerer: Lowerer,
  stmt: ts.ForOfStatement,
  plan: NodeReadablePlan,
): IrStmt | null {
  // `s.iterator(options)` is a different member from [Symbol.asyncIterator]:
  // a subclass overriding the symbol does not change it, and the call's
  // destroyOnReturn must still be honored by the native loop.
  if (plan.shape === "iterator") return null;
  const info = lowerer.classes.get(plan.type.className);
  if (info === undefined) return null;
  const overriders = streamSymbolMethodOverriders(info, "sym:asyncIterator");
  if (overriders.length === 0) return null;
  const loc = locOf(stmt);
  lowerer.scopes.push(new Map());
  try {
    const source = lowerer.declareHiddenLocal("%faSource", plan.type);
    const recv = (): IrExpr => ({ kind: "varRef", localId: source.id, type: plan.type, loc });
    let iterable: IrExpr = {
      kind: "libCall",
      fn: "readable.iterator",
      args: [recv(), { kind: "boolLit", value: true, type: BOOL, loc }],
      type: DYN,
      loc,
    };
    for (let i = overriders.length - 1; i >= 0; i--) {
      const child = overriders[i]!;
      const sig = child.methods.get("sym:asyncIterator")!;
      const overridden = lowerer.accessorCall(
        child.def.name,
        "sym:asyncIterator",
        {
          kind: "downcast",
          value: recv(),
          type: { kind: "object", className: child.def.name },
          loc,
        },
        lowerer.completeArgs([], sig.params, loc, stmt),
        sig.ret,
        loc,
      );
      iterable = {
        kind: "ternary",
        cond: { kind: "instanceOf", value: recv(), className: child.def.name, type: BOOL, loc },
        then: lowerer.coerceToExpected(overridden, DYN),
        else_: iterable,
        type: DYN,
        loc,
      };
    }
    // Both arms answer an iterator record already (the override's result or
    // the stream's own iterator), and Node's GetIterator steps the method's
    // answer as it is: opening it again would call [Symbol.asyncIterator] a
    // second time and reject a valid next-only iterator.
    const loop = lowerForOfDyn(lowerer, stmt, iterable, undefined, true, false, true);
    return {
      kind: "block",
      body: [
        { kind: "varDecl", localId: source.id, init: streamSource(lowerer, plan, loc), loc },
        loop,
      ],
      loc,
    };
  } finally {
    lowerer.scopes.pop();
  }
}

export function lowerForAwaitBuiltin(lowerer: Lowerer, stmt: ts.ForOfStatement): IrStmt | null {
  const watching = watchEventsCall(lowerer, stmt.expression);
  if (watching) return lowerWatchEvents(lowerer, stmt);
  if (lowerer.mapTypeOf(lowerer.typeOf(stmt.expression))?.kind === "dir")
    return lowerDirEntries(lowerer, stmt);
  const readline = readlinePlan(lowerer, stmt.expression);
  if (readline) return lowerReadlineLines(lowerer, stmt, readline);
  const node = nodeReadablePlan(lowerer, stmt.expression);
  if (node) {
    // A program that wrote Symbol.asyncIterator on an instance or prototype
    // may hand the loop a JS wrapper: the compiled value's checked protocol
    // sees it, the stream's own chunk loop cannot. A getter or setter
    // declared for the member on the static class or a subclass answers the
    // same way and must run, whether the loop names the value or calls the
    // member itself; an override of an explicit call must see the call's
    // answer too. `s.iterator(options)` is a different member, untouched by
    // either. A bridged request body keeps the runtime bridge: the source
    // holds no iterator of its own to open.
    const info = lowerer.classes.get(node.type.className);
    const accessor = info !== undefined && streamSymbolAccessorOnChain(info, "sym:asyncIterator");
    const memberOverride =
      node.shape === "symbol" &&
      info !== undefined &&
      streamSymbolMethodOverriders(info, "sym:asyncIterator").length > 0;
    if (
      (node.shape === "value" || node.shape === "symbol") &&
      (lowerer.replacedSymbolMethods.has("sym:asyncIterator") || accessor || memberOverride)
    ) {
      const loc = locOf(stmt);
      // Dispatch the member through the property on the receiver bound once
      // (a source expression with side effects runs once), so a getter or an
      // override answers as it does in Node.
      lowerer.scopes.push(new Map());
      try {
        const receiver = lowerer.declareHiddenLocal("%faMember", DYN);
        const receiverRef: IrExpr = { kind: "varRef", localId: receiver.id, type: DYN, loc };
        const symbol: IrExpr = {
          kind: "libCall",
          fn: "sym.wellKnown",
          args: [{ kind: "strLit", value: "asyncIterator", type: STRING, loc }],
          type: { kind: "symbol" },
          loc,
        };
        const key = lowerer.coerceToExpected(symbol, DYN);
        const callee: IrExpr = { kind: "dynKeyGet", value: receiverRef, key, type: DYN, loc };
        // The explicit call's arguments evaluate after the member read and
        // before the call, in source order (Node's MemberExpression then
        // ArgumentList): they ride the dynamic call so their effects and
        // values are not lost. A value loop has no call of its own.
        const spreads: { arg: number; what: string }[] = [];
        const args =
          node.shape === "symbol" && ts.isCallExpression(stmt.expression)
            ? stmt.expression.arguments.nodes.map((argument, index) => {
                if (!ts.isSpreadElement(argument)) {
                  return lowerer.lowerExprExpecting(argument, DYN);
                }
                const spelling = ts.getTextOfNode(argument.expression);
                spreads.push({ arg: index, what: spelling });
                return checkedIterableSpread(
                  lowerer,
                  lowerer.lowerExpr(argument.expression),
                  spelling,
                  loc,
                );
              })
            : [];
        const iterator: IrExpr = {
          kind: "dynCall",
          callee,
          receiver: receiverRef,
          calleeName: "value[Symbol.asyncIterator]",
          args,
          ...(spreads.length > 0 ? { spreads } : {}),
          type: DYN,
          loc,
        };
        // The value itself: its member's answer is the iterator the loop
        // steps. The explicit call: that answer is the loop's iterable, and
        // Node's GetIterator opens it once more, so it is not marked open.
        const loop =
          node.shape === "symbol"
            ? lowerForOfDyn(lowerer, stmt, iterator, undefined, true)
            : lowerForOfDyn(lowerer, stmt, iterator, undefined, true, false, true);
        return {
          kind: "block",
          body: [
            {
              kind: "varDecl",
              localId: receiver.id,
              init: lowerer.coerceToExpected(lowerer.lowerExpr(node.source), DYN),
              loc,
            },
            loop,
          ],
          loc,
        };
      } finally {
        lowerer.scopes.pop();
      }
    }
    const overrides = lowerNodeReadableOverrides(lowerer, stmt, node);
    if (overrides) return overrides;
    return lowerNodeReadable(lowerer, stmt, node);
  }
  const web = webReadablePlan(lowerer, stmt.expression);
  if (web) return lowerWebReadable(lowerer, stmt, web);
  const classIterator = classAsyncIteratorPlan(lowerer, stmt.expression);
  if (classIterator) return lowerClassAsyncIterator(lowerer, stmt, classIterator);
  return null;
}
