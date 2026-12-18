/* typeof expressions and the typeof tests they lower to. */
import * as ts from "../../ts7/adapter.js";
import { withoutParentheses, withoutParenthesesTypeWrappers } from "../../outer-expressions.js";
import { isUnresolvedCjsExports } from "../cjs-exports-object.js";
import type { Lowerer } from "../lowerer.js";
import {
  BOOL,
  CAUGHT,
  DYN,
  type IrExpr,
  type IrStmt,
  STRING,
  type SrcLoc,
  UNDEFINED_T,
} from "../../../ir/ir.js";
import { lowerWebAssemblyTypeof } from "../builtins/webassembly.js";
import { isNavigatorGlobal } from "../builtins/navigator.js";
import {
  processHasIpc,
  processStreamHasMethod,
  processStreamMemberOf,
} from "../builtins/process.js";
import { lowerPerfHooksTypeof } from "../builtins/performance.js";
import {
  isNodeModuleValue,
  lowerModuleParentTypeof,
  lowerModuleValueTypeof,
} from "../lower-node-module.js";
import { builtinClassRefOf } from "../builtins/class-values.js";
import { builtinModuleMemberCensus } from "../builtin-module-members.js";
import { reflectOverNamespaceExpr } from "../builtin-namespace-probe.js";
import {
  STRING_INDEX_METHODS,
  builtinModuleConstOf,
  identifierReadSymbol,
  isStdlibSymbol,
  stdlibGlobalNameOf,
} from "../surfaces.js";
import {
  constructorGlobalTypeof,
  deferredSlotOr,
  errorRootedObjectOf,
  lowerPromiseThenPresence,
  operandPairs,
  runtimeOptionalStorageOperand,
  hasCallSlot,
  typeofAnswerOf,
} from "../lower-exprs.js";
import { tryLowerExpression } from "./try-lower-expression.js";
import { isJsSourceFile, isNodeEsmFile } from "../../program.js";
import { isSafeToDiscard, isSafeToRepeat } from "./evaluation-safety.js";
import { varRef } from "../../../ir/build.js";
import { isExecExceptionType, refuseExecExceptionCode } from "../builtins/errors.js";
import { InternalCompilerError } from "../../../errors.js";
import {
  ambientErasedValueSymbolOf,
  ambientTypesOnlyGlobalSymbolOf,
  isNodeUndefinedGlobalRoot,
  nodeUndefinedGlobalProperty,
} from "../lower-namespaces.js";
import { isF64HandleTyped } from "../f64-handles.js";
import { nodeGlobalObjectOf, nodeValueTypeof } from "../node-value-reads.js";
import { nodeGlobalKind, nodeModuleMemberKind } from "../node-values.js";
import { COMMONJS_MODULE_BINDINGS } from "../../builtin-modules.js";
import { hostGlobalNameOfTypeofOperand } from "../host-globals.js";
import { undeclaredGlobalTypeof } from "../global-object-names.js";
import { erasedGlobalBindingOf, programMayWriteGlobalName } from "../global-object-writes.js";
import { staticTypeofAnswer } from "../static-typeof.js";
import { reboundRequireBindingOf } from "../rebindable-requires.js";
import { builtinNamespaceBoxServes } from "../module-namespace-elements.js";
import {
  builtinMemberKind,
  builtinMemberMayBeWritten,
  builtinObjectOf,
} from "../builtin-member-writes.js";

/** `typeof <builtin namespace>.<member>` where the member is a FUNCTION on
 * the namespace object: Node answers "function" for the own data property,
 * and no value lowering is needed, exactly as the typed path's static answer
 * (a `.ts` `typeof Intl.ListFormat` compiles statically). Asked before the
 * generic namespace-object build, which for a JavaScript source would
 * materialize every member of the namespace as a function value and report
 * one refusal per member. The general answer stays when the program may
 * replace the namespace object or the member. */
function builtinNamespaceMemberTypeof(
  lowerer: Lowerer,
  expr: ts.TypeOfExpression,
  loc: SrcLoc,
): IrExpr | null {
  let operand = expr.expression;
  while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
  if (!ts.isPropertyAccessExpression(operand) || operand.questionDotToken) return null;
  if (ts.isPrivateIdentifier(operand.name)) return null;
  const owner = builtinObjectOf(lowerer, operand.expression);
  if (owner === null || owner.includes(".")) return null;
  const member = operand.name.text;
  if (builtinMemberKind(owner, member) !== "f") return null;
  if (programMayWriteGlobalName(lowerer, owner, expr)) return null;
  if (builtinMemberMayBeWritten(lowerer, owner, member)) return null;
  if (
    ts.isIdentifier(operand.expression) &&
    !isStdlibSymbol(lowerer, identifierReadSymbol(lowerer, operand.expression))
  ) {
    // A const/import alias (`const ns = JSON`): the read of the BINDING is
    // part of Node's evaluation and throws while it is in its temporal dead
    // zone (a closure the program calls before the declaration runs). Keep
    // the folded answer, but evaluate that read first so the ReferenceError
    // is not skipped.
    const receiver = lowerer.lowerExpr(operand.expression);
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: receiver, loc }],
      result: { kind: "strLit", value: "function", type: STRING, loc },
      type: STRING,
      loc,
    };
  }
  return { kind: "strLit", value: "function", type: STRING, loc };
}

export function lowerTypeofExpr(lowerer: Lowerer, expr: ts.TypeOfExpression, loc: SrcLoc): IrExpr {
  return withCycleBindingRead(lowerer, expr.expression, lowerTypeofAnswer(lowerer, expr, loc), loc);
}

