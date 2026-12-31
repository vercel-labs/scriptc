import { keyedHelperName } from "../stable-names.js";
import { isBuiltinClassInstance } from "./receiver-types.js";
import { strLit, varRef, dynUndefinedExpr } from "../../../ir/build.js";
import { staticTextDecoderEncoding } from "../text-decoder-encoding.js";
import { checkedIterableSpread } from "../checked-iterable-spread.js";
import * as ts from "../../ts7/adapter.js";
import { withoutParenthesesTypeWrappers } from "../../outer-expressions.js";
import { type Lowerer } from "../lowerer.js";
import { locOf } from "../../program.js";
import { InternalCompilerError } from "../../../errors.js";
import { defaultAfterUndefined, lowerStaticallyUndefinedArgument } from "../optional-arguments.js";
import {
  BOOL,
  BYTES_U8,
  DYN,
  F64,
  funcOf,
  type IrExpr,
  type IrLocal,
  type IrStmt,
  type IrType,
  STRING,
  type SrcLoc,
  typeEquals,
  typeKey,
} from "../../../ir/ir.js";
import { lowerBuiltinValuePreservingUndefined, checkedOptionalBuiltinArm } from "./arguments.js";
import { type BuiltinModuleFn } from "../surfaces.js";

/** The input of `decoder.decode(input)`. An undefined input decodes no bytes,
 * as `decode()` does in Node: a statically undefined argument (after its
 * effects) reads as an empty Uint8Array, and the undefined arm of a typed
 * array or view that may be undefined (`Uint8Array | undefined`,
 * `Uint16Array | undefined`) as an empty view of the same type. */
function lowerDecodeInput(lowerer: Lowerer, node: ts.Expression, loc: SrcLoc): IrExpr {
  const undefinedArg = lowerStaticallyUndefinedArgument(lowerer, node);
  if (undefinedArg)
    return defaultAfterUndefined(undefinedArg, {
      kind: "bytesNew",
      source: null,
      type: BYTES_U8,
      loc,
    });
  const value = lowerer.lowerExpr(node);
  if (value.type.kind === "union") {
    const def = lowerer.unions.get(value.type.unionId);
    const view = def?.arms.find((arm) => arm.kind === "bytes");
    if (def?.arms.length === 2 && view && def.arms.some((arm) => arm.kind === "undefinedT"))
      return {
        kind: "nullish",
        left: value,
        right: { kind: "bytesNew", source: null, type: view, loc },
        type: view,
        loc,
      };
  }
  return value;
}

/** The input expression of `encoder.encode(input)`: a statically undefined
 * argument (after its effects) is the parameter's default — the empty
 * string. The ToString conversion is a separate step so it can run after
 * the surplus argument expressions, where Node converts it. */
function lowerEncodeInputRaw(lowerer: Lowerer, node: ts.Expression, loc: SrcLoc): IrExpr {
  const undefinedArg = lowerStaticallyUndefinedArgument(lowerer, node);
  if (undefinedArg) return defaultAfterUndefined(undefinedArg, strLit("", loc));
  return lowerer.lowerExpr(node);
}

/** The USVString conversion of encode's input: a string passes through (the
 * static-undefined default is one), and every other value converts through
 * the runtime's ToString, where a runtime undefined is the default "" — the
 * UTF-8 encoder turns a lone surrogate into U+FFFD and a Symbol throws the
 * conversion's TypeError. */
function encodeInputString(
  lowerer: Lowerer,
  node: ts.Expression | undefined,
  raw: IrExpr,
  loc: SrcLoc,
): IrExpr {
  if (raw.type.kind === "string") return raw;
  const boxed = node !== undefined ? lowerer.coerceInto(node, raw, DYN) : raw;
  return { kind: "libCall", fn: "text.encodeInput", args: [boxed], type: STRING, loc };
}

/** StringDecoder writes preserve pending bytes; end(input) performs the
 * final write and flushes the state. String input passes through unchanged. */
export function lowerStringDecoderMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  if (!isBuiltinClassInstance(lowerer, access.expression, "StringDecoder")) return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const name = access.name.text;
  const loc = locOf(call);
  if (
    (name !== "write" && name !== "end") ||
    call.arguments.nodes.length > 1 ||
    (name === "write" && call.arguments.nodes.length !== 1) ||
    call.arguments.nodes.some(ts.isSpreadElement)
  ) {
    lowerer.noLowering(
      `StringDecoder.${name}`,
      call,
      "use write(input) or end(input?)",
      lowerer.checker.getSymbolAtLocation(access.name),
    );
  }
  const receiver = lowerer.lowerExpr(access.expression);
  if (receiver.type.kind !== "record")
    lowerer.badType(access.expression, lowerer.typeOf(access.expression));
  if (call.arguments.nodes.length === 0) {
    return {
      kind: "call",
      callee: stringDecoderHelper(lowerer, "end", receiver.type.shapeId, loc),
      args: [receiver],
      type: STRING,
      loc,
    };
  }
  const node = call.arguments.nodes[0]!;
  const undefinedArg = name === "end" ? lowerStaticallyUndefinedArgument(lowerer, node) : null;
  if (undefinedArg) {
    const saved = lowerer.declareHiddenLocal("%strdecRecv", receiver.type);
    const result: IrExpr = {
      kind: "call",
      callee: stringDecoderHelper(lowerer, "end", receiver.type.shapeId, loc),
      args: [varRef(saved.id, receiver.type, loc)],
      type: STRING,
      loc,
    };
    return {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: saved.id, init: receiver, loc }],
      result: defaultAfterUndefined(undefinedArg, result),
      type: STRING,
      loc,
    };
  }
  let chunk = lowerBuiltinValuePreservingUndefined(lowerer, node);
  if (chunk.type.kind === "string") {
    const op = name === "end" ? "endString" : "writeString";
    return {
      kind: "call",
      callee: stringDecoderHelper(lowerer, op, receiver.type.shapeId, loc),
      args: [receiver, chunk],
      type: STRING,
      loc,
    };
  }
  // A chunk that crossed the checked-dynamic boundary (a stream "data"
  // payload): the runtime answers Node's write — strings pass through
  // unchanged, ArrayBufferViews decode, anything else throws
  // ERR_INVALID_ARG_TYPE.
  if (chunk.type.kind === "dyn") {
    return {
      kind: "call",
      callee: stringDecoderHelper(
        lowerer,
        name === "end" ? "endDyn" : "writeDyn",
        receiver.type.shapeId,
        loc,
      ),
      args: [receiver, chunk],
      type: STRING,
      loc,
    };
  }
  chunk = checkedOptionalBuiltinArm(lowerer, chunk, BYTES_U8) ?? chunk;
  if (chunk.type.kind === "bytes" && chunk.type.elem !== "u8") {
    chunk = {
      kind: "libCall",
      fn: "bytes.bufferSource",
      args: [lowerer.coerceInto(node, chunk, DYN)],
      type: BYTES_U8,
      loc,
    };
  }
  if (!(chunk.type.kind === "bytes" && chunk.type.elem === "u8")) {
    // Any other value decides at run time, as Node's write does: a string
    // passes through, an ArrayBufferView decodes, and anything else throws.
    const op = name === "end" ? "endDyn" : "writeDyn";
    return {
      kind: "call",
      callee: stringDecoderHelper(lowerer, op, receiver.type.shapeId, loc),
      args: [receiver, lowerer.coerceInto(node, chunk, DYN)],
      type: STRING,
      loc,
    };
  }
  const helper = stringDecoderHelper(
    lowerer,
    name === "end" ? "endChunk" : "write",
    receiver.type.shapeId,
    loc,
  );
  return { kind: "call", callee: helper, args: [receiver, chunk], type: STRING, loc };
}

