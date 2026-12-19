// Generated from packages/compiler/src/ir/ir.ts by scripts/generate-ir-fields.mjs.
// Run `pnpm generate:ir-fields` after changing the fields of an IR node.
import type { IrExpr, IrStmt, IrType } from "./ir.js";

/** Calls `visit` with each string field of `node` (including `kind`) and its
 * name: the string values `for (const key in node)` finds on a node, read
 * by name in the order ir.ts declares them. */
export function eachStringField(
  node: IrExpr | IrStmt,
  visit: (value: string, field: string) => void,
): void {
  switch (node.kind) {
    case "arrIntrinsic": {
      visit(node.kind, "kind");
      visit(node.method, "method");
      return;
    }
    case "arrayDelete": {
      visit(node.kind, "kind");
      return;
    }
    case "arrayGet": {
      visit(node.kind, "kind");
      return;
    }
    case "arrayHas": {
      visit(node.kind, "kind");
      return;
    }
    case "arrayLit": {
      visit(node.kind, "kind");
      return;
    }
    case "arrayNewLen": {
      visit(node.kind, "kind");
      return;
    }
    case "arrayRetype": {
      visit(node.kind, "kind");
      visit(node.unionId, "unionId");
      visit(node.fallback, "fallback");
      return;
    }
    case "arraySet": {
      visit(node.kind, "kind");
      return;
    }
    case "arraySetLength": {
      visit(node.kind, "kind");
      return;
    }
    case "arraySetUndefined": {
      visit(node.kind, "kind");
      return;
    }
    case "arrayState": {
      visit(node.kind, "kind");
      return;
    }
    case "assign": {
      visit(node.kind, "kind");
      visit(node.localId, "localId");
      return;
    }
    case "assignExpr": {
      visit(node.kind, "kind");
      visit(node.localId, "localId");
      return;
    }
    case "awaitExpr": {
      visit(node.kind, "kind");
      return;
    }
    case "awaitUnionExpr": {
      visit(node.kind, "kind");
      return;
    }
    case "bin": {
      visit(node.kind, "kind");
      visit(node.op, "op");
      return;
    }
    case "block": {
      visit(node.kind, "kind");
      return;
    }
    case "boolLit": {
      visit(node.kind, "kind");
      return;
    }
    case "break": {
      visit(node.kind, "kind");
      if (typeof node.label === "string") visit(node.label, "label");
      return;
    }
    case "bytesIntrinsic": {
      visit(node.kind, "kind");
      visit(node.method, "method");
      return;
    }
    case "bytesNew": {
      visit(node.kind, "kind");
      return;
    }
    case "bytesSet": {
      visit(node.kind, "kind");
      return;
    }
    case "call": {
      visit(node.kind, "kind");
      visit(node.callee, "callee");
      return;
    }
    case "callValue": {
      visit(node.kind, "kind");
      return;
    }
    case "caughtCheck": {
      visit(node.kind, "kind");
      visit(node.className, "className");
      return;
    }
    case "caughtNarrow": {
      visit(node.kind, "kind");
      return;
    }
    case "caughtTest": {
      visit(node.kind, "kind");
      visit(node.test, "test");
      if (typeof node.className === "string") visit(node.className, "className");
      return;
    }
    case "caughtToDyn": {
      visit(node.kind, "kind");
      return;
    }
    case "chainRecv": {
      visit(node.kind, "kind");
      visit(node.id, "id");
      return;
    }
    case "classRef": {
      visit(node.kind, "kind");
      visit(node.className, "className");
      return;
    }
    case "closure": {
      visit(node.kind, "kind");
      visit(node.fnName, "fnName");
      return;
    }
    case "constCell": {
      visit(node.kind, "kind");
      return;
    }
    case "continue": {
      visit(node.kind, "kind");
      if (typeof node.label === "string") visit(node.label, "label");
      return;
    }
    case "doWhile": {
      visit(node.kind, "kind");
      return;
    }
    case "downcast": {
      visit(node.kind, "kind");
      return;
    }
    case "dynApply": {
      visit(node.kind, "kind");
      visit(node.calleeName, "calleeName");
      return;
    }
    case "dynArrLit": {
      visit(node.kind, "kind");
      return;
    }
    case "dynCall": {
      visit(node.kind, "kind");
      visit(node.calleeName, "calleeName");
      return;
    }
    case "dynCheck": {
      visit(node.kind, "kind");
      if (typeof node.inferredSite === "string") visit(node.inferredSite, "inferredSite");
      if (typeof node.pathKey === "string") visit(node.pathKey, "pathKey");
      return;
    }
    case "dynDestrCheck": {
      visit(node.kind, "kind");
      visit(node.spelling, "spelling");
      if (typeof node.firstProp === "string") visit(node.firstProp, "firstProp");
      return;
    }
    case "dynFrom": {
      visit(node.kind, "kind");
      if (typeof node.fnName === "string") visit(node.fnName, "fnName");
      return;
    }
    case "dynHasKey": {
      visit(node.kind, "kind");
      visit(node.key, "key");
      return;
    }
    case "dynInvoke": {
      visit(node.kind, "kind");
      visit(node.method, "method");
      visit(node.calleeName, "calleeName");
      return;
    }
    case "dynIterN": {
      visit(node.kind, "kind");
      if (typeof node.notIterableMessage === "string") visit(node.notIterableMessage, "notIterableMessage");
      return;
    }
    case "dynKeyGet": {
      visit(node.kind, "kind");
      return;
    }
    case "dynObjLit": {
      visit(node.kind, "kind");
      return;
    }
    case "dynScalarEq": {
      visit(node.kind, "kind");
      return;
    }
    case "dynTest": {
      visit(node.kind, "kind");
      visit(node.test, "test");
      if (typeof node.bytesElem === "string") visit(node.bytesElem, "bytesElem");
      return;
    }
    case "exprStmt": {
      visit(node.kind, "kind");
      return;
    }
    case "ffiCall": {
      visit(node.kind, "kind");
      visit(node.import, "import");
      return;
    }
    case "fieldAbsent": {
      visit(node.kind, "kind");
      if (typeof node.unionId === "string") visit(node.unionId, "unionId");
      return;
    }
    case "fieldGet": {
      visit(node.kind, "kind");
      visit(node.className, "className");
      visit(node.field, "field");
      return;
    }
    case "fieldIncDec": {
      visit(node.kind, "kind");
      visit(node.op, "op");
      visit(node.className, "className");
      visit(node.field, "field");
      return;
    }
    case "fieldSet": {
      visit(node.kind, "kind");
      visit(node.className, "className");
      visit(node.field, "field");
      return;
    }
    case "for": {
      visit(node.kind, "kind");
      return;
    }
    case "forOf": {
      visit(node.kind, "kind");
      visit(node.localId, "localId");
      return;
    }
    case "genBindBarrier": {
      visit(node.kind, "kind");
      return;
    }
    case "genResume": {
      visit(node.kind, "kind");
      visit(node.mode, "mode");
      return;
    }
    case "if": {
      visit(node.kind, "kind");
      return;
    }
    case "incDec": {
      visit(node.kind, "kind");
      visit(node.op, "op");
      visit(node.localId, "localId");
      return;
    }
    case "instanceOf": {
      visit(node.kind, "kind");
      visit(node.className, "className");
      return;
    }
    case "instanceOfValue": {
      visit(node.kind, "kind");
      return;
    }
    case "intrinsic": {
      visit(node.kind, "kind");
      visit(node.name, "name");
      return;
    }
    case "jsonStringify": {
      visit(node.kind, "kind");
      if (typeof node.indent === "string") visit(node.indent, "indent");
      return;
    }
    case "libCall": {
      visit(node.kind, "kind");
      visit(node.fn, "fn");
      return;
    }
    case "logical": {
      visit(node.kind, "kind");
      visit(node.op, "op");
      return;
    }
    case "mapIntrinsic": {
      visit(node.kind, "kind");
      visit(node.method, "method");
      return;
    }
    case "mapNew": {
      visit(node.kind, "kind");
      return;
    }
    case "moduleNsRef": {
      visit(node.kind, "kind");
      visit(node.moduleId, "moduleId");
      return;
    }
    case "new": {
      visit(node.kind, "kind");
      visit(node.className, "className");
      return;
    }
    case "newPromise": {
      visit(node.kind, "kind");
      return;
    }
    case "newValue": {
      visit(node.kind, "kind");
      return;
    }
    case "nullish": {
      visit(node.kind, "kind");
      return;
    }
    case "numLit": {
      visit(node.kind, "kind");
      if (typeof node.spelling === "string") visit(node.spelling, "spelling");
      return;
    }
    case "optChain": {
      visit(node.kind, "kind");
      visit(node.id, "id");
      return;
    }
    case "orDefault": {
      visit(node.kind, "kind");
      if (typeof node.retag === "string") visit(node.retag, "retag");
      return;
    }
    case "promiseVoidWiden": {
      visit(node.kind, "kind");
      return;
    }
    case "promiseWithResolvers": {
      visit(node.kind, "kind");
      return;
    }
    case "recordClone": {
      visit(node.kind, "kind");
      return;
    }
    case "recordGet": {
      visit(node.kind, "kind");
      visit(node.shapeId, "shapeId");
      visit(node.field, "field");
      return;
    }
    case "recordHas": {
      visit(node.kind, "kind");
      visit(node.shapeId, "shapeId");
      visit(node.field, "field");
      return;
    }
    case "recordKeyDelete": {
      visit(node.kind, "kind");
      visit(node.shapeId, "shapeId");
      return;
    }
    case "recordKeyGet": {
      visit(node.kind, "kind");
      visit(node.shapeId, "shapeId");
      return;
    }
    case "recordKeySet": {
      visit(node.kind, "kind");
      visit(node.shapeId, "shapeId");
      return;
    }
    case "recordLit": {
      visit(node.kind, "kind");
      return;
    }
    case "recordNullProto": {
      visit(node.kind, "kind");
      visit(node.shapeId, "shapeId");
      return;
    }
    case "recordOvfHas": {
      visit(node.kind, "kind");
      visit(node.shapeId, "shapeId");
      return;
    }
    case "recordOvfKeys": {
      visit(node.kind, "kind");
      visit(node.shapeId, "shapeId");
      return;
    }
    case "recordSet": {
      visit(node.kind, "kind");
      visit(node.shapeId, "shapeId");
      visit(node.field, "field");
      return;
    }
    case "regexIntrinsic": {
      visit(node.kind, "kind");
      visit(node.method, "method");
      return;
    }
    case "regexLit": {
      visit(node.kind, "kind");
      visit(node.pattern, "pattern");
      visit(node.flags, "flags");
      return;
    }
    case "rethrow": {
      visit(node.kind, "kind");
      visit(node.localId, "localId");
      return;
    }
    case "return": {
      visit(node.kind, "kind");
      return;
    }
    case "runtimeFence": {
      visit(node.kind, "kind");
      visit(node.code, "code");
      visit(node.message, "message");
      if (typeof node.errorClass === "string") visit(node.errorClass, "errorClass");
      return;
    }
    case "selfRef": {
      visit(node.kind, "kind");
      return;
    }
    case "seqExpr": {
      visit(node.kind, "kind");
      return;
    }
    case "setIntrinsic": {
      visit(node.kind, "kind");
      visit(node.method, "method");
      return;
    }
    case "setNew": {
      visit(node.kind, "kind");
      return;
    }
    case "strCmp": {
      visit(node.kind, "kind");
      visit(node.op, "op");
      return;
    }
    case "strConcat": {
      visit(node.kind, "kind");
      return;
    }
    case "strEq": {
      visit(node.kind, "kind");
      return;
    }
    case "strIntrinsic": {
      visit(node.kind, "kind");
      visit(node.method, "method");
      return;
    }
    case "strLit": {
      visit(node.kind, "kind");
      visit(node.value, "value");
      return;
    }
    case "switch": {
      visit(node.kind, "kind");
      return;
    }
    case "templateStrings": {
      visit(node.kind, "kind");
      visit(node.key, "key");
      return;
    }
    case "ternary": {
      visit(node.kind, "kind");
      return;
    }
    case "throw": {
      visit(node.kind, "kind");
      return;
    }
    case "toBool": {
      visit(node.kind, "kind");
      return;
    }
    case "toString": {
      visit(node.kind, "kind");
      return;
    }
    case "tryCatch": {
      visit(node.kind, "kind");
      if (typeof node.catchLocalId === "string") visit(node.catchLocalId, "catchLocalId");
      return;
    }
    case "unary": {
      visit(node.kind, "kind");
      visit(node.op, "op");
      return;
    }
    case "unionDisc": {
      visit(node.kind, "kind");
      visit(node.unionId, "unionId");
      visit(node.field, "field");
      return;
    }
    case "unionEq": {
      visit(node.kind, "kind");
      visit(node.unionId, "unionId");
      return;
    }
    case "unionFuncEq": {
      visit(node.kind, "kind");
      visit(node.unionId, "unionId");
      return;
    }
    case "unionIsTag": {
      visit(node.kind, "kind");
      visit(node.unionId, "unionId");
      return;
    }
    case "unionKeyGet": {
      visit(node.kind, "kind");
      visit(node.unionId, "unionId");
      return;
    }
    case "unionNarrow": {
      visit(node.kind, "kind");
      visit(node.unionId, "unionId");
      return;
    }
    case "unionRetype": {
      visit(node.kind, "kind");
      visit(node.fromId, "fromId");
      visit(node.unionId, "unionId");
      return;
    }
    case "unionWrap": {
      visit(node.kind, "kind");
      visit(node.unionId, "unionId");
      return;
    }
    case "unitLit": {
      visit(node.kind, "kind");
      visit(node.unit, "unit");
      return;
    }
    case "upcast": {
      visit(node.kind, "kind");
      return;
    }
    case "varDecl": {
      visit(node.kind, "kind");
      visit(node.localId, "localId");
      return;
    }
    case "varRef": {
      visit(node.kind, "kind");
      visit(node.localId, "localId");
      return;
    }
    case "viewOf": {
      visit(node.kind, "kind");
      if (typeof node.adapter === "string") visit(node.adapter, "adapter");
      return;
    }
    case "viewSource": {
      visit(node.kind, "kind");
      if (typeof node.adapter === "string") visit(node.adapter, "adapter");
      return;
    }
    case "virtualCall": {
      visit(node.kind, "kind");
      visit(node.className, "className");
      visit(node.method, "method");
      return;
    }
    case "while": {
      visit(node.kind, "kind");
      return;
    }
    case "yieldExpr": {
      visit(node.kind, "kind");
      return;
    }
  }
}