function lowerTypeofAnswer(
  lowerer: Lowerer,
  expr: ts.TypeOfExpression,
  loc: SrcLoc,
  skipRebound = false,
): IrExpr {
  // A `require()` binding the file REASSIGNS no longer holds the module
  // (rebindable-requires.ts): the program's own storage answers every
  // read of it and of its members, so typeof must read the value. The
  // static folds below describe the module the declaration originally
  // required, and the read has no effects to lose. A builtin module's
  // boxed value serves the members the lowering tables give a value form;
  // for an unserved member the box answers undefined, so the static
  // answer applies exactly while the storage still holds the ORIGINAL
  // module object and any replacement answers for itself.
  if (!skipRebound) {
    let operand = expr.expression;
    while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
    const member = ts.isPropertyAccessExpression(operand) ? operand : null;
    const target = member === null ? operand : withoutParentheses(member.expression);
    const binding = reboundRequireBindingOf(lowerer, target);
    if (binding !== null) {
      // The raw checker type: typeOf answers `any` for the binding's
      // reads, while this needs the module the declaration required.
      const nsType = lowerer.mapTypeOf(lowerer.checker.getTypeAtLocation(binding));
      const builtinNs = nsType?.kind === "moduleNs" && nsType.moduleId.startsWith("builtin:");
      const unserved =
        builtinNs &&
        member !== null &&
        ts.isIdentifier(member.name) &&
        !builtinNamespaceBoxServes(lowerer, nsType.moduleId, member.name.text, loc);
      if (unserved && nsType?.kind === "moduleNs" && member !== null) {
        const box = lowerer.moduleNamespaceDyn({
          kind: "moduleNsRef",
          moduleId: nsType.moduleId,
          type: nsType,
          loc,
        });
        const stored = lowerer.lowerExpr(target);
        if (box !== null && stored.type.kind === "dyn") {
          const value = lowerer.lowerExpr(member);
          if (value.type.kind === "dyn")
            return {
              kind: "ternary",
              cond: { kind: "dynScalarEq", left: box, right: stored, type: BOOL, loc },
              then: lowerTypeofAnswer(lowerer, expr, loc, true),
              else_: { kind: "libCall", fn: "dyn.typeof", args: [value], type: STRING, loc },
              type: STRING,
              loc,
            };
        }
      } else {
        const value = lowerer.lowerExpr(expr.expression);
        if (value.type.kind === "dyn")
          return { kind: "libCall", fn: "dyn.typeof", args: [value], type: STRING, loc };
      }
    }
  }
  // typeof is a READ, not a use: Node has these constructors, so the answer is
  // "function" exactly as it is for a provided class (host-global-values.ts).
  // Folded before every other guess — including the ambient `declare var` fold
  // below, which is exactly where a `declare var WebSocket` probe used to
  // answer "undefined".
  if (hostGlobalNameOfTypeofOperand(lowerer, expr.expression) !== null)
    return { kind: "strLit", value: "function", type: STRING, loc };
  // A process stream value (or a `const` alias of one, however its
  // annotation widens it) is the stream object; the stream model always
  // answers its unconditional methods, so a typeof probe of one is a
  // method.
  {
    let operand = expr.expression;
    while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
    if (
      ts.isPropertyAccessExpression(operand) &&
      !operand.questionDotToken &&
      ts.isIdentifier(operand.name) &&
      processStreamMemberOf(lowerer, operand.expression) !== null
    ) {
      const member = processStreamMemberOf(lowerer, operand.expression)!;
      if (processStreamHasMethod(member, operand.name.text))
        return { kind: "strLit", value: "function", type: STRING, loc };
    }
    if (processStreamMemberOf(lowerer, operand) !== null)
      return { kind: "strLit", value: "object", type: STRING, loc };
  }
  {
    const builtinMember = builtinNamespaceMemberTypeof(lowerer, expr, loc);
    if (builtinMember) return builtinMember;
  }
  const webAssembly = lowerWebAssemblyTypeof(lowerer, expr.expression);
  if (webAssembly) return webAssembly;
  if (lowerer.isStdlibGlobal(expr.expression, "process"))
    return { kind: "strLit", value: "object", type: STRING, loc };
  {
    let operand = expr.expression;
    while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
    const ipcMember =
      ts.isPropertyAccessExpression(operand) && !operand.questionDotToken
        ? lowerer.stdlibGlobalMember(operand, "process")
        : null;
    if (ipcMember === "send" || ipcMember === "disconnect") {
      return {
        kind: "ternary",
        cond: processHasIpc(lowerer, loc),
        then: { kind: "strLit", value: "function", type: STRING, loc },
        else_: { kind: "strLit", value: "undefined", type: STRING, loc },
        type: STRING,
        loc,
      };
    }
  }
  if (lowerer.isStdlibGlobal(expr.expression, "fetch"))
    return { kind: "strLit", value: "function", type: STRING, loc };
  // A CommonJS module binding (`require`, `module`, `exports`, `__dirname`,
  // `__filename`) in a JavaScript ES module, where Node never defines them:
  // typeof answers "undefined" instead of throwing, and a feature test for
  // CommonJS takes Node's branch.
  if (commonJsBindingInEsModule(lowerer, expr.expression))
    return { kind: "strLit", value: "undefined", type: STRING, loc };
  // `require` in an ES module of ANY file kind (the test above covers
  // JavaScript sources only): Node defines no `require` binding there, so
  // typeof answers "undefined" instead of throwing.
  {
    let operand = expr.expression;
    while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
    if (
      ts.isIdentifier(operand) &&
      operand.text === "require" &&
      lowerer.isStdlibGlobal(operand, "require") &&
      isNodeEsmFile(ts.getSourceFileOfNode(operand), lowerer.program)
    )
      return { kind: "strLit", value: "undefined", type: STRING, loc };
  }
  if (isNavigatorGlobal(lowerer, expr.expression))
    return { kind: "strLit", value: "object", type: STRING, loc };
  const performance = lowerPerfHooksTypeof(lowerer, expr.expression);
  if (performance) return performance;
  // `typeof globalThis.module`, `typeof global.require`: the CommonJS module
  // bindings are not properties of the global object in any module, so the
  // answer is "undefined" (asked before the module-object rule below, which
  // goes by the declared type of `module`). The global object is mutable,
  // though: a program that installs the name there
  // (`globalThis.require = …`) reads its own value, so typeof follows the
  // write like any other member read. A name the program never writes stays
  // the constant.
  {
    let operand = expr.expression;
    while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
    if (
      ts.isPropertyAccessExpression(operand) &&
      !operand.questionDotToken &&
      COMMONJS_MODULE_BINDINGS.has(operand.name.text) &&
      stdlibGlobalNameOf(lowerer, operand.expression) === "globalThis"
    ) {
      if (programMayWriteGlobalName(lowerer, operand.name.text, operand)) {
        const value = lowerer.lowerExpr(operand);
        if (value.type.kind === "dyn")
          return { kind: "libCall", fn: "dyn.typeof", args: [value], type: STRING, loc };
      } else {
        return { kind: "strLit", value: "undefined", type: STRING, loc };
      }
    }
  }
  {
    const moduleValue = lowerModuleValueTypeof(lowerer, expr.expression);
    if (moduleValue) return moduleValue;
  }
  {
    const moduleParent = lowerModuleParentTypeof(lowerer, expr.expression);
    if (moduleParent) return moduleParent;
  }
  if (isNodeModuleValue(lowerer, expr.expression)) {
    return { kind: "strLit", value: "object", type: STRING, loc };
  }
  // A builtin module namespace: the census says whether the CommonJS
  // exports value is callable (node:assert, node:events, node:module,
  // node:test); an ESM namespace object is always "object". A namespace
  // whose runtime shape is not known statically (a parameter, an untraced
  // call result) answers either. Asked before the class-alias arm below,
  // which spells a namespace import of a callable module (node:events) as
  // the class it exports.
  {
    const shape = lowerer.builtinNamespaceShapeOf(expr.expression);
    if (shape !== null) {
      if (shape.flavor === "unknown")
        lowerer.unsupported(
          "SC1090",
          expr.expression,
          'typeof a builtin module namespace whose runtime shape is not known statically (an ES module namespace answers "object"; the CommonJS exports object of a callable module answers "function"; bind the namespace where it is imported or required)',
        );
      const census = builtinModuleMemberCensus(shape.module);
      if (census !== null)
        return reflectOverNamespaceExpr(
          lowerer,
          expr.expression,
          {
            kind: "strLit",
            value: shape.flavor === "cjs" && census.callable ? "function" : "object",
            type: STRING,
            loc,
          },
          loc,
        );
    }
  }
  // `typeof EventEmitter`, `typeof zlib.Gzip`, `typeof C` over a
  // builtin class alias.
  if (builtinClassRefOf(lowerer, expr.expression) !== null) {
    return { kind: "strLit", value: "function", type: STRING, loc };
  }
  // The Buffer constructor and its aliases (`const B = globalThis.Buffer`,
  // `(globalThis as { Buffer?: B }).Buffer`): decided here, without
  // reading the value.
  if (stdlibGlobalNameOf(lowerer, expr.expression) === "Buffer") {
    return { kind: "strLit", value: "function", type: STRING, loc };
  }
  if (ts.isPropertyAccessExpression(expr.expression)) {
    const member = expr.expression;
    const prototype = member.expression;
    if (
      STRING_INDEX_METHODS.has(member.name.text) &&
      ts.isPropertyAccessExpression(prototype) &&
      prototype.name.text === "prototype" &&
      ts.isIdentifier(prototype.expression) &&
      lowerer.isStdlibGlobal(prototype.expression, "String") &&
      lowerer.isStdlibMember(member)
    ) {
      return { kind: "strLit", value: "function", type: STRING, loc };
    }
    if (
      member.name.text === "at" &&
      ts.isPropertyAccessExpression(prototype) &&
      prototype.name.text === "prototype" &&
      ts.isIdentifier(prototype.expression) &&
      lowerer.isStdlibGlobal(prototype.expression, "Array") &&
      lowerer.isStdlibMember(member)
    ) {
      return { kind: "strLit", value: "function", type: STRING, loc };
    }
    const presence = lowerPromiseThenPresence(lowerer, expr.expression, {
      kind: "strLit",
      value: "function",
      type: STRING,
      loc,
    });
    if (presence !== null) return presence;
  }
  // `typeof queueMicrotask` / `typeof DOMException` on a STDLIB global
  // whose declared type is callable or constructable: folds to
  // "function" BEFORE the operand lowers — the TS-file fence would name
  // a value the program never needs, and an
  // identifier read has no side effects to preserve. Node's answer for
  // every function and constructor global is "function" (the harness's
  // `typeof queueMicrotask === 'function'` probes). Shadowing locals
  // have non-stdlib symbols and keep the ordinary path.
  let tested = expr.expression;
  while (ts.isParenthesizedExpression(tested)) tested = tested.expression;
  // `typeof zlib.Inflate` / `typeof zlib.createGzip`: an export of a
  // Node builtin module read through a plain binding (an import or
  // require result). The read has no side effects, and Node's answer for
  // every exported function and class is "function".
  if (
    ts.isPropertyAccessExpression(tested) &&
    ts.isIdentifier(tested.expression) &&
    lowerer.isStdlibMember(tested)
  ) {
    const sym = lowerer.checker.getSymbolAtLocation(tested.name);
    const decls = sym ? sym.declarations : [];
    if (
      decls.some(isBuiltinModuleValueDecl) &&
      decls.every((decl) => builtinModuleExportParent(decl) !== undefined)
    ) {
      // What the export is in the pinned Node decides where the census
      // describes the module (node-values.ts): the declarations type
      // `snapshot` of node:test as callable, and Node has an object there.
      const member = lowerer.builtinMemberOf(tested);
      const kind = member === null ? undefined : nodeModuleMemberKind(member.module, member.member);
      // A member read through a require binding the file reassigns types as
      // unchecked `any` in lowering, but this fold describes the module the
      // declaration required, so the checker's member type answers it.
      const t =
        ts.isIdentifier(tested.expression) &&
        reboundRequireBindingOf(lowerer, tested.expression) !== null
          ? lowerer.checker.getTypeAtLocation(tested)
          : lowerer.typeOf(tested);
      if (
        kind !== undefined && kind !== null
          ? kind.kind === "function"
          : lowerer.checker.getCallSignatures(t).length > 0 ||
            lowerer.checker.getConstructSignatures(t).length > 0
      ) {
        return { kind: "strLit", value: "function", type: STRING, loc };
      }
    }
  }
  // `typeof globalThis.AbortSignal` / `typeof Headers`: Node 24's Web
  // platform constructor globals are functions. The fallback
  // declarations type some (AbortSignal) without a construct signature,
  // so the type cannot answer; the read has no
  // effects.
  // `typeof globalThis.<temporal>`, `typeof globalThis.localStorage`: the
  // global object has no such property in Node 24. The global object is
  // mutable, so a program that installs the name there reads its own value
  // (`globalThis.localStorage = …; typeof globalThis.localStorage` is
  // "object" in Node): the constant is the answer only for a name the
  // program never writes.
  if (
    ts.isPropertyAccessExpression(tested) &&
    !tested.questionDotToken &&
    stdlibGlobalNameOf(lowerer, tested.expression) === "globalThis" &&
    // The CommonJS module bindings are not properties of the global object
    // by default either (`typeof globalThis.require` is "undefined" in
    // every module), but an explicit member the program installs there is
    // read like any other.
    (COMMONJS_MODULE_BINDINGS.has(stdlibGlobalNameOf(lowerer, tested) ?? "") ||
      nodeUndefinedGlobalProperty(lowerer, tested)) &&
    !programMayWriteGlobalName(lowerer, stdlibGlobalNameOf(lowerer, tested) ?? "", tested)
  ) {
    return { kind: "strLit", value: "undefined", type: STRING, loc };
  }
  {
    const callable = constructorGlobalTypeof(lowerer, tested);
    if (callable !== null) {
      const answer: IrExpr = { kind: "strLit", value: callable, type: STRING, loc };
      const load = lowerer.httpMemberReceiverLoad(tested, loc);
      return load === null
        ? answer
        : { kind: "seqExpr", stmts: [load], result: answer, type: STRING, loc };
    }
  }
  // `typeof global.setTimeout` / `typeof globalThis.queueMicrotask`: a
  // callable standard-library global read through the global object
  // answers like its bare spelling, without reading the value.
  if (ts.isPropertyAccessExpression(tested) && !tested.questionDotToken) {
    const name = stdlibGlobalNameOf(lowerer, tested);
    if (name !== null && name !== "globalThis") {
      const t = lowerer.typeOf(tested);
      if (
        lowerer.checker.getCallSignatures(t).length > 0 ||
        lowerer.checker.getConstructSignatures(t).length > 0
      )
        return { kind: "strLit", value: "function", type: STRING, loc };
    }
  }
  // `typeof globalThis.AbortSignal.any` (ky's feature probe): a static
  // member of a standard-library global, declared callable, whose value
  // has no representation. The read has no effects and Node's answer
  // for every such function is "function"; members that lower as values
  // keep their own answer.
  if (ts.isPropertyAccessExpression(tested) && !tested.questionDotToken) {
    const owner = stdlibGlobalNameOf(lowerer, tested.expression);
    if (owner !== null && lowerer.isStdlibMember(tested)) {
      const t = lowerer.typeOf(tested);
      if (
        (lowerer.checker.getCallSignatures(t).length > 0 ||
          lowerer.checker.getConstructSignatures(t).length > 0) &&
        tryLowerExpression(lowerer, tested) === null
      )
        return { kind: "strLit", value: "function", type: STRING, loc };
    }
  }
  // `typeof exports` in a CommonJS module that assigns no member of it: the
  // module's exports object answers below (cjs-exports-object.ts), not the
  // undeclared-name fold.
  if (ts.isIdentifier(tested) && !isUnresolvedCjsExports(lowerer, tested)) {
    const sym = lowerer.checker.getSymbolAtLocation(tested);
    if (!sym) {
      // A name no declaration binds: Node's answer for a name its global
      // object has or inherits (`toString`), else "undefined". In a `.js`
      // source the global object's own property of that name, when the
      // program created one, answers first — and only a name the program
      // writes on the global object somewhere can have one (the census of
      // global-object-writes.ts), so every other name keeps the constant.
      const inherited = undeclaredGlobalTypeof(tested.text);
      const fallback: IrExpr = {
        kind: "strLit",
        value: inherited ?? "undefined",
        type: STRING,
        loc,
      };
      if (
        !isJsSourceFile(ts.getSourceFileOfNode(tested)) ||
        !programMayWriteGlobalName(lowerer, tested.text, tested)
      )
        return fallback;
      const name: IrExpr = { kind: "strLit", value: tested.text, type: STRING, loc };
      const own: IrExpr = {
        kind: "libCall",
        fn: "dyn.typeof",
        args: [{ kind: "libCall", fn: "global.bindingValue", args: [name], type: DYN, loc }],
        type: STRING,
        loc,
      };
      if (inherited === null) return own;
      return {
        kind: "ternary",
        cond: { kind: "libCall", fn: "global.bindingHas", args: [name], type: BOOL, loc },
        then: own,
        else_: fallback,
        type: STRING,
        loc,
      };
    }
    // A global binding the program declares and TypeScript erases: when
    // the program may have written the name on the global object, the
    // answer is that property's (`typeof` of an absent one is
    // "undefined"), exactly as for an undeclared name in JavaScript. Every
    // other declared global keeps the static answer below.
    if (
      erasedGlobalBindingOf(lowerer, tested) &&
      programMayWriteGlobalName(lowerer, tested.text, tested)
    ) {
      return {
        kind: "libCall",
        fn: "dyn.typeof",
        args: [
          {
            kind: "libCall",
            fn: "global.bindingValue",
            args: [{ kind: "strLit", value: tested.text, type: STRING, loc }],
            type: DYN,
            loc,
          },
        ],
        type: STRING,
        loc,
      };
    }
    // A declared global Node 24 does not define (the temporal global,
    // localStorage): typeof answers "undefined" without reading it, like
    // any undeclared name.
    if (isNodeUndefinedGlobalRoot(lowerer, tested, sym)) {
      return { kind: "strLit", value: "undefined", type: STRING, loc };
    }
    // A name the program only DECLARES — an initializer-less ambient
    // variable or body-less function, a `declare class`, `declare
    // namespace` (a `declare global` augmentation included), a `declare
    // enum`, or a global only a types-only package declares — has no
    // runtime binding: typeof an unresolvable reference answers
    // "undefined" and never throws, so no value read (and certainly no
    // ReferenceError) may be emitted. A program that may have installed
    // the name on the global object answers that property at run time
    // instead, because an unbound identifier read consults the global
    // object.
    if (
      ambientErasedValueSymbolOf(lowerer, tested) ||
      ambientTypesOnlyGlobalSymbolOf(lowerer, tested)
    ) {
      // The erased declaration leaves the identifier to the global object
      // at run time. A name Node's global object defines answers that
      // value's kind (`declare class Buffer {}` still names Node's global
      // Buffer); only a name the global object lacks is unresolvable.
      const kind = nodeGlobalKind(tested.text);
      const answer = kind === null ? null : kind.kind === "function" ? "function" : kind.type;
      // An accessor that throws or a platform-dependent value has no static
      // typeof answer; the runtime read below answers it.
      const staticAnswer =
        answer === null || answer === "throws" || answer === "platform" ? null : answer;
      if (!programMayWriteGlobalName(lowerer, tested.text, tested)) {
        if (staticAnswer !== null)
          return { kind: "strLit", value: staticAnswer, type: STRING, loc };
        if (kind === null) return { kind: "strLit", value: "undefined", type: STRING, loc };
      }
      const name: IrExpr = { kind: "strLit", value: tested.text, type: STRING, loc };
      const installed: IrExpr = {
        kind: "libCall",
        fn: "dyn.typeof",
        args: [{ kind: "libCall", fn: "global.bindingValue", args: [name], type: DYN, loc }],
        type: STRING,
        loc,
      };
      // The program may install the name on the global object — an unrelated
      // computed write can name any property, so the census cannot rule it
      // out — and a property it installed answers that value. A property it
      // did not install leaves the identifier to Node's global object, which
      // answers its kind rather than "undefined".
      if (staticAnswer === null) return installed;
      return {
        kind: "ternary",
        cond: {
          kind: "libCall",
          fn: "global.bindingHas",
          args: [name],
          type: BOOL,
          loc,
        },
        then: installed,
        else_: { kind: "strLit", value: staticAnswer, type: STRING, loc },
        type: STRING,
        loc,
      };
    }
    // `const { inspect } = require("util")` / `import { inspect } from
    // "node:util"`: a binding of a builtin module's exported function,
    // class or object. Node's answer follows the export's kind, and the
    // binding read has no effects, so a value with no lowering of its own
    // is not read.
    const imported = isJsSourceFile(ts.getSourceFileOfNode(tested))
      ? lowerer.builtinImportOf(tested)
      : null;
    if (imported && builtinModuleConstOf(lowerer, imported.module, imported.member) === undefined) {
      // What the export is in the pinned Node (node-values.ts) decides; the
      // declaration's type answers only for a module the census does not
      // describe (it types `snapshot` of node:test as callable, and Node
      // has an object there).
      const kind = nodeModuleMemberKind(imported.module, imported.member);
      if (kind !== undefined && kind !== null) {
        if (kind.kind === "function")
          return { kind: "strLit", value: "function", type: STRING, loc };
        if (kind.type === "object" || kind.type === "symbol")
          return { kind: "strLit", value: kind.type, type: STRING, loc };
      } else {
        const t = lowerer.typeOf(tested);
        if (
          lowerer.checker.getCallSignatures(t).length > 0 ||
          lowerer.checker.getConstructSignatures(t).length > 0
        ) {
          return { kind: "strLit", value: "function", type: STRING, loc };
        }
        if ((t.flags & ts.TypeFlags.Object) !== 0) {
          return { kind: "strLit", value: "object", type: STRING, loc };
        }
      }
    }
    if (lowerer.isStdlibSymbol(sym)) {
      const t = lowerer.typeOf(expr.expression);
      if (
        lowerer.checker.getCallSignatures(t).length > 0 ||
        lowerer.checker.getConstructSignatures(t).length > 0
      ) {
        return { kind: "strLit", value: "function", type: STRING, loc };
      }
    }
  }
  // A Node value native code has no value for, in a JavaScript source: its
  // read is refused by name, and `typeof` needs no value. Node's answer is
  // in the census of the pinned Node (`typeof SHARE_ENV` is "symbol",
  // `typeof process.finalization` is "object"). Asked only when the
  // operand's own lowering refuses, so a value that lowers answers for
  // itself.
  if (isJsSourceFile(ts.getSourceFileOfNode(expr))) {
    const answer = nodeValueTypeof(lowerer, tested);
    if (answer !== null && tryLowerExpression(lowerer, tested) === null)
      return { kind: "strLit", value: answer, type: STRING, loc };
  }
  // A known static result type fixes typeof's answer, but its producer
  // still evaluates: calls, getters, and checked reads can have effects
  // or throw. Only trivial operands may disappear.
  let operand = deferredSlotOr(
    lowerer,
    runtimeOptionalStorageOperand(lowerer, expr.expression) ?? lowerer.lowerExpr(expr.expression),
  );

  // A checker-narrowed dyn read arrives as a VALIDATED extraction
  // (maybeNarrow's dynCheck bridge). typeof needs no extraction — the
  // dyn kind table answers the question directly, and answers it even
  // where the flow type lied (the extraction would throw instead) —
  // so unwrap back to the dyn value and take the dyn.typeof path.
  if (operand.kind === "dynCheck" && operand.value.type.kind === "dyn") {
    operand = operand.value;
  }
  const FOLD: Partial<Record<string, string>> = {
    f64: "number",
    bigint: "bigint",
    string: "string",
    bool: "boolean",
    func: "function",
    array: "object",
    object: "object",
    record: "object",
    symbol: "symbol",
    map: "object",
    set: "object",
    promise: "object",
    bytes: "object",
    regex: "object",
    date: "object",
    generator: "object",
    classval: "function",
    moduleNs: "object",
    undefinedT: "undefined",
    nullT: "object",
  };
  // An f64 handle (a readline Interface, a Timeout) is an object, and a
  // value called through a `%call` slot (a function with members, a callable
  // class instance) is a function.
  const folded =
    operand.type.kind === "f64" && isF64HandleTyped(lowerer, expr.expression)
      ? "object"
      : hasCallSlot(lowerer, operand.type)
        ? "function"
        : FOLD[operand.type.kind];
  if (folded) {
    const result: IrExpr = { kind: "strLit", value: folded, type: STRING, loc };
    return isSafeToDiscard(operand)
      ? result
      : {
          kind: "seqExpr",
          stmts: [{ kind: "exprStmt", expr: operand, loc }],
          result,
          type: STRING,
          loc,
        };
  }
  // A union operand: every arm's typeof answer is static, so the value
  // form is a ternary chain over runtime TAG tests (arms grouped by
  // answer; the last group needs no test). The operand rides several
  // tests, so only side-effect-free reads compose — and when every arm
  // agrees the whole expression folds to that one string (dropping only
  // the pure read, the trust-the-checker bet lowerUnitComparison makes).
  // An effectful producer (a getter) evaluates once into a hidden local.
  const prelude: IrStmt[] = [];
  if (operand.type.kind === "union" && !isSafeToRepeat(operand)) {
    const local = lowerer.declareHiddenLocal("%typeofOperand", operand.type);
    prelude.push({ kind: "varDecl", localId: local.id, init: operand, loc });
    operand = varRef(local.id, operand.type, loc);
  }
  if (operand.type.kind === "union" && isSafeToRepeat(operand)) {
    const def = lowerer.unions.get(operand.type.unionId);
    const answers = def?.arms.map(typeofAnswerOf(lowerer));
    if (def && answers && answers.every((s): s is string => s !== null)) {
      const groups = new Map<string, number[]>();
      answers.forEach((s, i) => groups.set(s, [...(groups.get(s) ?? []), i]));
      const ordered = [...groups.entries()];
      let result: IrExpr = {
        kind: "strLit",
        value: ordered[ordered.length - 1]![0],
        type: STRING,
        loc,
      };
      for (const [answer, tags] of ordered.slice(0, -1).reverse()) {
        let test: IrExpr = {
          kind: "unionIsTag",
          unionId: operand.type.unionId,
          tag: tags[0]!,
          negated: false,
          value: operand,
          type: BOOL,
          loc,
        };
        for (const t of tags.slice(1)) {
          test = {
            kind: "logical",
            op: "||",
            left: test,
            right: {
              kind: "unionIsTag",
              unionId: operand.type.unionId,
              tag: t,
              negated: false,
              value: operand,
              type: BOOL,
              loc,
            },
            type: BOOL,
            loc,
          };
        }
        result = {
          kind: "ternary",
          cond: test,
          then: { kind: "strLit", value: answer, type: STRING, loc },
          else_: result,
          type: STRING,
          loc,
        };
      }
      return prelude.length > 0
        ? { kind: "seqExpr", stmts: prelude, result, type: STRING, loc }
        : result;
    }
  }
  if (operand.type.kind === "dyn") {
    // Bare typeof on a dyn value: the runtime's kind→string table
    // (null answers "object", boxed closures "function" — JS-exact
    // for every dyn kind; "bigint"/"symbol" have no producers).
    return { kind: "libCall", fn: "dyn.typeof", args: [operand], type: STRING, loc };
  }
  lowerer.unsupported("SC1090", expr, "typeof expressions on statically-typed values");
}