/** The interned %strdec helpers: write(d, chunk) returns the decoded
 * complete prefix and re-buffers the trailing partial into the pending
 * field; end(d) flushes it. Both thread the packed-f64 state through
 * the pure strdec.* libCalls. */
function stringDecoderHelper(
  lowerer: Lowerer,
  op: "write" | "end" | "endChunk" | "endString" | "writeString" | "writeDyn" | "endDyn",
  shapeId: string,
  loc: SrcLoc,
): string {
  const key = `strdec.${op}`;
  const existing = lowerer.valueHelpers.get(key);
  if (existing) return existing;
  const name = keyedHelperName(lowerer, `%strdec.${op}`, key);
  lowerer.valueHelpers.set(key, name);
  const recT: IrType = { kind: "record", shapeId };

  const pendingRead = (): IrExpr => ({
    kind: "recordGet",
    obj: varRef("d.0", recT, loc),
    shapeId,
    field: "%pending",
    type: F64,
    loc,
  });
  const encRead = (): IrExpr => ({
    kind: "recordGet",
    obj: varRef("d.0", recT, loc),
    shapeId,
    field: "%enc",
    type: STRING,
    loc,
  });
  const params: { localId: string; name: string; type: IrType }[] = [
    { localId: "d.0", name: "d", type: recT },
  ];
  const locals: { id: string; name: string; type: IrType; mutable: boolean }[] = [
    { id: "d.0", name: "d", type: recT, mutable: false },
    { id: "s.0", name: "s", type: STRING, mutable: false },
  ];
  let body: IrStmt[];
  if (op === "write" || op === "endChunk") {
    params.push({ localId: "chunk.0", name: "chunk", type: BYTES_U8 });
    locals.splice(1, 0, { id: "chunk.0", name: "chunk", type: BYTES_U8, mutable: false });
    body = [
      {
        kind: "varDecl",
        localId: "s.0",
        init: {
          kind: "libCall",
          fn: "strdec.write",
          args: [encRead(), pendingRead(), varRef("chunk.0", BYTES_U8, loc)],
          type: STRING,
          loc,
        },
        loc,
      },
      {
        kind: "recordSet",
        obj: varRef("d.0", recT, loc),
        shapeId,
        field: "%pending",
        value: {
          kind: "libCall",
          fn: "strdec.next",
          args: [encRead(), pendingRead(), varRef("chunk.0", BYTES_U8, loc)],
          type: F64,
          loc,
        },
        loc,
      },
      { kind: "return", value: varRef("s.0", STRING, loc), loc },
    ];
  } else {
    body = [
      {
        kind: "varDecl",
        localId: "s.0",
        init: {
          kind: "libCall",
          fn: "strdec.end",
          args: [encRead(), pendingRead()],
          type: STRING,
          loc,
        },
        loc,
      },
      {
        kind: "recordSet",
        obj: varRef("d.0", recT, loc),
        shapeId,
        field: "%pending",
        value: { kind: "numLit", value: 0, type: F64, loc },
        loc,
      },
      { kind: "return", value: varRef("s.0", STRING, loc), loc },
    ];
  }
  if (op === "writeDyn" || op === "endDyn") {
    const dynChunk = { localId: "chunk.0", name: "chunk", type: DYN };
    params.push(dynChunk);
    locals.splice(1, 0, { id: "chunk.0", name: "chunk", type: DYN, mutable: false });
    const writeDyn: IrExpr = {
      kind: "libCall",
      fn: "strdec.writeDyn",
      args: [encRead(), pendingRead(), varRef("chunk.0", DYN, loc)],
      type: STRING,
      loc,
    };
    body = [
      { kind: "varDecl", localId: "s.0", init: writeDyn, loc },
      {
        kind: "recordSet",
        obj: varRef("d.0", recT, loc),
        shapeId,
        field: "%pending",
        value: {
          kind: "libCall",
          fn: "strdec.nextDyn",
          args: [encRead(), pendingRead(), varRef("chunk.0", DYN, loc)],
          type: F64,
          loc,
        },
        loc,
      },
      { kind: "return", value: varRef("s.0", STRING, loc), loc },
    ];
    if (op === "endDyn") {
      // end(buf) is write(buf) followed by the flush of whatever the write
      // left buffered (Node's end).
      locals.push({ id: "tail.0", name: "tail", type: STRING, mutable: false });
      body.splice(
        body.length - 1,
        0,
        {
          kind: "varDecl",
          localId: "tail.0",
          init: {
            kind: "libCall",
            fn: "strdec.end",
            args: [encRead(), pendingRead()],
            type: STRING,
            loc,
          },
          loc,
        },
        {
          kind: "recordSet",
          obj: varRef("d.0", recT, loc),
          shapeId,
          field: "%pending",
          value: { kind: "numLit", value: 0, type: F64, loc },
          loc,
        },
      );
      body[body.length - 1] = {
        kind: "return",
        value: {
          kind: "strConcat",
          left: varRef("s.0", STRING, loc),
          right: varRef("tail.0", STRING, loc),
          type: STRING,
          loc,
        },
        loc,
      };
      // end(undefined) only flushes, as Node's end skips the write when
      // its chunk is undefined.
      const [write, next] = body.splice(0, 2, {
        kind: "varDecl",
        localId: "s.0",
        init: { kind: "strLit", value: "", type: STRING, loc },
        loc,
      });
      if (write?.kind !== "varDecl" || write.init === null || next === undefined)
        throw new InternalCompilerError("StringDecoder.end helper without its write");
      locals.find((local) => local.id === "s.0")!.mutable = true;
      body.splice(1, 0, {
        kind: "if",
        cond: {
          kind: "dynTest",
          test: "undefined",
          value: varRef("chunk.0", DYN, loc),
          type: BOOL,
          loc,
        },
        then: [],
        else_: [{ kind: "assign", localId: "s.0", value: write.init, loc }, next],
        loc,
      });
    }
  }
  if (op === "endString" || op === "writeString") {
    const inputT = STRING;
    params.push({ localId: "chunk.0", name: "chunk", type: inputT });
    locals.push({ id: "chunk.0", name: "chunk", type: inputT, mutable: false });
    if (op === "writeString")
      body = [{ kind: "return", value: varRef("chunk.0", STRING, loc), loc }];
    if (op === "endString")
      body[body.length - 1] = {
        kind: "return",
        value: {
          kind: "strConcat",
          left: varRef("chunk.0", STRING, loc),
          right: varRef("s.0", STRING, loc),
          type: STRING,
          loc,
        },
        loc,
      };
  }
  if (op === "endChunk") {
    locals.push({ id: "tail.0", name: "tail", type: STRING, mutable: false });
    body.splice(
      body.length - 1,
      0,
      {
        kind: "varDecl",
        localId: "tail.0",
        init: {
          kind: "libCall",
          fn: "strdec.end",
          args: [encRead(), pendingRead()],
          type: STRING,
          loc,
        },
        loc,
      },
      {
        kind: "recordSet",
        obj: varRef("d.0", recT, loc),
        shapeId,
        field: "%pending",
        value: { kind: "numLit", value: 0, type: F64, loc },
        loc,
      },
    );
    body[body.length - 1] = {
      kind: "return",
      value: {
        kind: "strConcat",
        left: varRef("s.0", STRING, loc),
        right: varRef("tail.0", STRING, loc),
        type: STRING,
        loc,
      },
      loc,
    };
  }
  lowerer.liftedFns.push({ name, params, returnType: STRING, locals, body, loc });
  return name;
}