/** What a field walk reports (walkExprFields): each expression and
 * statement node before its fields, and each string a field holds. */
export interface IrFieldWalker {
  node(node: IrExpr | IrStmt): void;
  string(value: string): void;
}

/** Walks every field of `node` but `loc` (and `type` with `skipType`), and
 * every field of each object under it: the strings and nodes a recursive
 * `for (const key in value)` walk with the same skips finds, read by name in
 * the order ir.ts declares the fields. */
export function walkExprFields(node: IrExpr, walker: IrFieldWalker, skipType: boolean): void {
  walker.node(node);
  switch (node.kind) {
    case "arrIntrinsic": {
      walker.string(node.kind);
      walker.string(node.method);
      walkExprFields(node.receiver, walker, skipType);
      for (const item0 of node.args) {
        walkExprFields(item0, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "arrayGet": {
      walker.string(node.kind);
      walkExprFields(node.arr, walker, skipType);
      walkExprFields(node.index, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "arrayHas": {
      walker.string(node.kind);
      walkExprFields(node.arr, walker, skipType);
      walkExprFields(node.index, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "arrayLit": {
      walker.string(node.kind);
      for (const item1 of node.elems) {
        walkExprFields(item1, walker, skipType);
      }
      if (node.spreads !== undefined && node.spreads !== null) {
        for (const item2 of node.spreads) {
        }
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "arrayNewLen": {
      walker.string(node.kind);
      walkExprFields(node.length, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "arrayRetype": {
      walker.string(node.kind);
      walker.string(node.unionId);
      walkExprFields(node.value, walker, skipType);
      walker.string(node.fallback);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "arrayState": {
      walker.string(node.kind);
      walkExprFields(node.arr, walker, skipType);
      walkExprFields(node.index, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "assignExpr": {
      walker.string(node.kind);
      walker.string(node.localId);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "awaitExpr": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "awaitUnionExpr": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "bin": {
      walker.string(node.kind);
      walker.string(node.op);
      walkExprFields(node.left, walker, skipType);
      walkExprFields(node.right, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "boolLit": {
      walker.string(node.kind);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "bytesIntrinsic": {
      walker.string(node.kind);
      walker.string(node.method);
      walkExprFields(node.receiver, walker, skipType);
      for (const item3 of node.args) {
        walkExprFields(item3, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "bytesNew": {
      walker.string(node.kind);
      if (node.source !== undefined && node.source !== null) {
        walkExprFields(node.source, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "call": {
      walker.string(node.kind);
      walker.string(node.callee);
      for (const item4 of node.args) {
        walkExprFields(item4, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "callValue": {
      walker.string(node.kind);
      walkExprFields(node.callee, walker, skipType);
      if (node.receiver !== undefined && node.receiver !== null) {
        walkExprFields(node.receiver, walker, skipType);
      }
      for (const item5 of node.args) {
        walkExprFields(item5, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "caughtCheck": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      walker.string(node.className);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "caughtNarrow": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "caughtTest": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      walker.string(node.test);
      if (node.className !== undefined && node.className !== null) {
        walker.string(node.className);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "caughtToDyn": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "chainRecv": {
      walker.string(node.kind);
      walker.string(node.id);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "classRef": {
      walker.string(node.kind);
      walker.string(node.className);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      if (node.captures !== undefined && node.captures !== null) {
        for (const item6 of node.captures) {
          walker.string(item6);
        }
      }
      return;
    }
    case "closure": {
      walker.string(node.kind);
      walker.string(node.fnName);
      for (const item7 of node.captures) {
        walker.string(item7);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "constCell": {
      walker.string(node.kind);
      if (node.numbers !== undefined && node.numbers !== null) {
        for (const item8 of node.numbers) {
        }
      }
      if (node.strings !== undefined && node.strings !== null) {
        for (const item9 of node.strings) {
          walker.string(item9);
        }
      }
      walkExprFields(node.index, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "downcast": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "dynApply": {
      walker.string(node.kind);
      walkExprFields(node.callee, walker, skipType);
      if (node.receiver !== undefined && node.receiver !== null) {
        walkExprFields(node.receiver, walker, skipType);
      }
      walker.string(node.calleeName);
      if (node.calleeNameValue !== undefined && node.calleeNameValue !== null) {
        walkExprFields(node.calleeNameValue, walker, skipType);
      }
      walkExprFields(node.args, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "dynArrLit": {
      walker.string(node.kind);
      for (const item10 of node.elems) {
        walkExprFields(item10, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "dynCall": {
      walker.string(node.kind);
      walkExprFields(node.callee, walker, skipType);
      if (node.receiver !== undefined && node.receiver !== null) {
        walkExprFields(node.receiver, walker, skipType);
      }
      walker.string(node.calleeName);
      if (node.calleeNameValue !== undefined && node.calleeNameValue !== null) {
        walkExprFields(node.calleeNameValue, walker, skipType);
      }
      for (const item11 of node.args) {
        walkExprFields(item11, walker, skipType);
      }
      if (node.spreads !== undefined && node.spreads !== null) {
        for (const item12 of node.spreads) {
          walker.string(item12.what);
        }
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "dynCheck": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      if (node.inferredSite !== undefined && node.inferredSite !== null) {
        walker.string(node.inferredSite);
      }
      if (node.pathKey !== undefined && node.pathKey !== null) {
        walker.string(node.pathKey);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "dynDestrCheck": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      walker.string(node.spelling);
      if (node.firstProp !== undefined && node.firstProp !== null) {
        walker.string(node.firstProp);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "dynFrom": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      if (node.fnName !== undefined && node.fnName !== null) {
        walker.string(node.fnName);
      }
      return;
    }
    case "dynHasKey": {
      walker.string(node.kind);
      walker.string(node.key);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "dynInvoke": {
      walker.string(node.kind);
      walkExprFields(node.recv, walker, skipType);
      walker.string(node.method);
      walker.string(node.calleeName);
      if (node.calleeNameValue !== undefined && node.calleeNameValue !== null) {
        walkExprFields(node.calleeNameValue, walker, skipType);
      }
      for (const item13 of node.args) {
        walkExprFields(item13, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "dynIterN": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      if (node.notIterableMessage !== undefined && node.notIterableMessage !== null) {
        walker.string(node.notIterableMessage);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "dynKeyGet": {
      walker.string(node.kind);
      walkExprFields(node.key, walker, skipType);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "dynObjLit": {
      walker.string(node.kind);
      if (node.fields !== undefined && node.fields !== null) {
        for (const item14 of node.fields) {
          walkExprFields(item14.key, walker, skipType);
          walkExprFields(item14.value, walker, skipType);
        }
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "dynScalarEq": {
      walker.string(node.kind);
      walkExprFields(node.left, walker, skipType);
      walkExprFields(node.right, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "dynTest": {
      walker.string(node.kind);
      walker.string(node.test);
      if (node.bytesElem !== undefined && node.bytesElem !== null) {
        walker.string(node.bytesElem);
      }
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "ffiCall": {
      walker.string(node.kind);
      walker.string(node.import);
      for (const item15 of node.args) {
        walkExprFields(item15, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "fieldAbsent": {
      walker.string(node.kind);
      if (node.unionId !== undefined && node.unionId !== null) {
        walker.string(node.unionId);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "fieldGet": {
      walker.string(node.kind);
      walkExprFields(node.obj, walker, skipType);
      walker.string(node.className);
      walker.string(node.field);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "fieldIncDec": {
      walker.string(node.kind);
      walker.string(node.op);
      walkExprFields(node.obj, walker, skipType);
      walker.string(node.className);
      walker.string(node.field);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "genResume": {
      walker.string(node.kind);
      walker.string(node.mode);
      walkExprFields(node.gen, walker, skipType);
      if (node.arg !== undefined && node.arg !== null) {
        walkExprFields(node.arg, walker, skipType);
      }
      if (node.rawResult !== undefined && node.rawResult !== null) {
        walkTypeFields(node.rawResult.record, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "incDec": {
      walker.string(node.kind);
      walker.string(node.op);
      walker.string(node.localId);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "instanceOf": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      walker.string(node.className);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "instanceOfValue": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      walkExprFields(node.classValue, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "intrinsic": {
      walker.string(node.kind);
      walker.string(node.name);
      for (const item16 of node.args) {
        walkExprFields(item16, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "jsonStringify": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      if (node.indent !== undefined && node.indent !== null) {
        walker.string(node.indent);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "libCall": {
      walker.string(node.kind);
      walker.string(node.fn);
      for (const item17 of node.args) {
        walkExprFields(item17, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      if (node.assertOptions !== undefined && node.assertOptions !== null) {
        if (node.assertOptions.diff !== undefined && node.assertOptions.diff !== null) {
          walker.string(node.assertOptions.diff);
        }
      }
      return;
    }
    case "logical": {
      walker.string(node.kind);
      walker.string(node.op);
      walkExprFields(node.left, walker, skipType);
      walkExprFields(node.right, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "mapIntrinsic": {
      walker.string(node.kind);
      walker.string(node.method);
      walkExprFields(node.receiver, walker, skipType);
      for (const item18 of node.args) {
        walkExprFields(item18, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "mapNew": {
      walker.string(node.kind);
      if (node.seed !== undefined && node.seed !== null) {
        for (const item19 of node.seed) {
          walkExprFields(item19.key, walker, skipType);
          walkExprFields(item19.value, walker, skipType);
        }
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "moduleNsRef": {
      walker.string(node.kind);
      walker.string(node.moduleId);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "new": {
      walker.string(node.kind);
      walker.string(node.className);
      for (const item20 of node.args) {
        walkExprFields(item20, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "newPromise": {
      walker.string(node.kind);
      walkExprFields(node.executor, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "newValue": {
      walker.string(node.kind);
      walkExprFields(node.callee, walker, skipType);
      for (const item21 of node.args) {
        walkExprFields(item21, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "nullish": {
      walker.string(node.kind);
      walkExprFields(node.left, walker, skipType);
      walkExprFields(node.right, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "numLit": {
      walker.string(node.kind);
      if (node.spelling !== undefined && node.spelling !== null) {
        walker.string(node.spelling);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "optChain": {
      walker.string(node.kind);
      walker.string(node.id);
      walkExprFields(node.receiver, walker, skipType);
      walkExprFields(node.body, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "orDefault": {
      walker.string(node.kind);
      walkExprFields(node.left, walker, skipType);
      walkExprFields(node.right, walker, skipType);
      if (node.retag !== undefined && node.retag !== null) {
        walker.string(node.retag);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "promiseVoidWiden": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "promiseWithResolvers": {
      walker.string(node.kind);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "recordClone": {
      walker.string(node.kind);
      walkExprFields(node.source, walker, skipType);
      for (const item22 of node.overrides) {
        walker.string(item22.name);
        walkExprFields(item22.value, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "recordGet": {
      walker.string(node.kind);
      walkExprFields(node.obj, walker, skipType);
      walker.string(node.shapeId);
      walker.string(node.field);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "recordHas": {
      walker.string(node.kind);
      walkExprFields(node.obj, walker, skipType);
      walker.string(node.shapeId);
      walker.string(node.field);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "recordKeyGet": {
      walker.string(node.kind);
      walkExprFields(node.obj, walker, skipType);
      walker.string(node.shapeId);
      walkExprFields(node.key, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "recordLit": {
      walker.string(node.kind);
      for (const item23 of node.fields) {
        walker.string(item23.name);
        walkExprFields(item23.value, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "recordNullProto": {
      walker.string(node.kind);
      walkExprFields(node.obj, walker, skipType);
      walker.string(node.shapeId);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "recordOvfHas": {
      walker.string(node.kind);
      walkExprFields(node.obj, walker, skipType);
      walker.string(node.shapeId);
      walkExprFields(node.key, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "recordOvfKeys": {
      walker.string(node.kind);
      walkExprFields(node.obj, walker, skipType);
      walker.string(node.shapeId);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "regexIntrinsic": {
      walker.string(node.kind);
      walker.string(node.method);
      walkExprFields(node.receiver, walker, skipType);
      for (const item24 of node.args) {
        walkExprFields(item24, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "regexLit": {
      walker.string(node.kind);
      walker.string(node.pattern);
      walker.string(node.flags);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "selfRef": {
      walker.string(node.kind);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "seqExpr": {
      walker.string(node.kind);
      for (const item25 of node.stmts) {
        walkStmtFields(item25, walker, skipType);
      }
      walkExprFields(node.result, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "setIntrinsic": {
      walker.string(node.kind);
      walker.string(node.method);
      walkExprFields(node.receiver, walker, skipType);
      for (const item26 of node.args) {
        walkExprFields(item26, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "setNew": {
      walker.string(node.kind);
      if (node.seed !== undefined && node.seed !== null) {
        walkExprFields(node.seed, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "strCmp": {
      walker.string(node.kind);
      walker.string(node.op);
      walkExprFields(node.left, walker, skipType);
      walkExprFields(node.right, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "strConcat": {
      walker.string(node.kind);
      walkExprFields(node.left, walker, skipType);
      walkExprFields(node.right, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "strEq": {
      walker.string(node.kind);
      walkExprFields(node.left, walker, skipType);
      walkExprFields(node.right, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "strIntrinsic": {
      walker.string(node.kind);
      walker.string(node.method);
      walkExprFields(node.receiver, walker, skipType);
      for (const item27 of node.args) {
        walkExprFields(item27, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "strLit": {
      walker.string(node.kind);
      walker.string(node.value);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "templateStrings": {
      walker.string(node.kind);
      walker.string(node.key);
      for (const item28 of node.cooked) {
        walker.string(item28);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "ternary": {
      walker.string(node.kind);
      walkExprFields(node.cond, walker, skipType);
      walkExprFields(node.then, walker, skipType);
      walkExprFields(node.else_, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "toBool": {
      walker.string(node.kind);
      walkExprFields(node.operand, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "toString": {
      walker.string(node.kind);
      walkExprFields(node.operand, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "unary": {
      walker.string(node.kind);
      walker.string(node.op);
      walkExprFields(node.operand, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "unionDisc": {
      walker.string(node.kind);
      walker.string(node.unionId);
      walker.string(node.field);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "unionEq": {
      walker.string(node.kind);
      walker.string(node.unionId);
      walkExprFields(node.left, walker, skipType);
      walkExprFields(node.right, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "unionFuncEq": {
      walker.string(node.kind);
      walker.string(node.unionId);
      walkExprFields(node.union, walker, skipType);
      walkExprFields(node.func, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "unionIsTag": {
      walker.string(node.kind);
      walker.string(node.unionId);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "unionKeyGet": {
      walker.string(node.kind);
      walker.string(node.unionId);
      walkExprFields(node.key, walker, skipType);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "unionNarrow": {
      walker.string(node.kind);
      walker.string(node.unionId);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "unionRetype": {
      walker.string(node.kind);
      walker.string(node.fromId);
      walker.string(node.unionId);
      for (const item29 of node.tags) {
      }
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "unionWrap": {
      walker.string(node.kind);
      walker.string(node.unionId);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "unitLit": {
      walker.string(node.kind);
      walker.string(node.unit);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "upcast": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "varRef": {
      walker.string(node.kind);
      walker.string(node.localId);
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "viewOf": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      if (node.adapter !== undefined && node.adapter !== null) {
        walker.string(node.adapter);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "viewSource": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      if (node.adapter !== undefined && node.adapter !== null) {
        walker.string(node.adapter);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
    case "virtualCall": {
      walker.string(node.kind);
      walker.string(node.className);
      walker.string(node.method);
      for (const item30 of node.args) {
        walkExprFields(item30, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      if (node.targets !== undefined && node.targets !== null) {
        for (const item31 of node.targets) {
          walker.string(item31);
        }
      }
      return;
    }
    case "yieldExpr": {
      walker.string(node.kind);
      if (node.value !== undefined && node.value !== null) {
        walkExprFields(node.value, walker, skipType);
      }
      if (node.captureCompletion !== undefined && node.captureCompletion !== null) {
        walkTypeFields(node.captureCompletion.returnType, walker, skipType);
      }
      if (!skipType) {
        walkTypeFields(node.type, walker, skipType);
      }
      return;
    }
  }
}

/** Walks every field of `node` but `loc` (and `type` with `skipType`), and
 * every field of each object under it: the strings and nodes a recursive
 * `for (const key in value)` walk with the same skips finds, read by name in
 * the order ir.ts declares the fields. */
export function walkStmtFields(node: IrStmt, walker: IrFieldWalker, skipType: boolean): void {
  walker.node(node);
  switch (node.kind) {
    case "arrayDelete": {
      walker.string(node.kind);
      walkExprFields(node.arr, walker, skipType);
      walkExprFields(node.index, walker, skipType);
      return;
    }
    case "arraySet": {
      walker.string(node.kind);
      walkExprFields(node.arr, walker, skipType);
      walkExprFields(node.index, walker, skipType);
      walkExprFields(node.value, walker, skipType);
      return;
    }
    case "arraySetLength": {
      walker.string(node.kind);
      walkExprFields(node.arr, walker, skipType);
      walkExprFields(node.length, walker, skipType);
      return;
    }
    case "arraySetUndefined": {
      walker.string(node.kind);
      walkExprFields(node.arr, walker, skipType);
      walkExprFields(node.index, walker, skipType);
      return;
    }
    case "assign": {
      walker.string(node.kind);
      walker.string(node.localId);
      walkExprFields(node.value, walker, skipType);
      return;
    }
    case "block": {
      walker.string(node.kind);
      if (node.labels !== undefined && node.labels !== null) {
        for (const item32 of node.labels) {
          walker.string(item32);
        }
      }
      for (const item33 of node.body) {
        walkStmtFields(item33, walker, skipType);
      }
      return;
    }
    case "break": {
      walker.string(node.kind);
      if (node.label !== undefined && node.label !== null) {
        walker.string(node.label);
      }
      return;
    }
    case "bytesSet": {
      walker.string(node.kind);
      walkExprFields(node.arr, walker, skipType);
      walkExprFields(node.index, walker, skipType);
      walkExprFields(node.value, walker, skipType);
      return;
    }
    case "continue": {
      walker.string(node.kind);
      if (node.label !== undefined && node.label !== null) {
        walker.string(node.label);
      }
      return;
    }
    case "doWhile": {
      walker.string(node.kind);
      for (const item34 of node.body) {
        walkStmtFields(item34, walker, skipType);
      }
      walkExprFields(node.cond, walker, skipType);
      if (node.labels !== undefined && node.labels !== null) {
        for (const item35 of node.labels) {
          walker.string(item35);
        }
      }
      return;
    }
    case "exprStmt": {
      walker.string(node.kind);
      walkExprFields(node.expr, walker, skipType);
      return;
    }
    case "fieldSet": {
      walker.string(node.kind);
      walkExprFields(node.obj, walker, skipType);
      walker.string(node.className);
      walker.string(node.field);
      walkExprFields(node.value, walker, skipType);
      return;
    }
    case "for": {
      walker.string(node.kind);
      if (node.init !== undefined && node.init !== null) {
        walkStmtFields(node.init, walker, skipType);
      }
      if (node.cond !== undefined && node.cond !== null) {
        walkExprFields(node.cond, walker, skipType);
      }
      if (node.update !== undefined && node.update !== null) {
        walkStmtFields(node.update, walker, skipType);
      }
      for (const item36 of node.body) {
        walkStmtFields(item36, walker, skipType);
      }
      if (node.labels !== undefined && node.labels !== null) {
        for (const item37 of node.labels) {
          walker.string(item37);
        }
      }
      return;
    }
    case "forOf": {
      walker.string(node.kind);
      walker.string(node.localId);
      walkExprFields(node.iterable, walker, skipType);
      for (const item38 of node.body) {
        walkStmtFields(item38, walker, skipType);
      }
      if (node.labels !== undefined && node.labels !== null) {
        for (const item39 of node.labels) {
          walker.string(item39);
        }
      }
      return;
    }
    case "genBindBarrier": {
      walker.string(node.kind);
      return;
    }
    case "if": {
      walker.string(node.kind);
      walkExprFields(node.cond, walker, skipType);
      for (const item40 of node.then) {
        walkStmtFields(item40, walker, skipType);
      }
      if (node.else_ !== undefined && node.else_ !== null) {
        for (const item41 of node.else_) {
          walkStmtFields(item41, walker, skipType);
        }
      }
      return;
    }
    case "recordKeyDelete": {
      walker.string(node.kind);
      walkExprFields(node.obj, walker, skipType);
      walker.string(node.shapeId);
      walkExprFields(node.key, walker, skipType);
      return;
    }
    case "recordKeySet": {
      walker.string(node.kind);
      walkExprFields(node.obj, walker, skipType);
      walker.string(node.shapeId);
      walkExprFields(node.key, walker, skipType);
      walkExprFields(node.value, walker, skipType);
      return;
    }
    case "recordSet": {
      walker.string(node.kind);
      walkExprFields(node.obj, walker, skipType);
      walker.string(node.shapeId);
      walker.string(node.field);
      walkExprFields(node.value, walker, skipType);
      return;
    }
    case "rethrow": {
      walker.string(node.kind);
      walker.string(node.localId);
      return;
    }
    case "return": {
      walker.string(node.kind);
      if (node.value !== undefined && node.value !== null) {
        walkExprFields(node.value, walker, skipType);
      }
      return;
    }
    case "runtimeFence": {
      walker.string(node.kind);
      walker.string(node.code);
      walker.string(node.message);
      if (node.errorClass !== undefined && node.errorClass !== null) {
        walker.string(node.errorClass);
      }
      return;
    }
    case "switch": {
      walker.string(node.kind);
      walkExprFields(node.disc, walker, skipType);
      for (const item42 of node.cases) {
        if (item42.test !== undefined && item42.test !== null) {
          walkExprFields(item42.test, walker, skipType);
        }
        for (const item43 of item42.body) {
          walkStmtFields(item43, walker, skipType);
        }
      }
      if (node.labels !== undefined && node.labels !== null) {
        for (const item44 of node.labels) {
          walker.string(item44);
        }
      }
      return;
    }
    case "throw": {
      walker.string(node.kind);
      walkExprFields(node.value, walker, skipType);
      return;
    }
    case "tryCatch": {
      walker.string(node.kind);
      for (const item45 of node.tryBody) {
        walkStmtFields(item45, walker, skipType);
      }
      if (node.catchBody !== undefined && node.catchBody !== null) {
        for (const item46 of node.catchBody) {
          walkStmtFields(item46, walker, skipType);
        }
      }
      if (node.catchLocalId !== undefined && node.catchLocalId !== null) {
        walker.string(node.catchLocalId);
      }
      if (node.finallyBody !== undefined && node.finallyBody !== null) {
        for (const item47 of node.finallyBody) {
          walkStmtFields(item47, walker, skipType);
        }
      }
      return;
    }
    case "varDecl": {
      walker.string(node.kind);
      walker.string(node.localId);
      if (node.init !== undefined && node.init !== null) {
        walkExprFields(node.init, walker, skipType);
      }
      return;
    }
    case "while": {
      walker.string(node.kind);
      walkExprFields(node.cond, walker, skipType);
      for (const item48 of node.body) {
        walkStmtFields(item48, walker, skipType);
      }
      if (node.labels !== undefined && node.labels !== null) {
        for (const item49 of node.labels) {
          walker.string(item49);
        }
      }
      return;
    }
  }
}

/** Walks every field of `node` but `loc` (and `type` with `skipType`), and
 * every field of each object under it: the strings and nodes a recursive
 * `for (const key in value)` walk with the same skips finds, read by name in
 * the order ir.ts declares the fields. */
export function walkTypeFields(node: IrType, walker: IrFieldWalker, skipType: boolean): void {
  switch (node.kind) {
    case "array": {
      walker.string(node.kind);
      walkTypeFields(node.elem, walker, skipType);
      return;
    }
    case "bigint": {
      walker.string(node.kind);
      return;
    }
    case "bigintStats": {
      walker.string(node.kind);
      return;
    }
    case "bool": {
      walker.string(node.kind);
      return;
    }
    case "bytes": {
      walker.string(node.kind);
      walker.string(node.elem);
      return;
    }
    case "caught": {
      walker.string(node.kind);
      return;
    }
    case "child": {
      walker.string(node.kind);
      return;
    }
    case "childStream": {
      walker.string(node.kind);
      return;
    }
    case "childWriter": {
      walker.string(node.kind);
      return;
    }
    case "classval": {
      walker.string(node.kind);
      walker.string(node.className);
      return;
    }
    case "cryptoHash": {
      walker.string(node.kind);
      return;
    }
    case "cryptoHmac": {
      walker.string(node.kind);
      return;
    }
    case "date": {
      walker.string(node.kind);
      return;
    }
    case "dgramSocket": {
      walker.string(node.kind);
      return;
    }
    case "dir": {
      walker.string(node.kind);
      return;
    }
    case "dyn": {
      walker.string(node.kind);
      return;
    }
    case "f64": {
      walker.string(node.kind);
      return;
    }
    case "fileHandle": {
      walker.string(node.kind);
      return;
    }
    case "fsWatcher": {
      walker.string(node.kind);
      return;
    }
    case "func": {
      walker.string(node.kind);
      for (const item50 of node.params) {
        walkTypeFields(item50, walker, skipType);
      }
      walkTypeFields(node.ret, walker, skipType);
      if (node.restAbi !== undefined && node.restAbi !== null) {
        walker.string(node.restAbi);
      }
      return;
    }
    case "generator": {
      walker.string(node.kind);
      walkTypeFields(node.yieldT, walker, skipType);
      walkTypeFields(node.retT, walker, skipType);
      walkTypeFields(node.nextT, walker, skipType);
      return;
    }
    case "http2Session": {
      walker.string(node.kind);
      return;
    }
    case "http2Stream": {
      walker.string(node.kind);
      return;
    }
    case "httpClientReq": {
      walker.string(node.kind);
      return;
    }
    case "httpReq": {
      walker.string(node.kind);
      return;
    }
    case "httpRes": {
      walker.string(node.kind);
      return;
    }
    case "i64": {
      walker.string(node.kind);
      return;
    }
    case "jsval": {
      walker.string(node.kind);
      return;
    }
    case "map": {
      walker.string(node.kind);
      walkTypeFields(node.key, walker, skipType);
      walkTypeFields(node.value, walker, skipType);
      return;
    }
    case "mkdtempResult": {
      walker.string(node.kind);
      return;
    }
    case "moduleNs": {
      walker.string(node.kind);
      walker.string(node.moduleId);
      return;
    }
    case "netServer": {
      walker.string(node.kind);
      return;
    }
    case "netSocket": {
      walker.string(node.kind);
      return;
    }
    case "nullT": {
      walker.string(node.kind);
      return;
    }
    case "object": {
      walker.string(node.kind);
      walker.string(node.className);
      return;
    }
    case "procStream": {
      walker.string(node.kind);
      return;
    }
    case "promise": {
      walker.string(node.kind);
      walkTypeFields(node.inner, walker, skipType);
      return;
    }
    case "record": {
      walker.string(node.kind);
      walker.string(node.shapeId);
      return;
    }
    case "regex": {
      walker.string(node.kind);
      return;
    }
    case "searchParams": {
      walker.string(node.kind);
      return;
    }
    case "secureCtx": {
      walker.string(node.kind);
      return;
    }
    case "set": {
      walker.string(node.kind);
      walkTypeFields(node.elem, walker, skipType);
      return;
    }
    case "spawnRes": {
      walker.string(node.kind);
      return;
    }
    case "statWatcher": {
      walker.string(node.kind);
      return;
    }
    case "stats": {
      walker.string(node.kind);
      return;
    }
    case "string": {
      walker.string(node.kind);
      return;
    }
    case "symbol": {
      walker.string(node.kind);
      return;
    }
    case "testCtx": {
      walker.string(node.kind);
      return;
    }
    case "u64": {
      walker.string(node.kind);
      return;
    }
    case "undefinedT": {
      walker.string(node.kind);
      return;
    }
    case "union": {
      walker.string(node.kind);
      walker.string(node.unionId);
      return;
    }
    case "url": {
      walker.string(node.kind);
      return;
    }
    case "void": {
      walker.string(node.kind);
      return;
    }
    case "watchEvents": {
      walker.string(node.kind);
      return;
    }
  }
}

/** Replaces the child expression `from` of `node` with `to`: the field,
 * array element or field of a plain object under it that holds `from`
 * (child IR nodes are not entered). Returns false when no slot holds it. */
export function replaceChildExpr(node: IrExpr | IrStmt, from: IrExpr, to: IrExpr): boolean {
  switch (node.kind) {
    case "arrIntrinsic": {
      if (node.receiver === from) {
        node.receiver = to;
        return true;
      }
      for (let index54 = 0; index54 < node.args.length; index54++) {
        const item53 = node.args[index54]!;
        if (item53 === from) {
          node.args[index54] = to;
          return true;
        }
      }
      return false;
    }
    case "arrayDelete": {
      if (node.arr === from) {
        node.arr = to;
        return true;
      }
      if (node.index === from) {
        node.index = to;
        return true;
      }
      return false;
    }
    case "arrayGet": {
      if (node.arr === from) {
        node.arr = to;
        return true;
      }
      if (node.index === from) {
        node.index = to;
        return true;
      }
      return false;
    }
    case "arrayHas": {
      if (node.arr === from) {
        node.arr = to;
        return true;
      }
      if (node.index === from) {
        node.index = to;
        return true;
      }
      return false;
    }
    case "arrayLit": {
      for (let index58 = 0; index58 < node.elems.length; index58++) {
        const item57 = node.elems[index58]!;
        if (item57 === from) {
          node.elems[index58] = to;
          return true;
        }
      }
      return false;
    }
    case "arrayNewLen": {
      if (node.length === from) {
        node.length = to;
        return true;
      }
      return false;
    }
    case "arrayRetype": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "arraySet": {
      if (node.arr === from) {
        node.arr = to;
        return true;
      }
      if (node.index === from) {
        node.index = to;
        return true;
      }
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "arraySetLength": {
      if (node.arr === from) {
        node.arr = to;
        return true;
      }
      if (node.length === from) {
        node.length = to;
        return true;
      }
      return false;
    }
    case "arraySetUndefined": {
      if (node.arr === from) {
        node.arr = to;
        return true;
      }
      if (node.index === from) {
        node.index = to;
        return true;
      }
      return false;
    }
    case "arrayState": {
      if (node.arr === from) {
        node.arr = to;
        return true;
      }
      if (node.index === from) {
        node.index = to;
        return true;
      }
      return false;
    }
    case "assign": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "assignExpr": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "awaitExpr": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "awaitUnionExpr": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "bin": {
      if (node.left === from) {
        node.left = to;
        return true;
      }
      if (node.right === from) {
        node.right = to;
        return true;
      }
      return false;
    }
    case "bytesIntrinsic": {
      if (node.receiver === from) {
        node.receiver = to;
        return true;
      }
      for (let index68 = 0; index68 < node.args.length; index68++) {
        const item67 = node.args[index68]!;
        if (item67 === from) {
          node.args[index68] = to;
          return true;
        }
      }
      return false;
    }
    case "bytesNew": {
      if (node.source !== undefined && node.source !== null) {
        if (node.source === from) {
          node.source = to;
          return true;
        }
      }
      return false;
    }
    case "bytesSet": {
      if (node.arr === from) {
        node.arr = to;
        return true;
      }
      if (node.index === from) {
        node.index = to;
        return true;
      }
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "call": {
      for (let index72 = 0; index72 < node.args.length; index72++) {
        const item71 = node.args[index72]!;
        if (item71 === from) {
          node.args[index72] = to;
          return true;
        }
      }
      return false;
    }
    case "callValue": {
      if (node.callee === from) {
        node.callee = to;
        return true;
      }
      if (node.receiver !== undefined && node.receiver !== null) {
        if (node.receiver === from) {
          node.receiver = to;
          return true;
        }
      }
      for (let index76 = 0; index76 < node.args.length; index76++) {
        const item75 = node.args[index76]!;
        if (item75 === from) {
          node.args[index76] = to;
          return true;
        }
      }
      return false;
    }
    case "caughtCheck": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "caughtNarrow": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "caughtTest": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "caughtToDyn": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "constCell": {
      if (node.index === from) {
        node.index = to;
        return true;
      }
      return false;
    }
    case "doWhile": {
      if (node.cond === from) {
        node.cond = to;
        return true;
      }
      return false;
    }
    case "downcast": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "dynApply": {
      if (node.callee === from) {
        node.callee = to;
        return true;
      }
      if (node.receiver !== undefined && node.receiver !== null) {
        if (node.receiver === from) {
          node.receiver = to;
          return true;
        }
      }
      if (node.calleeNameValue !== undefined && node.calleeNameValue !== null) {
        if (node.calleeNameValue === from) {
          node.calleeNameValue = to;
          return true;
        }
      }
      if (node.args === from) {
        node.args = to;
        return true;
      }
      return false;
    }
    case "dynArrLit": {
      for (let index92 = 0; index92 < node.elems.length; index92++) {
        const item91 = node.elems[index92]!;
        if (item91 === from) {
          node.elems[index92] = to;
          return true;
        }
      }
      return false;
    }
    case "dynCall": {
      if (node.callee === from) {
        node.callee = to;
        return true;
      }
      if (node.receiver !== undefined && node.receiver !== null) {
        if (node.receiver === from) {
          node.receiver = to;
          return true;
        }
      }
      if (node.calleeNameValue !== undefined && node.calleeNameValue !== null) {
        if (node.calleeNameValue === from) {
          node.calleeNameValue = to;
          return true;
        }
      }
      for (let index96 = 0; index96 < node.args.length; index96++) {
        const item95 = node.args[index96]!;
        if (item95 === from) {
          node.args[index96] = to;
          return true;
        }
      }
      return false;
    }
    case "dynCheck": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "dynDestrCheck": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "dynFrom": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "dynHasKey": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "dynInvoke": {
      if (node.recv === from) {
        node.recv = to;
        return true;
      }
      if (node.calleeNameValue !== undefined && node.calleeNameValue !== null) {
        if (node.calleeNameValue === from) {
          node.calleeNameValue = to;
          return true;
        }
      }
      for (let index102 = 0; index102 < node.args.length; index102++) {
        const item101 = node.args[index102]!;
        if (item101 === from) {
          node.args[index102] = to;
          return true;
        }
      }
      return false;
    }
    case "dynIterN": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "dynKeyGet": {
      if (node.key === from) {
        node.key = to;
        return true;
      }
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "dynObjLit": {
      if (node.fields !== undefined && node.fields !== null) {
        for (let index106 = 0; index106 < node.fields.length; index106++) {
          const item105 = node.fields[index106]!;
          if (item105.key === from) {
            item105.key = to;
            return true;
          }
          if (item105.value === from) {
            item105.value = to;
            return true;
          }
        }
      }
      return false;
    }
    case "dynScalarEq": {
      if (node.left === from) {
        node.left = to;
        return true;
      }
      if (node.right === from) {
        node.right = to;
        return true;
      }
      return false;
    }
    case "dynTest": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "exprStmt": {
      if (node.expr === from) {
        node.expr = to;
        return true;
      }
      return false;
    }
    case "ffiCall": {
      for (let index110 = 0; index110 < node.args.length; index110++) {
        const item109 = node.args[index110]!;
        if (item109 === from) {
          node.args[index110] = to;
          return true;
        }
      }
      return false;
    }
    case "fieldGet": {
      if (node.obj === from) {
        node.obj = to;
        return true;
      }
      return false;
    }
    case "fieldIncDec": {
      if (node.obj === from) {
        node.obj = to;
        return true;
      }
      return false;
    }
    case "fieldSet": {
      if (node.obj === from) {
        node.obj = to;
        return true;
      }
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "for": {
      if (node.cond !== undefined && node.cond !== null) {
        if (node.cond === from) {
          node.cond = to;
          return true;
        }
      }
      return false;
    }
    case "forOf": {
      if (node.iterable === from) {
        node.iterable = to;
        return true;
      }
      return false;
    }
    case "genResume": {
      if (node.gen === from) {
        node.gen = to;
        return true;
      }
      if (node.arg !== undefined && node.arg !== null) {
        if (node.arg === from) {
          node.arg = to;
          return true;
        }
      }
      return false;
    }
    case "if": {
      if (node.cond === from) {
        node.cond = to;
        return true;
      }
      return false;
    }
    case "instanceOf": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "instanceOfValue": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      if (node.classValue === from) {
        node.classValue = to;
        return true;
      }
      return false;
    }
    case "intrinsic": {
      for (let index126 = 0; index126 < node.args.length; index126++) {
        const item125 = node.args[index126]!;
        if (item125 === from) {
          node.args[index126] = to;
          return true;
        }
      }
      return false;
    }
    case "jsonStringify": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "libCall": {
      for (let index130 = 0; index130 < node.args.length; index130++) {
        const item129 = node.args[index130]!;
        if (item129 === from) {
          node.args[index130] = to;
          return true;
        }
      }
      return false;
    }
    case "logical": {
      if (node.left === from) {
        node.left = to;
        return true;
      }
      if (node.right === from) {
        node.right = to;
        return true;
      }
      return false;
    }
    case "mapIntrinsic": {
      if (node.receiver === from) {
        node.receiver = to;
        return true;
      }
      for (let index134 = 0; index134 < node.args.length; index134++) {
        const item133 = node.args[index134]!;
        if (item133 === from) {
          node.args[index134] = to;
          return true;
        }
      }
      return false;
    }
    case "mapNew": {
      if (node.seed !== undefined && node.seed !== null) {
        for (let index138 = 0; index138 < node.seed.length; index138++) {
          const item137 = node.seed[index138]!;
          if (item137.key === from) {
            item137.key = to;
            return true;
          }
          if (item137.value === from) {
            item137.value = to;
            return true;
          }
        }
      }
      return false;
    }
    case "new": {
      for (let index142 = 0; index142 < node.args.length; index142++) {
        const item141 = node.args[index142]!;
        if (item141 === from) {
          node.args[index142] = to;
          return true;
        }
      }
      return false;
    }
    case "newPromise": {
      if (node.executor === from) {
        node.executor = to;
        return true;
      }
      return false;
    }
    case "newValue": {
      if (node.callee === from) {
        node.callee = to;
        return true;
      }
      for (let index146 = 0; index146 < node.args.length; index146++) {
        const item145 = node.args[index146]!;
        if (item145 === from) {
          node.args[index146] = to;
          return true;
        }
      }
      return false;
    }
    case "nullish": {
      if (node.left === from) {
        node.left = to;
        return true;
      }
      if (node.right === from) {
        node.right = to;
        return true;
      }
      return false;
    }
    case "optChain": {
      if (node.receiver === from) {
        node.receiver = to;
        return true;
      }
      if (node.body === from) {
        node.body = to;
        return true;
      }
      return false;
    }
    case "orDefault": {
      if (node.left === from) {
        node.left = to;
        return true;
      }
      if (node.right === from) {
        node.right = to;
        return true;
      }
      return false;
    }
    case "promiseVoidWiden": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "recordClone": {
      if (node.source === from) {
        node.source = to;
        return true;
      }
      for (let index150 = 0; index150 < node.overrides.length; index150++) {
        const item149 = node.overrides[index150]!;
        if (item149.value === from) {
          item149.value = to;
          return true;
        }
      }
      return false;
    }
    case "recordGet": {
      if (node.obj === from) {
        node.obj = to;
        return true;
      }
      return false;
    }
    case "recordHas": {
      if (node.obj === from) {
        node.obj = to;
        return true;
      }
      return false;
    }
    case "recordKeyDelete": {
      if (node.obj === from) {
        node.obj = to;
        return true;
      }
      if (node.key === from) {
        node.key = to;
        return true;
      }
      return false;
    }
    case "recordKeyGet": {
      if (node.obj === from) {
        node.obj = to;
        return true;
      }
      if (node.key === from) {
        node.key = to;
        return true;
      }
      return false;
    }
    case "recordKeySet": {
      if (node.obj === from) {
        node.obj = to;
        return true;
      }
      if (node.key === from) {
        node.key = to;
        return true;
      }
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "recordLit": {
      for (let index154 = 0; index154 < node.fields.length; index154++) {
        const item153 = node.fields[index154]!;
        if (item153.value === from) {
          item153.value = to;
          return true;
        }
      }
      return false;
    }
    case "recordNullProto": {
      if (node.obj === from) {
        node.obj = to;
        return true;
      }
      return false;
    }
    case "recordOvfHas": {
      if (node.obj === from) {
        node.obj = to;
        return true;
      }
      if (node.key === from) {
        node.key = to;
        return true;
      }
      return false;
    }
    case "recordOvfKeys": {
      if (node.obj === from) {
        node.obj = to;
        return true;
      }
      return false;
    }
    case "recordSet": {
      if (node.obj === from) {
        node.obj = to;
        return true;
      }
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "regexIntrinsic": {
      if (node.receiver === from) {
        node.receiver = to;
        return true;
      }
      for (let index158 = 0; index158 < node.args.length; index158++) {
        const item157 = node.args[index158]!;
        if (item157 === from) {
          node.args[index158] = to;
          return true;
        }
      }
      return false;
    }
    case "return": {
      if (node.value !== undefined && node.value !== null) {
        if (node.value === from) {
          node.value = to;
          return true;
        }
      }
      return false;
    }
    case "seqExpr": {
      if (node.result === from) {
        node.result = to;
        return true;
      }
      return false;
    }
    case "setIntrinsic": {
      if (node.receiver === from) {
        node.receiver = to;
        return true;
      }
      for (let index164 = 0; index164 < node.args.length; index164++) {
        const item163 = node.args[index164]!;
        if (item163 === from) {
          node.args[index164] = to;
          return true;
        }
      }
      return false;
    }
    case "setNew": {
      if (node.seed !== undefined && node.seed !== null) {
        if (node.seed === from) {
          node.seed = to;
          return true;
        }
      }
      return false;
    }
    case "strCmp": {
      if (node.left === from) {
        node.left = to;
        return true;
      }
      if (node.right === from) {
        node.right = to;
        return true;
      }
      return false;
    }
    case "strConcat": {
      if (node.left === from) {
        node.left = to;
        return true;
      }
      if (node.right === from) {
        node.right = to;
        return true;
      }
      return false;
    }
    case "strEq": {
      if (node.left === from) {
        node.left = to;
        return true;
      }
      if (node.right === from) {
        node.right = to;
        return true;
      }
      return false;
    }
    case "strIntrinsic": {
      if (node.receiver === from) {
        node.receiver = to;
        return true;
      }
      for (let index168 = 0; index168 < node.args.length; index168++) {
        const item167 = node.args[index168]!;
        if (item167 === from) {
          node.args[index168] = to;
          return true;
        }
      }
      return false;
    }
    case "switch": {
      if (node.disc === from) {
        node.disc = to;
        return true;
      }
      for (let index174 = 0; index174 < node.cases.length; index174++) {
        const item173 = node.cases[index174]!;
        if (item173.test !== undefined && item173.test !== null) {
          if (item173.test === from) {
            item173.test = to;
            return true;
          }
        }
      }
      return false;
    }
    case "ternary": {
      if (node.cond === from) {
        node.cond = to;
        return true;
      }
      if (node.then === from) {
        node.then = to;
        return true;
      }
      if (node.else_ === from) {
        node.else_ = to;
        return true;
      }
      return false;
    }
    case "throw": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "toBool": {
      if (node.operand === from) {
        node.operand = to;
        return true;
      }
      return false;
    }
    case "toString": {
      if (node.operand === from) {
        node.operand = to;
        return true;
      }
      return false;
    }
    case "unary": {
      if (node.operand === from) {
        node.operand = to;
        return true;
      }
      return false;
    }
    case "unionDisc": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "unionEq": {
      if (node.left === from) {
        node.left = to;
        return true;
      }
      if (node.right === from) {
        node.right = to;
        return true;
      }
      return false;
    }
    case "unionFuncEq": {
      if (node.union === from) {
        node.union = to;
        return true;
      }
      if (node.func === from) {
        node.func = to;
        return true;
      }
      return false;
    }
    case "unionIsTag": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "unionKeyGet": {
      if (node.key === from) {
        node.key = to;
        return true;
      }
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "unionNarrow": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "unionRetype": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "unionWrap": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "upcast": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "varDecl": {
      if (node.init !== undefined && node.init !== null) {
        if (node.init === from) {
          node.init = to;
          return true;
        }
      }
      return false;
    }
    case "viewOf": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "viewSource": {
      if (node.value === from) {
        node.value = to;
        return true;
      }
      return false;
    }
    case "virtualCall": {
      for (let index192 = 0; index192 < node.args.length; index192++) {
        const item191 = node.args[index192]!;
        if (item191 === from) {
          node.args[index192] = to;
          return true;
        }
      }
      return false;
    }
    case "while": {
      if (node.cond === from) {
        node.cond = to;
        return true;
      }
      return false;
    }
    case "yieldExpr": {
      if (node.value !== undefined && node.value !== null) {
        if (node.value === from) {
          node.value = to;
          return true;
        }
      }
      return false;
    }
  }
  return false;
}

/** A field ir.ts declares that this file does not read. */
type FieldsNotRead<T, Read extends PropertyKey> = Exclude<keyof T, Read>;
/** The string or object values a field read as a scalar can hold. */
type ValuesNotRead<T> = Extract<NonNullable<T>, string | object>;
/** Fails type checking unless `T` is never: run `pnpm generate:ir-fields`. */
type Unread<T extends never> = T;

/** Every walked object type's fields as ir.ts declared them when this file
 * was generated. */
export type IrFieldsCurrent = [
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "arrIntrinsic" }>, "kind" | "method" | "receiver" | "args" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "arrayGet" }>, "kind" | "arr" | "index" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "arrayHas" }>, "kind" | "arr" | "index" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "arrayLit" }>, "kind" | "elems" | "spreads" | "capacity" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "arrayLit" }>["capacity"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "arrayNewLen" }>, "kind" | "length" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "arrayRetype" }>, "kind" | "unionId" | "tag" | "value" | "fallback" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "arrayRetype" }>["tag"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "arrayState" }>, "kind" | "arr" | "index" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "assignExpr" }>, "kind" | "localId" | "value" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "awaitExpr" }>, "kind" | "value" | "type" | "adopt" | "unobserved" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "awaitExpr" }>["adopt"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "awaitExpr" }>["unobserved"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "awaitUnionExpr" }>, "kind" | "value" | "promiseTag" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "awaitUnionExpr" }>["promiseTag"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "bin" }>, "kind" | "op" | "left" | "right" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "boolLit" }>, "kind" | "value" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "boolLit" }>["value"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "bytesIntrinsic" }>, "kind" | "method" | "receiver" | "args" | "type" | "loc" | "invalidNaN">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "bytesIntrinsic" }>["invalidNaN"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "bytesNew" }>, "kind" | "source" | "from" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "bytesNew" }>["from"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "call" }>, "kind" | "callee" | "args" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "callValue" }>, "kind" | "callee" | "receiver" | "args" | "untyped" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "callValue" }>["untyped"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "caughtCheck" }>, "kind" | "value" | "className" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "caughtNarrow" }>, "kind" | "value" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "caughtTest" }>, "kind" | "value" | "test" | "className" | "negated" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "caughtTest" }>["negated"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "caughtToDyn" }>, "kind" | "value" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "chainRecv" }>, "kind" | "id" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "classRef" }>, "kind" | "className" | "type" | "loc" | "captures">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "closure" }>, "kind" | "fnName" | "captures" | "adapts" | "length" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "closure" }>["adapts"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "closure" }>["length"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "constCell" }>, "kind" | "numbers" | "strings" | "index" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "downcast" }>, "kind" | "value" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "dynApply" }>, "kind" | "callee" | "receiver" | "calleeName" | "calleeNameValue" | "args" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "dynArrLit" }>, "kind" | "elems" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<NonNullable<Extract<NonNullable<Extract<IrExpr, { kind: "dynCall" }>["spreads"]>, readonly unknown[]>[number]>, object>, "arg" | "what">>,
  Unread<ValuesNotRead<Extract<NonNullable<Extract<NonNullable<Extract<IrExpr, { kind: "dynCall" }>["spreads"]>, readonly unknown[]>[number]>, object>["arg"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "dynCall" }>, "kind" | "callee" | "receiver" | "calleeName" | "calleeNameValue" | "args" | "spreads" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "dynCheck" }>, "kind" | "value" | "preserveRefs" | "adopt" | "shared" | "keyIdentity" | "exact" | "partialView" | "inferredSite" | "origin" | "pathIndex" | "pathKey" | "kindProven" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynCheck" }>["preserveRefs"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynCheck" }>["adopt"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynCheck" }>["shared"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynCheck" }>["keyIdentity"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynCheck" }>["exact"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynCheck" }>["partialView"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynCheck" }>["origin"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynCheck" }>["pathIndex"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynCheck" }>["kindProven"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "dynDestrCheck" }>, "kind" | "value" | "spelling" | "firstProp" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "dynFrom" }>, "kind" | "value" | "type" | "loc" | "liveRef" | "fnName" | "fnNameMainThreadOnly" | "fnLength">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynFrom" }>["liveRef"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynFrom" }>["fnNameMainThreadOnly"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynFrom" }>["fnLength"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "dynHasKey" }>, "kind" | "key" | "negated" | "value" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynHasKey" }>["negated"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "dynInvoke" }>, "kind" | "recv" | "method" | "calleeName" | "calleeNameValue" | "args" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "dynIterN" }>, "kind" | "value" | "count" | "notIterableMessage" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynIterN" }>["count"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "dynKeyGet" }>, "kind" | "key" | "optional" | "value" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynKeyGet" }>["optional"]>>,
  Unread<FieldsNotRead<Extract<NonNullable<Extract<NonNullable<Extract<IrExpr, { kind: "dynObjLit" }>["fields"]>, readonly unknown[]>[number]>, object>, "key" | "value">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "dynObjLit" }>, "kind" | "fields" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "dynScalarEq" }>, "kind" | "left" | "right" | "negated" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynScalarEq" }>["negated"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "dynTest" }>, "kind" | "test" | "bytesElem" | "negated" | "value" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "dynTest" }>["negated"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "ffiCall" }>, "kind" | "import" | "args" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "fieldAbsent" }>, "kind" | "unionId" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "fieldGet" }>, "kind" | "obj" | "className" | "field" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "fieldIncDec" }>, "kind" | "op" | "prefix" | "obj" | "className" | "field" | "fieldDyn" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "fieldIncDec" }>["prefix"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "fieldIncDec" }>["fieldDyn"]>>,
  Unread<FieldsNotRead<Extract<NonNullable<Extract<IrExpr, { kind: "genResume" }>["rawResult"]>, object>, "record">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "genResume" }>, "kind" | "mode" | "gen" | "arg" | "rawResult" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "incDec" }>, "kind" | "op" | "prefix" | "localId" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "incDec" }>["prefix"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "instanceOf" }>, "kind" | "value" | "className" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "instanceOfValue" }>, "kind" | "value" | "classValue" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "intrinsic" }>, "kind" | "name" | "args" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "jsonStringify" }>, "kind" | "value" | "indent" | "circular" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "jsonStringify" }>["circular"]>>,
  Unread<FieldsNotRead<Extract<NonNullable<Extract<IrExpr, { kind: "libCall" }>["assertOptions"]>, object>, "diff" | "skipPrototype">>,
  Unread<ValuesNotRead<Extract<NonNullable<Extract<IrExpr, { kind: "libCall" }>["assertOptions"]>, object>["skipPrototype"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "libCall" }>, "kind" | "fn" | "args" | "type" | "loc" | "prototypeIdentityOnly" | "realTimer" | "assertOptions" | "bindsThis" | "namedKey">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "libCall" }>["prototypeIdentityOnly"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "libCall" }>["realTimer"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "libCall" }>["bindsThis"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "libCall" }>["namedKey"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "logical" }>, "kind" | "op" | "left" | "right" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "mapIntrinsic" }>, "kind" | "method" | "receiver" | "args" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<NonNullable<Extract<NonNullable<Extract<IrExpr, { kind: "mapNew" }>["seed"]>, readonly unknown[]>[number]>, object>, "key" | "value">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "mapNew" }>, "kind" | "seed" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "moduleNsRef" }>, "kind" | "moduleId" | "type" | "loc" | "esmNamespace">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "moduleNsRef" }>["esmNamespace"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "new" }>, "kind" | "className" | "args" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "newPromise" }>, "kind" | "executor" | "resolves" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "newPromise" }>["resolves"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "newValue" }>, "kind" | "callee" | "args" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "nullish" }>, "kind" | "left" | "right" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "numLit" }>, "kind" | "value" | "spelling" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "numLit" }>["value"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "optChain" }>, "kind" | "id" | "receiver" | "body" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "orDefault" }>, "kind" | "left" | "right" | "retag" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "promiseVoidWiden" }>, "kind" | "value" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "promiseWithResolvers" }>, "kind" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<NonNullable<Extract<NonNullable<Extract<IrExpr, { kind: "recordClone" }>["overrides"]>, readonly unknown[]>[number]>, object>, "name" | "value">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "recordClone" }>, "kind" | "source" | "overrides" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "recordGet" }>, "kind" | "obj" | "shapeId" | "field" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "recordHas" }>, "kind" | "obj" | "shapeId" | "field" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "recordKeyGet" }>, "kind" | "obj" | "shapeId" | "key" | "overflowOnly" | "missNaN" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "recordKeyGet" }>["overflowOnly"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "recordKeyGet" }>["missNaN"]>>,
  Unread<FieldsNotRead<Extract<NonNullable<Extract<NonNullable<Extract<IrExpr, { kind: "recordLit" }>["fields"]>, readonly unknown[]>[number]>, object>, "name" | "value" | "overflow">>,
  Unread<ValuesNotRead<Extract<NonNullable<Extract<NonNullable<Extract<IrExpr, { kind: "recordLit" }>["fields"]>, readonly unknown[]>[number]>, object>["overflow"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "recordLit" }>, "kind" | "fields" | "nullProto" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "recordLit" }>["nullProto"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "recordNullProto" }>, "kind" | "obj" | "shapeId" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "recordOvfHas" }>, "kind" | "obj" | "shapeId" | "key" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "recordOvfKeys" }>, "kind" | "obj" | "shapeId" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "regexIntrinsic" }>, "kind" | "method" | "receiver" | "args" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "regexLit" }>, "kind" | "pattern" | "flags" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "selfRef" }>, "kind" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "seqExpr" }>, "kind" | "stmts" | "result" | "generatorDelegate" | "diverges" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "seqExpr" }>["generatorDelegate"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "seqExpr" }>["diverges"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "setIntrinsic" }>, "kind" | "method" | "receiver" | "args" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "setNew" }>, "kind" | "seed" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "strCmp" }>, "kind" | "op" | "left" | "right" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "strConcat" }>, "kind" | "left" | "right" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "strEq" }>, "kind" | "negated" | "left" | "right" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "strEq" }>["negated"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "strIntrinsic" }>, "kind" | "method" | "receiver" | "args" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "strLit" }>, "kind" | "value" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "templateStrings" }>, "kind" | "key" | "cooked" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "ternary" }>, "kind" | "cond" | "then" | "else_" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "toBool" }>, "kind" | "operand" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "toString" }>, "kind" | "operand" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "unary" }>, "kind" | "op" | "operand" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "unionDisc" }>, "kind" | "unionId" | "field" | "value" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "unionEq" }>, "kind" | "unionId" | "negated" | "sameValue" | "left" | "right" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "unionEq" }>["negated"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "unionEq" }>["sameValue"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "unionFuncEq" }>, "kind" | "unionId" | "tag" | "union" | "func" | "negated" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "unionFuncEq" }>["tag"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "unionFuncEq" }>["negated"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "unionIsTag" }>, "kind" | "unionId" | "tag" | "negated" | "value" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "unionIsTag" }>["tag"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "unionIsTag" }>["negated"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "unionKeyGet" }>, "kind" | "unionId" | "key" | "value" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "unionNarrow" }>, "kind" | "unionId" | "tag" | "value" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "unionNarrow" }>["tag"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "unionRetype" }>, "kind" | "fromId" | "unionId" | "tags" | "value" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "unionWrap" }>, "kind" | "unionId" | "tag" | "value" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "unionWrap" }>["tag"]>>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "unitLit" }>, "kind" | "unit" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "upcast" }>, "kind" | "value" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "varRef" }>, "kind" | "localId" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "viewOf" }>, "kind" | "value" | "adapter" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "viewSource" }>, "kind" | "value" | "adapter" | "type" | "loc">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "virtualCall" }>, "kind" | "className" | "method" | "args" | "type" | "loc" | "targets">>,
  Unread<FieldsNotRead<Extract<NonNullable<Extract<IrExpr, { kind: "yieldExpr" }>["captureCompletion"]>, object>, "returnType">>,
  Unread<FieldsNotRead<Extract<IrExpr, { kind: "yieldExpr" }>, "kind" | "value" | "awaited" | "delegated" | "captureCompletion" | "type" | "loc">>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "yieldExpr" }>["awaited"]>>,
  Unread<ValuesNotRead<Extract<IrExpr, { kind: "yieldExpr" }>["delegated"]>>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "arrayDelete" }>, "kind" | "arr" | "index" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "arraySet" }>, "kind" | "arr" | "index" | "value" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "arraySetLength" }>, "kind" | "arr" | "length" | "loc" | "pop" | "reserve">>,
  Unread<ValuesNotRead<Extract<IrStmt, { kind: "arraySetLength" }>["pop"]>>,
  Unread<ValuesNotRead<Extract<IrStmt, { kind: "arraySetLength" }>["reserve"]>>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "arraySetUndefined" }>, "kind" | "arr" | "index" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "assign" }>, "kind" | "localId" | "value" | "initializes" | "loc">>,
  Unread<ValuesNotRead<Extract<IrStmt, { kind: "assign" }>["initializes"]>>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "block" }>, "kind" | "labels" | "body" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "break" }>, "kind" | "label" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "bytesSet" }>, "kind" | "arr" | "index" | "value" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "continue" }>, "kind" | "label" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "doWhile" }>, "kind" | "body" | "cond" | "labels" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "exprStmt" }>, "kind" | "expr" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "fieldSet" }>, "kind" | "obj" | "className" | "field" | "value" | "sloppy" | "define" | "attributesChecked" | "loc">>,
  Unread<ValuesNotRead<Extract<IrStmt, { kind: "fieldSet" }>["sloppy"]>>,
  Unread<ValuesNotRead<Extract<IrStmt, { kind: "fieldSet" }>["define"]>>,
  Unread<ValuesNotRead<Extract<IrStmt, { kind: "fieldSet" }>["attributesChecked"]>>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "for" }>, "kind" | "init" | "cond" | "update" | "body" | "labels" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "forOf" }>, "kind" | "localId" | "iterable" | "body" | "labels" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "genBindBarrier" }>, "kind" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "if" }>, "kind" | "cond" | "then" | "else_" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "recordKeyDelete" }>, "kind" | "obj" | "shapeId" | "key" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "recordKeySet" }>, "kind" | "obj" | "shapeId" | "key" | "value" | "overflowOnly" | "loc">>,
  Unread<ValuesNotRead<Extract<IrStmt, { kind: "recordKeySet" }>["overflowOnly"]>>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "recordSet" }>, "kind" | "obj" | "shapeId" | "field" | "value" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "rethrow" }>, "kind" | "localId" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "return" }>, "kind" | "value" | "awaited" | "loc">>,
  Unread<ValuesNotRead<Extract<IrStmt, { kind: "return" }>["awaited"]>>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "runtimeFence" }>, "kind" | "code" | "message" | "guarded" | "errorClass" | "loc">>,
  Unread<ValuesNotRead<Extract<IrStmt, { kind: "runtimeFence" }>["guarded"]>>,
  Unread<FieldsNotRead<Extract<NonNullable<Extract<NonNullable<Extract<IrStmt, { kind: "switch" }>["cases"]>, readonly unknown[]>[number]>, object>, "test" | "body">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "switch" }>, "kind" | "disc" | "cases" | "labels" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "throw" }>, "kind" | "value" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "tryCatch" }>, "kind" | "tryBody" | "catchBody" | "catchLocalId" | "dropFinallyErrors" | "finallyBody" | "suppressFinallyErrors" | "loc">>,
  Unread<ValuesNotRead<Extract<IrStmt, { kind: "tryCatch" }>["dropFinallyErrors"]>>,
  Unread<ValuesNotRead<Extract<IrStmt, { kind: "tryCatch" }>["suppressFinallyErrors"]>>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "varDecl" }>, "kind" | "localId" | "init" | "loc">>,
  Unread<FieldsNotRead<Extract<IrStmt, { kind: "while" }>, "kind" | "cond" | "body" | "labels" | "loc">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "array" }>, "kind" | "elem" | "optionalElements">>,
  Unread<ValuesNotRead<Extract<IrType, { kind: "array" }>["optionalElements"]>>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "bigint" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "bigintStats" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "bool" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "bytes" }>, "kind" | "elem">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "caught" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "child" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "childStream" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "childWriter" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "classval" }>, "kind" | "className">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "cryptoHash" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "cryptoHmac" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "date" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "dgramSocket" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "dir" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "dyn" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "f64" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "fileHandle" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "fsWatcher" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "func" }>, "kind" | "params" | "ret" | "rest" | "restAbi" | "argumentsAll" | "argumentsPresence">>,
  Unread<ValuesNotRead<Extract<IrType, { kind: "func" }>["rest"]>>,
  Unread<ValuesNotRead<Extract<IrType, { kind: "func" }>["argumentsAll"]>>,
  Unread<ValuesNotRead<Extract<IrType, { kind: "func" }>["argumentsPresence"]>>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "generator" }>, "kind" | "async" | "yieldT" | "retT" | "nextT">>,
  Unread<ValuesNotRead<Extract<IrType, { kind: "generator" }>["async"]>>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "http2Session" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "http2Stream" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "httpClientReq" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "httpReq" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "httpRes" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "i64" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "jsval" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "map" }>, "kind" | "key" | "value">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "mkdtempResult" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "moduleNs" }>, "kind" | "moduleId">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "netServer" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "netSocket" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "nullT" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "object" }>, "kind" | "className">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "procStream" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "promise" }>, "kind" | "inner">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "record" }>, "kind" | "shapeId">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "regex" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "searchParams" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "secureCtx" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "set" }>, "kind" | "elem">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "spawnRes" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "statWatcher" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "stats" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "string" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "symbol" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "testCtx" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "u64" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "undefinedT" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "union" }>, "kind" | "unionId">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "url" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "void" }>, "kind">>,
  Unread<FieldsNotRead<Extract<IrType, { kind: "watchEvents" }>, "kind">>,
];