/** `answer`, a lowering of `typeof operand` or of a comparison of it,
 * after the storage read of the binding the operand names when that is a
 * module binding with an import-cycle initialization flag
 * (cycle-initialization.ts). Code here can reach the binding before its
 * declaration ran, and Node's `typeof` throws the binding's ReferenceError
 * then. An answer the lowering takes from the binding's type (a static
 * type, union arms that all answer alike) reads nothing, so this read is
 * what the initialization check guards. The operand is looked at through
 * the wrappers that leave its value alone (`(x as T)`, `x!`). */
export function withCycleBindingRead(
  lowerer: Lowerer,
  operand: ts.Expression,
  answer: IrExpr,
  loc: SrcLoc,
): IrExpr {
  if (lowerer.cycleInitFlags.size === 0) return answer;
  const tested = withoutParenthesesTypeWrappers(operand);
  if (!ts.isIdentifier(tested)) return answer;
  const symbol = lowerer.resolveValueSymbol(tested);
  const global = symbol === null ? undefined : lowerer.globalsBySymbol.get(symbol);
  if (global === undefined || !lowerer.cycleInitFlags.has(global.id)) return answer;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: varRef(global.id, global.type, loc), loc }],
    result: answer,
    type: answer.type,
    loc,
  };
}

/** withCycleBindingRead for a comparison test whose either side may be a
 * `typeof` (`typeof x !== "undefined"`, `"u" > typeof x`). */