type TextCodecCtor = {
  cls: "TextDecoder" | "TextEncoder";
  ctor: ts.NewExpression;
};

/** The arguments of `new TextEncoder(...)`. Node's constructor takes no
 * parameters: each argument is evaluated in order and its value is
 * discarded, so `new TextEncoder("utf-8")` is `new TextEncoder()`. A
 * spread argument is iterated, and throws Node's TypeError when it is not
 * iterable. */
function textEncoderArgumentEffects(lowerer: Lowerer, ctor: ts.NewExpression): IrStmt[] {
  const stmts: IrStmt[] = [];
  for (const arg of ctor.arguments?.nodes ?? []) {
    if (ts.isSpreadElement(arg)) {
      const source = lowerer.lowerExpr(arg.expression);
      const spelling = ts.getTextOfNode(arg.expression);
      const iterated = checkedIterableSpread(lowerer, source, spelling, locOf(arg));
      stmts.push({ kind: "exprStmt", expr: iterated, loc: locOf(arg) });
      continue;
    }
    const value = lowerer.lowerExpr(arg);
    if (
      value.kind !== "unitLit" &&
      value.kind !== "strLit" &&
      value.kind !== "numLit" &&
      value.kind !== "boolLit"
    )
      stmts.push({ kind: "exprStmt", expr: value, loc: locOf(arg) });
  }
  return stmts;
}

/** Box a codec's immutable encoding in an owned record. Unlike erased
 * aliases, this value can live in fields, arguments, and closure captures. */
export function lowerTextCodecNew(
  lowerer: Lowerer,
  ctor: ts.NewExpression,
  cls: TextCodecCtor["cls"],
): IrExpr {
  const args = ctor.arguments?.nodes ?? [];
  const loc = locOf(ctor);
  let encoding: IrExpr = { kind: "numLit", value: -1, type: F64, loc };
  let label: IrExpr | null = null;
  const before: IrStmt[] = [];
  if (cls === "TextEncoder") {
    before.push(...textEncoderArgumentEffects(lowerer, ctor));
  } else if (args.length !== 0) {
    const labelT = lowerer.typeOf(args[0]!);
    const parsed = labelT.isStringLiteralType() ? staticTextDecoderEncoding(labelT.value) : null;
    if (args.length > 2) lowerer.noLowering("new TextDecoder with extra arguments", ctor);
    if (parsed === null) {
      encoding = {
        kind: "libCall",
        fn: "text.decoderEncoding",
        args: [lowerer.lowerExprExpecting(args[0]!, DYN)],
        type: F64,
        loc,
      };
    } else {
      encoding = { kind: "numLit", value: parsed.kind === "utf8" ? -1 : parsed.id, type: F64, loc };
      label = lowerer.lowerExprExpecting(args[0]!, STRING);
    }
  }
  const options = cls === "TextDecoder" && args[1] ? withoutParenthesesTypeWrappers(args[1]) : null;
  const flags = new Map<string, IrExpr>();
  for (const name of ["fatal", "ignoreBOM"])
    flags.set(name, { kind: "boolLit", value: false, type: BOOL, loc });
  if (options && !ts.isObjectLiteralExpression(options)) {
    // Node's order: the label and the options evaluate, String(label) runs,
    // the options are checked (null, objects and functions pass), the label
    // is looked up, then options.fatal and options.ignoreBOM read.
    const held = (name: string, value: IrExpr): IrExpr => {
      const local = lowerer.declareHiddenLocal(name, DYN);
      before.push({ kind: "varDecl", localId: local.id, init: value, loc });
      return varRef(local.id, DYN, loc);
    };
    const labelRef = held(
      "%textDecoderLabel",
      args.length !== 0 ? lowerer.lowerExprExpecting(args[0]!, DYN) : dynUndefinedExpr(loc),
    );
    const optionsRef = held("%textDecoderOptions", lowerer.lowerExprExpecting(options, DYN));
    encoding = {
      kind: "libCall",
      fn: "text.decoderEncodingOptions",
      args: [labelRef, optionsRef],
      type: F64,
      loc,
    };
    label = null;
    for (const name of flags.keys())
      flags.set(name, {
        kind: "libCall",
        fn: "text.decoderFlag",
        args: [optionsRef, strLit(name, loc)],
        type: BOOL,
        loc,
      });
  } else if (options) {
    for (const property of options.properties.nodes) {
      if (
        (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) ||
        !ts.isIdentifier(property.name) ||
        !flags.has(property.name.text)
      )
        lowerer.noLowering("unknown TextDecoder option", property);
      const value = ts.isPropertyAssignment(property) ? property.initializer : property.name;
      // A WebIDL boolean member takes any value through ToBoolean (a
      // string, a number, null), so the value crosses into dyn and the
      // runtime converts it where Node reads the member. The typed call is
      // a static-tier boundary, so the constructor's function stays static.
      flags.set(property.name.text, {
        kind: "libCall",
        fn: "text.decoderFlagValue",
        args: [lowerer.lowerExprExpecting(value, DYN)],
        type: BOOL,
        loc,
      });
    }
  }
  const type = lowerer.mapTypeOf(lowerer.typeOf(ctor));
  if (type?.kind !== "record") lowerer.badType(ctor, lowerer.typeOf(ctor));
  const result: IrExpr = {
    kind: "recordLit",
    fields: [
      { name: `%${cls}`, value: encoding },
      ...(cls === "TextDecoder"
        ? [
            ...[...flags].map(([name, value]) => ({ name: `%${name}`, value })),
            {
              name: "%state",
              // Created by a typed call: the empty streaming state is a
              // boundary value, so a factory that only constructs decoders
              // compiles to the static tier.
              value: {
                kind: "libCall",
                fn: "text.decoderState",
                args: [],
                type: DYN,
                loc,
              } as IrExpr,
            },
          ]
        : []),
    ],
    type,
    loc,
  };
  if (label !== null && label.kind !== "strLit")
    before.push({ kind: "exprStmt", expr: label, loc });
  return before.length === 0 ? result : { kind: "seqExpr", stmts: before, result, type, loc };
}