export function withTypeofTestCycleRead(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  test: IrExpr,
  loc: SrcLoc,
): IrExpr {
  let result = test;
  for (const side of [expr.right, expr.left]) {
    const operand = withoutParentheses(side);
    if (ts.isTypeOfExpression(operand))
      result = withCycleBindingRead(lowerer, operand.expression, result, loc);
  }
  return result;
}

/** `typeof e.code === "string"` / `"undefined"` (and the `!==` forms)
 * where e — through parens and as-casts — is a catch binding or a value
 * of %Error-rooted type: the runtime error's code slot is a string
 * exactly when present, so the typeof test IS the presence test (the
 * isErrnoException predicate's third conjunct,
 * `typeof (err as Record<string, unknown>).code === "string"`). The
 * as-cast changes the expression's TYPE, never the value — peeled like
 * lowerProcessStreamProperty's receiver match. Null for every other
 * shape, so the sibling typeof lowerings keep trying. */
export function lowerErrorCodeTypeofTest(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  loc: SrcLoc,
): IrExpr | null {
  const negated = expr.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
  for (const [a, b] of operandPairs(expr)) {
    if (!ts.isTypeOfExpression(a)) continue;
    let prop: ts.Expression = a.expression;
    while (ts.isParenthesizedExpression(prop)) prop = prop.expression;
    if (!ts.isPropertyAccessExpression(prop) || prop.questionDotToken) continue;
    if (prop.name.text !== "code") continue;
    let recv: ts.Expression = prop.expression;
    while (
      ts.isParenthesizedExpression(recv) ||
      ts.isAsExpression(recv) ||
      ts.isTypeAssertion(recv)
    )
      recv = recv.expression;
    const errT = errorRootedObjectOf(lowerer, lowerer.typeOf(recv));
    if (!errT) continue;
    if (isExecExceptionType(lowerer, lowerer.typeOf(recv))) refuseExecExceptionCode(lowerer, prop);
    const caught = lowerer.caughtLocalOf(recv);
    let receiver: IrExpr;
    if (caught) {
      // The checker proved the Error narrowing (errT above), so the
      // trusted extraction is sound — caughtRead itself would fence on
      // the intersection spelling.
      receiver = {
        kind: "caughtNarrow",
        value: { kind: "varRef", localId: caught.id, type: CAUGHT, loc },
        type: errT,
        loc,
      };
    } else {
      receiver = lowerer.lowerExpr(recv);
      if (receiver.type.kind !== "object") continue;
    }
    if (!ts.isStringLiteral(b)) continue;
    if (b.text !== "string" && b.text !== "undefined") continue;
    const codeType = lowerer.envValueType();
    if (codeType.kind !== "union")
      throw new InternalCompilerError("lowerer bug: error code type is not a union");
    const undefTag = lowerer.armTag(codeType.unionId, UNDEFINED_T);
    const read: IrExpr = {
      kind: "libCall",
      fn: "error.code",
      args: [receiver],
      type: codeType,
      loc,
    };
    // typeof === "string" ⇔ the code slot is present (NOT the undefined
    // arm); === "undefined" ⇔ absent. `!==` flips either.
    const isNotUndef = b.text === "string" ? !negated : negated;
    return {
      kind: "unionIsTag",
      unionId: codeType.unionId,
      tag: undefTag,
      ...(isNotUndef ? { negated: true as const } : {}),
      value: read,
      type: BOOL,
      loc,
    };
  }
  return null;
}