export function storedTextCodecClassOf(
  lowerer: Lowerer,
  expr: ts.Expression,
): TextCodecCtor["cls"] | null {
  const sym = lowerer.typeOf(expr).getSymbol();
  if (!sym) return null;
  const name = ts.symbolName(sym);
  if (name !== "TextEncoder" && name !== "TextDecoder") return null;
  return sym.declarations.some(
    (d) =>
      (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
      lowerer.isStdlibFile(ts.getSourceFileOfNode(d)),
  )
    ? name
    : null;
}

function lowerStoredTextCodecCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  const cls = storedTextCodecClassOf(lowerer, access.expression);
  if (cls === null || !lowerer.isStdlibMember(access)) return null;
  if (access.name.text !== (cls === "TextEncoder" ? "encode" : "decode")) return null;
  if (call.arguments.nodes.some(ts.isSpreadElement)) {
    lowerer.noLowering(`${cls}.${access.name.text} with spread arguments`, call);
  }
  const usedArgs = cls === "TextDecoder" ? 2 : 1;
  const extraArgs = call.arguments.nodes.slice(usedArgs);
  const loc = locOf(call);
  // The options object literal's `stream` member is an argument expression:
  // it evaluates with the other arguments (below), and only its ToBoolean
  // conversion waits for the call.
  let literalStreamRaw: IrExpr | null = null;
  let literalStreamNode: ts.Expression | null = null;
  let optionsNode: ts.Expression | null = null;
  if (cls === "TextDecoder" && call.arguments.nodes[1]) {
    const options = withoutParenthesesTypeWrappers(call.arguments.nodes[1]);
    // Options outside an object literal are checked and read after the
    // input evaluates (below).
    if (!ts.isObjectLiteralExpression(options)) optionsNode = options;
    for (const property of ts.isObjectLiteralExpression(options) ? options.properties.nodes : []) {
      if (
        (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) ||
        !ts.isIdentifier(property.name) ||
        property.name.text !== "stream"
      )
        lowerer.noLowering("unknown TextDecoder.decode option", property);
      literalStreamNode = ts.isPropertyAssignment(property) ? property.initializer : property.name;
      literalStreamRaw = lowerer.lowerExpr(literalStreamNode);
    }
  }
  // A receiver whose declared type is not one stored codec record (a union
  // that a present-arm or dynamic dispatch owns, a checked-dynamic value) is
  // that path's call.
  const declared = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  if (declared !== null && declared.kind !== "record") return null;
  const receiver = lowerer.lowerExpr(access.expression);
  if (receiver.type.kind !== "record") return null;
  const rawArg: IrExpr =
    call.arguments.nodes.length === 0
      ? cls === "TextEncoder"
        ? strLit("", loc)
        : { kind: "bytesNew", source: null, type: BYTES_U8, loc }
      : cls === "TextEncoder"
        ? lowerEncodeInputRaw(lowerer, call.arguments.nodes[0]!, loc)
        : lowerDecodeInput(lowerer, call.arguments.nodes[0]!, loc);
  // The helper's input value: the decoder's non-byte input crosses into
  // dyn (the helper converts it to bytes after the options are read), and
  // the encoder's input converts through ToString once the call's arguments
  // have all evaluated — after the surplus ones, as Node converts it.
  const dynInput =
    cls === "TextDecoder" && !(rawArg.type.kind === "bytes" && rawArg.type.elem === "u8");
  const convertInput = (raw: IrExpr): IrExpr =>
    cls === "TextEncoder"
      ? encodeInputString(lowerer, call.arguments.nodes[0], raw, loc)
      : dynInput
        ? lowerer.coerceInto(call.arguments.nodes[0]!, raw, DYN)
        : raw;
  const arg = convertInput(rawArg);
  // A dictionary outside an object literal is read where Node's WebIDL
  // conversion reads it: after every argument expression has evaluated.
  const optionsRaw = optionsNode !== null ? lowerer.lowerExprExpecting(optionsNode, DYN) : null;
  // The `stream` value evaluates where Node evaluates it — with the options
  // argument, before the surplus arguments — and converts at the call: an
  // outside literal is read there (Node's dictionary conversion), a literal
  // member only takes its unobservable ToBoolean.
  const streamValue: IrExpr | null = optionsRaw ?? literalStreamRaw;
  const streamArg = (value: IrExpr | null): IrExpr => {
    if (value === null) return { kind: "boolLit", value: false, type: BOOL, loc };
    // A dictionary outside an object literal is read at run time; a literal
    // member's ToBoolean is static (only its unobservable conversion waits).
    if (optionsRaw !== null)
      return { kind: "libCall", fn: "text.decodeStreamOption", args: [value], type: BOOL, loc };
    return lowerer.ensureBool(
      value,
      literalStreamNode ?? (call.arguments.nodes[1] as ts.Expression),
    );
  };
  const key = `textCodec.${cls}.${receiver.type.shapeId}${dynInput ? ".dyn" : ""}`;
  let name = lowerer.valueHelpers.get(key);
  if (!name) {
    name = `%${key}`;
    lowerer.valueHelpers.set(key, name);
    const recT = receiver.type;
    const field = (name: string, type: IrType): IrExpr => ({
      kind: "recordGet",
      obj: varRef("codec.0", recT, loc),
      shapeId: recT.shapeId,
      field: name,
      type,
      loc,
    });
    const input: IrExpr = dynInput
      ? {
          kind: "libCall",
          fn: "text.decoderInput",
          args: [
            varRef("input.0", DYN, loc),
            field("%TextDecoder", F64),
            field("%state", DYN),
            varRef("stream.0", BOOL, loc),
          ],
          type: BYTES_U8,
          loc,
        }
      : varRef("input.0", arg.type, loc);
    const result: IrExpr =
      cls === "TextEncoder"
        ? {
            kind: "libCall",
            fn: "buffer.fromStr",
            args: [input, { kind: "strLit", value: "utf8", type: STRING, loc }],
            type: BYTES_U8,
            loc,
          }
        : {
            kind: "libCall",
            fn: "text.decodeStream",
            args: [
              field("%state", DYN),
              input,
              field("%TextDecoder", F64),
              field("%fatal", BOOL),
              field("%ignoreBOM", BOOL),
              varRef("stream.0", BOOL, loc),
            ],
            type: STRING,
            loc,
          };
    lowerer.liftedFns.push({
      name,
      params: [
        { localId: "codec.0", name: "codec", type: recT },
        { localId: "input.0", name: "input", type: arg.type },
        { localId: "stream.0", name: "stream", type: BOOL },
      ],
      returnType: result.type,
      locals: [
        { id: "codec.0", name: "codec", type: recT, mutable: false },
        { id: "input.0", name: "input", type: arg.type, mutable: false },
        { id: "stream.0", name: "stream", type: BOOL, mutable: false },
      ],
      body: [{ kind: "return", value: result, loc }],
      loc,
    });
  }
  const type: IrType = cls === "TextEncoder" ? BYTES_U8 : STRING;
  const invoke = (recv: IrExpr, input: IrExpr, streaming: IrExpr): IrExpr => ({
    kind: "call",
    callee: name,
    args: [recv, input, streaming],
    type,
    loc,
  });
  if (extraArgs.length === 0) return invoke(receiver, arg, streamArg(streamValue));
  /* The receiver, the input and the options expressions evaluate, then the
   * arguments the call ignores (Node evaluates them and drops them), then
   * the conversions and the call. */
  // A literal member's ToBoolean is unobservable, so the boolean answer is
  // bound where Node evaluates the argument; that also keeps a void-typed
  // literal (a call that only throws) out of the local, which has no storage.
  // A dictionary outside an object literal is read at the call, so its raw
  // value is what the local holds.
  const literalStreamArg =
    optionsRaw === null && streamValue !== null ? streamArg(streamValue) : null;
  const recvLocal = lowerer.declareHiddenLocal("%codecReceiver", receiver.type);
  const argLocal = lowerer.declareHiddenLocal("%codecInput", rawArg.type);
  const streamLocal =
    streamValue !== null
      ? lowerer.declareHiddenLocal("%codecStream", literalStreamArg?.type ?? streamValue.type)
      : null;
  const stmts: IrStmt[] = [
    { kind: "varDecl", localId: recvLocal.id, init: receiver, loc },
    { kind: "varDecl", localId: argLocal.id, init: rawArg, loc },
  ];
  if (streamLocal !== null && streamValue !== null)
    stmts.push({
      kind: "varDecl",
      localId: streamLocal.id,
      init: literalStreamArg ?? streamValue,
      loc,
    });
  for (const extra of extraArgs) {
    const value = lowerer.lowerExpr(extra);
    if (value.kind !== "unitLit") stmts.push({ kind: "exprStmt", expr: value, loc: value.loc });
  }
  return {
    kind: "seqExpr",
    stmts,
    result: invoke(
      varRef(recvLocal.id, recvLocal.type, loc),
      convertInput(varRef(argLocal.id, argLocal.type, loc)),
      streamArg(streamLocal !== null ? varRef(streamLocal.id, streamLocal.type, loc) : null),
    ),
    type,
    loc,
  };
}

/** A direct construction of THE stdlib TextEncoder/TextDecoder, through
 * type-only wrappers. Name alone is never enough: a user class with the
 * same spelling keeps the ordinary class lowering. */
function directTextCodecCtorOf(lowerer: Lowerer, expr: ts.Expression): TextCodecCtor | null {
  const ctor = withoutParenthesesTypeWrappers(expr);
  if (!ts.isNewExpression(ctor)) return null;
  const callee = withoutParenthesesTypeWrappers(ctor.expression);
  if (!ts.isIdentifier(callee)) return null;
  if (callee.text !== "TextDecoder" && callee.text !== "TextEncoder") return null;
  const sym = lowerer.resolveValueSymbol(callee);
  if (!sym || !lowerer.isStdlibSymbol(sym)) return null;
  const name = ts.symbolName(sym);
  if (name !== "TextDecoder" && name !== "TextEncoder") return null;
  return { cls: name, ctor };
}

/** Whether `type` is the `{ read, written }` record the typed encodeInto
 * entry fills: two number fields and nothing else. */
function encodeIntoResultShape(
  lowerer: Lowerer,
  type: IrType,
): type is IrType & { kind: "record" } {
  if (type.kind !== "record") return false;
  const shape = lowerer.shapes.get(type.shapeId);
  if (shape === undefined || shape.indexValue || shape.tuple === true) return false;
  if (shape.fields.length !== 2) return false;
  return (
    shape.fields.every((field) => field.type.kind === "f64") &&
    shape.fields.some((field) => field.name === "read") &&
    shape.fields.some((field) => field.name === "written")
  );
}

/** The function type a `.bind` call on `encoder.encodeInto` produces, read
 * from the `encodeInto` declaration on the receiver. Unchecked JavaScript
 * infers the method's own value, and so the bind's result, as `any`, and the
 * declaration is then the only signature the bound value carries:
 * `OmitThisParameter<T>` of a method with no explicit `this` parameter is the
 * method's own function type. (#5705) */
function declaredEncodeIntoBoundType(
  lowerer: Lowerer,
  methodAccess: ts.PropertyAccessExpression,
  boundCount: number,
): (IrType & { kind: "func" }) | null {
  const symbol = lowerer.checker.getPropertyOfType(
    lowerer.typeOf(methodAccess.expression),
    methodAccess.name.text,
  );
  if (symbol === undefined) return null;
  const mapped = lowerer.mapTypeOf(
    lowerer.checker.getTypeOfSymbolAtLocation(symbol, methodAccess.name),
  );
  if (mapped === null || mapped.kind !== "func" || mapped.params.length < boundCount) return null;
  return funcOf(mapped.params.slice(boundCount), mapped.ret) as IrType & { kind: "func" };
}

/** `encoder.encodeInto.bind(encoder[, src[, dst]])`: a lifted closure whose
 * body runs the same typed encodeInto entry a direct call takes, with the
 * values the bind call already evaluated. The bind's this value must be a
 * TextEncoder: the bound function would throw Node's brand-check TypeError
 * on any other receiver at call time, and a value the checker types as
 * TextEncoder is one at run time. Bound arguments keep their static types
 * (the entry takes a string and a Uint8Array), so no conversion moves from
 * call time to bind time. */
function lowerTextCodecMethodBind(
  lowerer: Lowerer,
  call: ts.CallExpression,
  bind: ts.PropertyAccessExpression,
): IrExpr | null {
  const methodAccess = bind.expression;
  if (!ts.isPropertyAccessExpression(methodAccess) || methodAccess.questionDotToken) return null;
  if (methodAccess.name.text !== "encodeInto") return null;
  if (storedTextCodecClassOf(lowerer, methodAccess.expression) !== "TextEncoder") return null;
  if (!lowerer.isStdlibMember(methodAccess)) return null;
  const args = call.arguments.nodes;
  if (args.length === 0 || args.some(ts.isSpreadElement) || args.length > 3) {
    lowerer.noLowering(
      "this TextEncoder.encodeInto.bind form",
      call,
      "bind the encoder, then at most the string and the destination array",
    );
  }
  const thisArg = args[0]!;
  if (storedTextCodecClassOf(lowerer, thisArg) !== "TextEncoder") {
    lowerer.noLowering(
      "TextEncoder.encodeInto.bind whose this value is not a TextEncoder",
      call,
      "bind a TextEncoder: encoder.encodeInto.bind(encoder)",
    );
  }
  // Checked code gives the bound method its own function type. Unchecked
  // JavaScript gives the method's value, and so the bind's result, the type
  // `any`; that case takes the declaration's signature, which the shape check
  // below still holds to the typed encodeInto entry.
  const bindType = lowerer.mapTypeOf(lowerer.typeOf(call));
  const boundType =
    bindType !== null && bindType.kind === "func"
      ? bindType
      : declaredEncodeIntoBoundType(lowerer, methodAccess, args.length - 1);
  const fullParams: readonly IrType[] = [STRING, BYTES_U8];
  const boundArgs = args.slice(1);
  const exactShape =
    boundType !== null &&
    encodeIntoResultShape(lowerer, boundType.ret) &&
    boundType.params.length === fullParams.length - boundArgs.length &&
    boundType.params.every((type, i) => typeEquals(type, fullParams[boundArgs.length + i]!));
  if (!exactShape) {
    lowerer.noLowering(
      "this TextEncoder.encodeInto.bind form",
      call,
      "bind the encoder with a string source and a Uint8Array destination",
    );
  }
  const funcType = boundType as IrType & { kind: "func" };
  const loc = locOf(call);
  const stmts: IrStmt[] = [];
  // Node reads the method off its receiver, then the bind arguments, left to
  // right. The receiver read and the this value are pure for a TextEncoder
  // binding, but the expressions' own evaluation still happens.
  for (const expr of [methodAccess.expression, thisArg]) {
    const value = lowerer.lowerExpr(expr);
    if (value.kind !== "unitLit") stmts.push({ kind: "exprStmt", expr: value, loc: value.loc });
  }
  const captured: IrLocal[] = [];
  for (let i = 0; i < boundArgs.length; i++) {
    const boundTypeIr = lowerer.mapTypeOf(lowerer.typeOf(boundArgs[i]!));
    if (boundTypeIr === null || !typeEquals(boundTypeIr, fullParams[i]!))
      lowerer.noLowering(
        "this TextEncoder.encodeInto.bind form",
        call,
        "bind the encoder with a string source and a Uint8Array destination",
      );
    const value = lowerer.lowerExpr(boundArgs[i]!);
    const local = lowerer.declareHiddenLocal(`%encodeIntoBound${i}`, fullParams[i]!);
    local.boxed = true;
    stmts.push({ kind: "varDecl", localId: local.id, init: value, loc: value.loc });
    captured.push(local);
  }
  const name = keyedHelperName(
    lowerer,
    "%text.encodeInto.bind",
    `${boundArgs.length}:${typeKey(funcType)}`,
  );
  if (lowerer.liftedFnNamed(name) === undefined) {
    const captures = captured.map((local, i) => ({
      localId: `c.${i}`,
      name: `c${i}`,
      type: local.type,
    }));
    const params = funcType.params.map((type, i) => ({ localId: `p.${i}`, name: `p${i}`, type }));
    const argumentRefs: IrExpr[] = [
      ...captures.map((capture) => varRef(capture.localId, capture.type, loc)),
      ...params.map((param) => varRef(param.localId, param.type, loc)),
    ];
    lowerer.liftedFns.push({
      name,
      params,
      returnType: funcType.ret,
      captures,
      locals: [
        ...captures.map((capture) => ({
          id: capture.localId,
          name: capture.name,
          type: capture.type,
          mutable: false,
          boxed: true,
        })),
        ...params.map((param) => ({
          id: param.localId,
          name: param.name,
          type: param.type,
          mutable: false,
        })),
      ],
      body: [
        {
          kind: "return",
          value: {
            kind: "libCall",
            fn: "text.encodeIntoStr",
            args: argumentRefs,
            type: funcType.ret,
            loc,
          },
          loc,
        },
      ],
      loc,
    });
  }
  const bound: IrExpr = {
    kind: "closure",
    fnName: name,
    captures: captured.map((local) => local.id),
    type: funcType,
    loc,
  };
  return stmts.length === 0
    ? bound
    : { kind: "seqExpr", stmts, result: bound, type: funcType, loc };
}