/** Whether `operand` names a CommonJS module binding in a JavaScript ES
 * module, which has none: Node passes them to a CommonJS module's wrapper
 * only. A .ts/.tsx file keeps them (identifiers.ts): TypeScript projects are
 * commonly built as CommonJS. */
function commonJsBindingInEsModule(lowerer: Lowerer, operand: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
  if (
    !ts.isIdentifier(operand) ||
    !COMMONJS_MODULE_BINDINGS.has(operand.text) ||
    !lowerer.isStdlibGlobal(operand, operand.text)
  )
    return false;
  const sf = ts.getSourceFileOfNode(operand);
  return isNodeEsmFile(sf, lowerer.program) && !/\.tsx?$/.test(sf.fileName);
}

/** `typeof v === "lit"` / `typeof v !== "lit"` where v is `unknown`-typed
 * (dyn): the runtime kind test over the dyn node's tag. Only the kinds a
 * later read can bridge narrow ("string"/"number"/"boolean") plus
 * "undefined" (no payload to read); "object"/"function" tests keep the
 * fence — an object-narrowed `unknown` read has no lowering anyway (a
 * checked cast `v as T` is the supported extraction). Null when neither
 * side is a typeof over a dyn-typed operand (not this pattern). */
export function lowerDynTypeofTest(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  loc: SrcLoc,
): IrExpr | null {
  const negated = expr.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
  for (const [a, b] of operandPairs(expr)) {
    if (!ts.isTypeOfExpression(a)) continue;
    if (lowerer.isStdlibGlobal(a.expression, "fetch")) continue;
    // Non-literal comparisons use the ordinary typeof string value,
    // preserving both operands' evaluation order without a narrowing test.
    if (!ts.isStringLiteral(b)) continue;
    // A process stream value (a `const` alias widened to `unknown`
    // included) is the stream object; the stream model always answers its
    // unconditional methods. Both probes fold without reading the stream.
    {
      let operand = a.expression;
      while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
      if (
        ts.isPropertyAccessExpression(operand) &&
        !operand.questionDotToken &&
        ts.isIdentifier(operand.name)
      ) {
        const member = processStreamMemberOf(lowerer, operand.expression);
        if (member !== null && processStreamHasMethod(member, operand.name.text)) {
          return { kind: "boolLit", value: (b.text === "function") !== negated, type: BOOL, loc };
        }
      }
      if (processStreamMemberOf(lowerer, operand) !== null)
        return { kind: "boolLit", value: (b.text === "object") !== negated, type: BOOL, loc };
    }
    // A Node value whose kind the pinned-Node census fixes (`typeof
    // performance === "object"`, `typeof crypto`, `typeof
    // performance.now === "function"`): typeof needs no value, and the
    // dyn test below would read the operand — the held object a program
    // that only tests the name never needs, whose members native code
    // answers as placeholders (an environment-dependent export test like
    // scheduler's reads only the name). Node's answer is the census's,
    // unless the program replaces the global object's member
    // (`globalThis.performance = …`), where a read follows the write.
    if (isJsSourceFile(ts.getSourceFileOfNode(a))) {
      let operand = a.expression;
      while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
      const direct = stdlibGlobalNameOf(lowerer, operand);
      const receiver =
        ts.isPropertyAccessExpression(operand) && !operand.questionDotToken
          ? stdlibGlobalNameOf(lowerer, operand.expression)
          : null;
      const globalName = direct !== null && direct !== "globalThis" ? direct : receiver;
      // A MEMBER is the census's answer only for a Node global OBJECT the
      // runtime provides (performance, process, console, crypto, navigator).
      // An ECMAScript builtin class's member is NOT: the census describes the
      // pinned Node release, and the native runtime has no
      // `ArrayBuffer.prototype` value at all, so `typeof ArrayBuffer.prototype
      // === "object"` must keep answering "undefined" as the runtime does —
      // folding it true would make the feature test that follows
      // (`typeof ArrayBuffer.prototype.resize === "function"`) evaluate a
      // member of an object the program does not have.
      const memberRead = ts.isPropertyAccessExpression(operand) && !operand.questionDotToken;
      let nodeObjectMember = true;
      if (memberRead && ts.isPropertyAccessExpression(operand)) {
        const object = nodeGlobalObjectOf(lowerer, operand.expression);
        const kind = object === null ? null : nodeGlobalKind(object);
        nodeObjectMember = kind !== null && kind.kind === "value" && kind.type === "object";
      }
      if (
        nodeObjectMember &&
        (globalName === null || !programMayWriteGlobalName(lowerer, globalName, operand))
      ) {
        const answer = nodeValueTypeof(lowerer, a.expression);
        if (answer !== null)
          return { kind: "boolLit", value: (answer === b.text) !== negated, type: BOOL, loc };
      }
    }
    const declared = lowerer.mapTypeOf(lowerer.typeOf(a.expression));
    // `typeof undeclared === "..."` in a JavaScript source is a runtime
    // question only when the program can have created the global object's
    // own property of that name (`globalThis.X = ...`, in this module or
    // another): Node's answer follows the write, so a folded constant would
    // pick the wrong branch of a feature-detection guard. lowerTypeofExpr
    // answers through the global object without reading the name (an absent
    // one answers "undefined" instead of throwing), so compare that value.
    // A name the program never writes on the global object is absent at
    // every point, and the comparison stays the constant.
    // A name only a library of the project's `lib` declares in a TypeScript
    // source cannot be written that way either: Node answers "undefined"
    // without ever reading it — the test is that constant's comparison,
    // never a read (a read throws).
    {
      let operand = a.expression;
      while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
      if (
        ts.isIdentifier(operand) &&
        lowerer.resolveValueSymbol(operand) === null &&
        !isUnresolvedCjsExports(lowerer, operand)
      ) {
        if (
          isJsSourceFile(ts.getSourceFileOfNode(operand)) &&
          programMayWriteGlobalName(lowerer, operand.text, operand)
        )
          return {
            kind: "strEq",
            negated,
            left: lowerTypeofExpr(lowerer, a, loc),
            right: { kind: "strLit", value: b.text, type: STRING, loc },
            type: BOOL,
            loc,
          };
        if (
          isJsSourceFile(ts.getSourceFileOfNode(operand)) ||
          lowerer.projectLibraryNameAt(operand)
        )
          return {
            kind: "boolLit",
            // The same answer the value form gives for this name (Node's
            // inherited member, or "undefined"), never a read.
            value: (b.text === (staticTypeofAnswer(lowerer, operand) ?? "undefined")) !== negated,
            type: BOOL,
            loc,
          };
      }
      // A global binding the program declares and TypeScript erases, when
      // the program may have written the name on the global object: compare
      // the non-throwing `typeof` value (an absent property answers
      // "undefined"), never the binding. A read of the binding is Node's
      // ReferenceError before the program installs the property, and the
      // comparison must answer, not throw.
      if (
        ts.isIdentifier(operand) &&
        erasedGlobalBindingOf(lowerer, operand) &&
        programMayWriteGlobalName(lowerer, operand.text, operand)
      )
        return {
          kind: "strEq",
          negated,
          left: lowerTypeofExpr(lowerer, a, loc),
          right: { kind: "strLit", value: b.text, type: STRING, loc },
          type: BOOL,
          loc,
        };
      // `typeof localStorage === "undefined"`: a global the declarations
      // type and Node 24 does not define, or a CommonJS binding in an ES
      // module. Node answers "undefined" without reading it, and a read
      // throws ReferenceError (lowerTypeofExpr folds the bare `typeof` the
      // same way). A name the program installs on the global object is
      // read from it instead: `typeof` follows the write, as in Node.
      if (
        commonJsBindingInEsModule(lowerer, operand) ||
        (ts.isIdentifier(operand) &&
          isNodeUndefinedGlobalRoot(
            lowerer,
            operand,
            lowerer.checker.getSymbolAtLocation(operand),
          )) ||
        (ts.isPropertyAccessExpression(operand) &&
          !operand.questionDotToken &&
          stdlibGlobalNameOf(lowerer, operand.expression) === "globalThis" &&
          (COMMONJS_MODULE_BINDINGS.has(stdlibGlobalNameOf(lowerer, operand) ?? "") ||
            nodeUndefinedGlobalProperty(lowerer, operand)) &&
          !programMayWriteGlobalName(lowerer, stdlibGlobalNameOf(lowerer, operand) ?? "", operand))
      )
        return {
          kind: "boolLit",
          value: (b.text === "undefined") !== negated,
          type: BOOL,
          loc,
        };
    }
    let value: IrExpr;
    if (declared?.kind === "dyn") {
      value = lowerer.lowerExpr(a.expression);
      if (value.type.kind !== "dyn") continue; // defensive: an already-narrowed use
    } else if (lowerer.caughtLocalOf(a.expression)) {
      continue; // the caught lowering's territory (it ran first and declined)
    } else {
      // `typeof (value as T).field === "string"` — the raw-object
      // validation idiom (routes.ts's isValidRoute): the `as` is erasure
      // in JS, so the READ is the dyn KEYED read of the un-cast value —
      // a missing key answers undefined and the guard goes false,
      // Node-exact — never the checked cast (validating T here would
      // throw on exactly the values the guard exists to reject).
      let keyed: IrExpr | null = null;
      const pn = withoutParentheses(a.expression);
      if (ts.isPropertyAccessExpression(pn) && !pn.questionDotToken && ts.isIdentifier(pn.name)) {
        const recv = withoutParentheses(pn.expression);
        if (ts.isAsExpression(recv) || ts.isTypeAssertion(recv)) {
          const inner = withoutParentheses(recv.expression);
          const obj = tryLowerExpression(lowerer, inner);
          if (obj?.type.kind === "dyn") {
            keyed = {
              kind: "dynKeyGet",
              key: { kind: "strLit", value: pn.name.text, type: STRING, loc },
              value: obj,
              type: DYN,
              loc,
            };
          }
        }
      }
      if (keyed) {
        value = keyed;
      } else {
        // A narrowing residue of `unknown`: a `!== undefined` (or truthy)
        // guard ahead of the typeof test spells the operand `{}`/`{} |
        // null` — no useful static mapping, but the READ is still the dyn
        // value (`if (obj.name !== undefined) { if (typeof obj.name !==
        // "string") ... }`, the validateConfig idiom). Probe the lowering
        // and claim exactly the dyn results; anything else keeps its
        // sibling lowerings and fences untouched.
        const probed = tryLowerExpression(lowerer, a.expression);
        if (probed?.type.kind !== "dyn") continue;
        value = probed;
      }
    }
    if (
      b.text === "string" ||
      b.text === "number" ||
      b.text === "boolean" ||
      b.text === "undefined" ||
      b.text === "bigint" ||
      b.text === "symbol"
    ) {
      return {
        kind: "dynTest",
        test: b.text,
        ...(negated ? { negated: true as const } : {}),
        value,
        type: BOOL,
        loc,
      };
    }
    // `typeof v === "object"`: the dyn answers exactly (object, array,
    // bytes, and null kinds — JS's oldest wart preserved). tsc narrows
    // the branch to `object | null`; reads past the narrow take the
    // checked-cast path per site.
    if (b.text === "object") {
      return {
        kind: "dynTest",
        test: "object",
        ...(negated ? { negated: true as const } : {}),
        value,
        type: BOOL,
        loc,
      };
    }
    // `typeof v === "function"`: a REAL runtime test since the checked-dynamic tree's
    // function kind exists (boxed closures — the mustCall guard
    // `if (typeof fn !== 'function') throw` answers honestly).
    if (b.text === "function") {
      return {
        kind: "dynTest",
        test: "function",
        ...(negated ? { negated: true as const } : {}),
        value,
        type: BOOL,
        loc,
      };
    }
    // Native checked values do not yet carry symbols.
    if (b.text === "symbol") {
      return { kind: "boolLit", value: negated, type: BOOL, loc };
    }
    // A literal no `typeof` can answer ("unknown", "Object", …): not a kind
    // test at all. The ordinary comparison below lowers the runtime `typeof`
    // string against it (tsc narrows such a branch to never, so no read in it
    // needs the kind test), and the operand still evaluates exactly once.
    return null;
  }
  return null;
}

/** The `declare module "..."` body (or nested namespace body) a module
 * export's declaration sits directly in, or undefined. */
function builtinModuleExportParent(decl: ts.Node): ts.ModuleBlock | undefined {
  const parent = ts.isVariableDeclaration(decl) ? decl.parent?.parent?.parent : decl.parent;
  return parent !== undefined && ts.isModuleBlock(parent) ? parent : undefined;
}

/** A function, class or variable exported by a builtin module's body. */
function isBuiltinModuleValueDecl(decl: ts.Node): boolean {
  return (
    builtinModuleExportParent(decl) !== undefined &&
    (ts.isFunctionDeclaration(decl) ||
      ts.isClassDeclaration(decl) ||
      ts.isVariableDeclaration(decl))
  );
}