/** Inline codec calls avoid allocating a receiver; stored receivers use
 * the owned record path above. decode is the runtime's WHATWG
 * decode for every recognized static label (with BOM handling for the
 * Unicode encodings); a zero-argument decode() is "" like the spec's.
 * encode IS Buffer.from(s, "utf8") — both encode the string's UTF-8 with
 * each lone surrogate as U+FFFD, exactly what the spec's encoder emits.
 * Null when this is neither supported form. */
export function lowerTextCodecCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken || access.questionDotToken) return null;
  const member = access.name.text;
  if (member === "bind") {
    const bound = lowerTextCodecMethodBind(lowerer, call, access);
    if (bound !== null) return bound;
  }
  if (
    member === "encodeInto" &&
    storedTextCodecClassOf(lowerer, access.expression) === "TextEncoder" &&
    lowerer.isStdlibMember(access)
  ) {
    if (call.arguments.nodes.length !== 2 || call.arguments.nodes.some(ts.isSpreadElement))
      lowerer.noLowering("TextEncoder.encodeInto with this argument shape", call);
    const loc = locOf(call);
    const receiver = lowerer.lowerExpr(access.expression);
    const type = lowerer.mapTypeOf(lowerer.typeOf(call));
    if (!type) lowerer.badType(call, lowerer.typeOf(call));
    // A statically typed string into a statically typed Uint8Array takes
    // the runtime's typed entry (scr_text_encode_into_str): neither operand
    // is boxed as a dynamic value, and the two counts are written into the
    // { read, written } record the call site expects instead of a dynamic
    // object the compiler then re-checks field by field. Anything less
    // exact — an `any` operand, a Buffer or another view, another result
    // type — keeps the checked-dynamic call below.
    const [sourceNode, destinationNode] = call.arguments.nodes as [ts.Expression, ts.Expression];
    // The types are read off the expressions that evaluate: a type-only
    // wrapper (`x as string`) states the type the call site wants, not the
    // one the operand produces, and the typed entry needs the operand's own
    // representation. A wrapper whose operand is a union keeps the dynamic
    // path, which converts it.
    const sourceOperand = withoutParenthesesTypeWrappers(sourceNode);
    const destinationOperand = withoutParenthesesTypeWrappers(destinationNode);
    const sourceType = lowerer.mapTypeOf(lowerer.typeOf(sourceOperand));
    const destinationType = lowerer.mapTypeOf(lowerer.typeOf(destinationOperand));
    if (
      sourceType?.kind === "string" &&
      destinationType?.kind === "bytes" &&
      destinationType.elem === "u8" &&
      encodeIntoResultShape(lowerer, type)
    ) {
      const typed: IrExpr = {
        kind: "libCall",
        fn: "text.encodeIntoStr",
        args: [
          lowerer.lowerExprExpecting(sourceOperand, STRING),
          lowerer.lowerExpr(destinationOperand),
        ],
        type,
        loc,
      };
      const coerced = lowerer.coerceInto(call, typed, type);
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: receiver, loc }],
        result: coerced,
        type,
        loc,
      };
    }
    const result: IrExpr = {
      kind: "libCall",
      fn: "text.encodeInto",
      args: call.arguments.nodes.map((arg) =>
        lowerer.lowerExprExpecting(withoutParenthesesTypeWrappers(arg), DYN),
      ),
      type: DYN,
      loc,
    };
    const checked = lowerer.coerceInto(call, result, type);
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: receiver, loc }],
      result: checked,
      type,
      loc,
    };
  }
  if (member !== "decode" && member !== "encode") return null;
  const info = directTextCodecCtorOf(lowerer, access.expression);
  if (info === null) return lowerStoredTextCodecCall(lowerer, call, access);
  if (!lowerer.isStdlibMember(access)) return null;
  const { cls, ctor: recv } = info;
  if (
    cls === "TextDecoder" &&
    ((recv.arguments?.nodes.length ?? 0) > 1 || call.arguments.nodes.length > 1)
  )
    return lowerStoredTextCodecCall(lowerer, call, access);
  if (
    !(cls === "TextDecoder" && member === "decode") &&
    !(cls === "TextEncoder" && member === "encode")
  ) {
    return null;
  }
  const loc = locOf(call);
  const ctorArgs = recv.arguments?.nodes ?? [];
  if (cls === "TextDecoder") {
    // The label must be statically known. A literal-typed effectful inline
    // expression is accepted, but its evaluation is sequenced before the
    // decode below, just as stored decoders evaluate it at construction.
    const labelT = ctorArgs.length >= 1 ? lowerer.typeOf(ctorArgs[0]!) : null;
    const encoding =
      ctorArgs.length === 0
        ? ({ kind: "utf8" } as const)
        : labelT !== null && labelT.isStringLiteralType()
          ? staticTextDecoderEncoding(labelT.value)
          : null;
    if (ctorArgs.length > 1 || encoding === null) {
      return lowerStoredTextCodecCall(lowerer, call, access);
    }
    const labelEffect =
      ctorArgs.length === 1 ? lowerer.lowerExprExpecting(ctorArgs[0]!, STRING) : null;
    const afterLabel = (result: IrExpr): IrExpr =>
      labelEffect === null || labelEffect.kind === "strLit"
        ? result
        : {
            kind: "seqExpr",
            stmts: [{ kind: "exprStmt", expr: labelEffect, loc: labelEffect.loc }],
            result,
            type: result.type,
            loc,
          };
    if (call.arguments.nodes.length === 0) {
      // decode() with no input is "" per spec — nothing to evaluate.
      return afterLabel({ kind: "strLit", value: "", type: STRING, loc });
    }
    if (call.arguments.nodes.length !== 1) {
      lowerer.noLowering(
        "decode with a stream option",
        call,
        "streaming decode has no lowering — decode whole buffers",
      );
    }
    const argNode = call.arguments.nodes[0]!;
    let arg = lowerDecodeInput(lowerer, argNode, loc);
    if (!(arg.type.kind === "bytes" && arg.type.elem === "u8")) {
      // A fresh decoder holds no stream state (undefined below).
      arg = {
        kind: "libCall",
        fn: "text.decoderInput",
        args: [
          lowerer.coerceInto(argNode, arg, DYN),
          { kind: "numLit", value: encoding.kind === "utf8" ? -1 : encoding.id, type: F64, loc },
          dynUndefinedExpr(loc),
          { kind: "boolLit", value: false, type: BOOL, loc },
        ],
        type: BYTES_U8,
        loc,
      };
    }
    const decoded: IrExpr =
      encoding.kind === "utf8"
        ? { kind: "libCall", fn: "text.decode", args: [arg], type: STRING, loc }
        : {
            kind: "libCall",
            fn: "text.decodeLegacy",
            args: [arg, { kind: "numLit", value: encoding.id, type: F64, loc }],
            type: STRING,
            loc,
          };
    return afterLabel(decoded);
  }
  const ctorEffects = textEncoderArgumentEffects(lowerer, recv);
  if (call.arguments.nodes.some(ts.isSpreadElement)) {
    lowerer.noLowering("TextEncoder.encode with spread arguments", call);
  }
  const rawInput =
    call.arguments.nodes.length === 0
      ? strLit("", loc)
      : lowerEncodeInputRaw(lowerer, call.arguments.nodes[0]!, loc);
  /* The USVString conversion runs when the call's arguments have all
   * evaluated — after the surplus ones, as Node converts it. */
  const convert = (raw: IrExpr): IrExpr =>
    encodeInputString(lowerer, call.arguments.nodes[0], raw, loc);
  const enc: IrExpr = { kind: "strLit", value: "utf8", type: STRING, loc };
  const invoke = (input: IrExpr): IrExpr => ({
    kind: "libCall",
    fn: "buffer.fromStr",
    args: [input, enc],
    type: BYTES_U8,
    loc,
  });
  const extraArgs = call.arguments.nodes.slice(1);
  if (extraArgs.length === 0) {
    const encoded = invoke(convert(rawInput));
    return ctorEffects.length === 0
      ? encoded
      : { kind: "seqExpr", stmts: ctorEffects, result: encoded, type: BYTES_U8, loc };
  }
  /* The input expression evaluates, then the arguments Node ignores, then
   * the conversion and the call. */
  const inputLocal = lowerer.declareHiddenLocal("%encodeInput", rawInput.type);
  const stmts: IrStmt[] = [
    ...ctorEffects,
    { kind: "varDecl", localId: inputLocal.id, init: rawInput, loc },
  ];
  for (const extra of extraArgs) {
    const value = lowerer.lowerExpr(extra);
    if (value.kind !== "unitLit") stmts.push({ kind: "exprStmt", expr: value, loc: value.loc });
  }
  return {
    kind: "seqExpr",
    stmts,
    result: invoke(convert(varRef(inputLocal.id, inputLocal.type, loc))),
    type: BYTES_U8,
    loc,
  };
}

export function lowerBufferEncodingCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  bi: { module: string; member: string },
  fn: BuiltinModuleFn,
  loc: SrcLoc,
): IrExpr {
  if (expr.arguments.nodes.some(ts.isSpreadElement))
    lowerer.noLowering("buffer encoding call with spread arguments", expr);
  const arity = bi.member === "transcode" ? 3 : 1;
  const args = Array.from({ length: arity }, (_, index) =>
    expr.arguments.nodes[index]
      ? lowerer.lowerExprExpecting(
          withoutParenthesesTypeWrappers(expr.arguments.nodes[index]!),
          DYN,
        )
      : dynUndefinedExpr(loc),
  );
  if (expr.arguments.nodes.length > arity)
    lowerer.noLowering("buffer encoding call with extra arguments", expr);
  return { kind: "libCall", fn: fn.fn, args, type: fn.result, loc };
}
