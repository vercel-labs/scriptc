/* Engine-free CommonJS Module graph introspection. Module objects use the
 * process-lifetime f64-handle pattern (readline/diagnostics_channel): the
 * generated program defines immutable metadata once, while the runtime
 * registry tracks cache membership, parent/children, and loaded state as
 * require sites execute. */
import * as posix from "node:path/posix";
import * as win32 from "node:path/win32";
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import type { FileParts } from "./lower-modules.js";
import {
  isCjsExportsIdentifier,
  isCjsModuleExports,
  lowerCjsExportsObjectValue,
} from "./cjs-exports-object.js";
import { canonicalBuiltinModule, isCjsJsFile, isNodeEsmFile, locOf } from "../program.js";
import { isSourceValueBinding } from "../require-callee.js";
import { runtimePathForTarget } from "../runtime-resolve.js";
import {
  BOOL,
  DYN,
  F64,
  isUnitType,
  type IrExpr,
  type IrStmt,
  type IrType,
  type SrcLoc,
  NULL_T,
  STRING,
  UNDEFINED_T,
  VOID,
  arrayOf,
} from "../../ir/ir.js";
import { boolLit, nodeThrowExpr, numLit, strLit, varRef } from "../../ir/build.js";
import { withoutParenthesesTypeWrappers } from "../outer-expressions.js";
import { dynUndefinedExpr } from "../../ir/build.js";
import { noLoweringDiag } from "../../diagnostics/diagnostic.js";

const MODULE_FIELDS = new Set([
  "children",
  "filename",
  "id",
  "isPreloading",
  "loaded",
  "parent",
  "path",
  "paths",
  "require",
]);

function cjsGlobal(lowerer: Lowerer, node: ts.Expression, name: "module" | "require"): boolean {
  if (!ts.isIdentifier(node) || node.text !== name) return false;
  if (lowerer.isStdlibGlobal(node, name)) return true;
  const symbol = lowerer.checker.getSymbolAtLocation(node);
  const decls = symbol ? symbol.declarations : [];
  // Every binding form shadows the global, an import in any of its spellings
  // included (a default import's declaration is its ImportClause).
  const sourceShadow = decls.some(isSourceValueBinding);
  return !sourceShadow && !isNodeEsmFile(ts.getSourceFileOfNode(node), lowerer.program);
}

function graphSyntax(lowerer: Lowerer, sf: ts.SourceFile): boolean {
  let found = false;
  ts.walkPreorder(sf, (node) => {
    if (ts.isPropertyAccessExpression(node)) {
      if (
        cjsGlobal(lowerer, node.expression, "require") &&
        (node.name.text === "main" || node.name.text === "cache")
      ) {
        found = true;
        return "stop";
      }
      if (cjsGlobal(lowerer, node.expression, "module") && MODULE_FIELDS.has(node.name.text)) {
        found = true;
        return "stop";
      }
    }
    if (ts.isIdentifier(node) && cjsGlobal(lowerer, node, "module")) {
      const parent = node.parent;
      if (
        !ts.isPropertyAccessExpression(parent) ||
        parent.expression !== node ||
        (parent.name.text !== "exports" && MODULE_FIELDS.has(parent.name.text))
      ) {
        found = true;
        return "stop";
      }
    }
    return undefined;
  });
  return found;
}

export function prepareCjsModuleGraph(lowerer: Lowerer, parts: readonly FileParts[]): void {
  lowerer.cjsModuleGraphEnabled = parts.some(({ sf }) => graphSyntax(lowerer, sf));
  if (!lowerer.cjsModuleGraphEnabled) return;
  for (const { sf } of parts) {
    if (sf.isDeclarationFile || sf.fileName.endsWith(".json") || isNodeEsmFile(sf, lowerer.program))
      continue;
    // Zero stays reserved so every module handle is truthy like the object
    // it represents, even when a value reaches a generic boolean context.
    const id = lowerer.cjsModuleFiles.length + 1;
    lowerer.cjsModuleFiles.push(sf);
    lowerer.cjsModuleIdOf.set(sf, id);
  }
}

function moduleFileName(lowerer: Lowerer, sf: ts.SourceFile): string {
  return runtimePathForTarget(sf.fileName, lowerer.targetPlatform);
}

function nodeModulePaths(fileName: string, targetPlatform: string): string[] {
  const windows = targetPlatform === "win32";
  const paths: string[] = [];
  let dir = windows ? win32.dirname(fileName) : posix.dirname(fileName);
  for (;;) {
    const basename = windows ? win32.basename(dir) : posix.basename(dir);
    if (basename.toLowerCase() !== "node_modules") {
      paths.push(windows ? win32.join(dir, "node_modules") : posix.join(dir, "node_modules"));
    }
    const parent = windows ? win32.dirname(dir) : posix.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return paths;
}

export function cjsModuleRegistryPrelude(lowerer: Lowerer, loc: IrExpr["loc"]): IrStmt[] {
  if (!lowerer.cjsModuleGraphEnabled) return [];
  const body: IrStmt[] = [
    {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "module.registryInit",
        args: [numLit(lowerer.cjsModuleFiles.length + 1, loc)],
        type: VOID,
        loc,
      },
      loc,
    },
  ];
  for (const [index, sf] of lowerer.cjsModuleFiles.entries()) {
    const moduleId = index + 1;
    const filename = moduleFileName(lowerer, sf);
    const isMain = sf === lowerer.entry && !isNodeEsmFile(lowerer.entry, lowerer.program);
    const path =
      lowerer.targetPlatform === "win32" ? win32.dirname(filename) : posix.dirname(filename);
    const paths: IrExpr = {
      kind: "arrayLit",
      elems: nodeModulePaths(filename, lowerer.targetPlatform).map((value) => strLit(value, loc)),
      type: arrayOf(STRING),
      loc,
    };
    body.push({
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "module.define",
        args: [
          numLit(moduleId, loc),
          strLit(filename, loc),
          strLit(isMain ? "." : filename, loc),
          strLit(path, loc),
          paths,
          boolLit(isMain, loc),
        ],
        type: VOID,
        loc,
      },
      loc,
    });
  }
  return body;
}

export function cjsModuleRef(lowerer: Lowerer, node: ts.Node): IrExpr | null {
  const id = lowerer.cjsModuleIdOf.get(ts.getSourceFileOfNode(node));
  return id === undefined ? null : numLit(id, locOf(node));
}

/** True when `node` is the CommonJS `require` global (not shadowed by a
 * source binding, and not in an ES module). */
export function isCjsRequireGlobal(lowerer: Lowerer, node: ts.Expression): boolean {
  return cjsGlobal(lowerer, node, "require");
}

export function isCjsModuleGlobal(lowerer: Lowerer, node: ts.Expression): boolean {
  return cjsGlobal(lowerer, node, "module");
}

export function isNodeModuleValue(lowerer: Lowerer, node: ts.Expression): boolean {
  return isCjsModuleGlobal(lowerer, node) || nodeModuleType(lowerer, node);
}

/** Whether `node`'s value is a CommonJS module object (or one or
 * undefined/null: `require.main`, `module.parent`), by its type: the
 * `Module` class the standard library declares, which is a number handle in
 * typed storage. A number-typed node answers false on the type flags. */
export function isNodeModuleHandle(lowerer: Lowerer, node: ts.Node): boolean {
  return isNodeModuleType(
    lowerer,
    lowerer.checker.getNonNullableType(lowerer.checker.getTypeAtLocation(node)),
  );
}

/** Whether `type` is the `Module` class the standard library declares. */
export function isNodeModuleType(lowerer: Lowerer, type: ts.Type): boolean {
  if ((type.flags & ts.TypeFlags.Object) === 0) return false;
  const symbol = type.getSymbol();
  return (
    symbol !== undefined &&
    (ts.symbolName(symbol) === "Module" || ts.symbolName(symbol) === "ScriptcModule") &&
    symbol.declarations.some((decl) => lowerer.isStdlibFile(ts.getSourceFileOfNode(decl)))
  );
}

export function isRequireCacheExpr(lowerer: Lowerer, node: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== "cache") return false;
  return cjsGlobal(lowerer, node.expression, "require");
}

/** `require.main`, `module.parent`, and `module.parent.parent`: a property
 * path the module registry answers, even in a JS file whose implicit
 * `module.exports` assignment leaves `module` typed as `any`. */
/** Whether the program has a CommonJS entry module — Node's require.main.
 * An ES-module entry has no CommonJS main, so `require.main` is undefined
 * there even inside the CommonJS modules it imports. */
function requireMainPresent(lowerer: Lowerer): boolean {
  return !isNodeEsmFile(lowerer.entry, lowerer.program);
}

function isRequireMainExpr(lowerer: Lowerer, node: ts.Expression): boolean {
  const value = withoutParenthesesTypeWrappers(node);
  if (ts.isPropertyAccessExpression(value) && !value.questionDotToken && value.name.text === "main")
    return cjsGlobal(lowerer, withoutParenthesesTypeWrappers(value.expression), "require");
  return false;
}

/** `typeof <module value>` for the two spellings whose value the entry kind
 * decides: `require.main` (parenthesized or not) and a const bound from it.
 * A CommonJS entry always has a main module ("object"); an ES-module entry
 * has none, so the value is undefined ("undefined"). Null for every other
 * operand. */
export function lowerModuleValueTypeof(lowerer: Lowerer, node: ts.Expression): IrExpr | null {
  const loc = locOf(node);
  const answer = (): IrExpr => strLit(requireMainPresent(lowerer) ? "object" : "undefined", loc);
  if (isRequireMainExpr(lowerer, node)) return answer();
  const value = withoutParenthesesTypeWrappers(node);
  if (!ts.isIdentifier(value)) return null;
  const symbol = lowerer.checker.getSymbolAtLocation(value);
  const decl = symbol?.valueDeclaration;
  if (
    decl === undefined ||
    !ts.isVariableDeclaration(decl) ||
    decl.initializer === undefined ||
    !ts.isVariableDeclarationList(decl.parent) ||
    (decl.parent.flags & ts.NodeFlags.Const) === 0
  )
    return null;
  return isRequireMainExpr(lowerer, decl.initializer) ? answer() : null;
}

function moduleObjectExpression(lowerer: Lowerer, node: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return false;
  if (node.name.text === "main" && cjsGlobal(lowerer, node.expression, "require"))
    return requireMainPresent(lowerer);
  if (node.name.text !== "parent") return false;
  return (
    isCjsModuleGlobal(lowerer, node.expression) || moduleObjectExpression(lowerer, node.expression)
  );
}

function nodeModuleType(lowerer: Lowerer, node: ts.Expression): boolean {
  // `require.main` in an ES-module-entry program is undefined, so its
  // declared module arm must not make `typeof` answer "object".
  if (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === "main" &&
    !node.questionDotToken &&
    cjsGlobal(lowerer, node.expression, "require") &&
    !requireMainPresent(lowerer)
  )
    return false;
  if (isRequireMainExpr(lowerer, node)) return requireMainPresent(lowerer);
  if (moduleObjectExpression(lowerer, node)) return true;
  const type = lowerer.typeOf(node);
  // `require.main` and `module.parent` are typed `ScriptcModule |
  // undefined`; the module arm is what the value is when it is present, so
  // the union answers through it (the member lowering narrows the arm).
  if (type.isUnionType()) {
    return ts
      .constituentTypes(type)
      .some(
        (arm) =>
          (arm.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void)) === 0 &&
          nodeModuleTypeOf(lowerer, arm),
      );
  }
  return nodeModuleTypeOf(lowerer, type);
}

function nodeModuleTypeOf(lowerer: Lowerer, type: ts.Type): boolean {
  const mapped = lowerer.mapTypeOf(type);
  const symbol = type.getSymbol();
  if (
    symbol &&
    (ts.symbolName(symbol) === "Module" || ts.symbolName(symbol) === "ScriptcModule") &&
    symbol.declarations.some((decl) => lowerer.isStdlibFile(ts.getSourceFileOfNode(decl)))
  ) {
    return true;
  }
  const property = lowerer.checker.getPropertyOfType(type, "filename");
  const declaredByModule =
    property &&
    property.declarations.some((decl) => {
      for (let parent: ts.Node | undefined = decl.parent; parent; parent = parent.parent) {
        if (
          (ts.isInterfaceDeclaration(parent) || ts.isClassDeclaration(parent)) &&
          parent.name &&
          (parent.name.text === "ScriptcModule" || parent.name.text === "Module") &&
          lowerer.isStdlibFile(ts.getSourceFileOfNode(parent))
        ) {
          return true;
        }
      }
      return false;
    });
  if (declaredByModule) return true;
  if (mapped?.kind !== "f64") return false;
  const rendered = lowerer.checker.typeToString(type);
  return rendered === "ScriptcModule" || rendered === "NodeModule" || rendered === "NodeJS.Module";
}

/** `module.exports` used only for its truthiness (the UMD test `typeof
 * module !== "undefined" && module.exports`): the exports object starts as
 * a fresh object, so it stays truthy unless the module replaces it with a
 * value that can be falsy. True when every `module.exports = value` in the
 * file assigns an object or function. */
function moduleExportsAlwaysTruthy(lowerer: Lowerer, expr: ts.PropertyAccessExpression): boolean {
  if (!truthinessOnly(expr)) return false;
  const sf = ts.getSourceFileOfNode(expr);
  if (isNodeEsmFile(sf, lowerer.program)) return false;
  let truthy = true;
  ts.walkPreorder(sf, (node) => {
    if (
      !ts.isBinaryExpression(node) ||
      node.operatorToken.kind < ts.SyntaxKind.FirstAssignment ||
      node.operatorToken.kind > ts.SyntaxKind.LastAssignment
    )
      return undefined;
    let target = node.left;
    while (ts.isParenthesizedExpression(target)) target = target.expression;
    if (
      !ts.isPropertyAccessExpression(target) ||
      target.name.text !== "exports" ||
      !isCjsModuleGlobal(lowerer, target.expression)
    )
      return undefined;
    const type = lowerer.typeOf(node.right);
    const objectLike = (t: ts.Type): boolean =>
      t.isUnionType()
        ? ts.constituentTypes(t).every(objectLike)
        : (t.flags & ts.TypeFlags.Object) !== 0 || (t.flags & ts.TypeFlags.NonPrimitive) !== 0;
    if (node.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !objectLike(type)) {
      truthy = false;
      return "stop";
    }
    return undefined;
  });
  return truthy;
}

/** Whether only the truthiness of `node` can be observed: a condition, a
 * `!` operand, or a `&&`/`||` operand of an expression that is itself used
 * only for its truthiness. */
function truthinessOnly(node: ts.Expression): boolean {
  let child: ts.Node = node;
  for (let parent = node.parent; ; child = parent, parent = parent.parent) {
    if (ts.isParenthesizedExpression(parent)) continue;
    if (ts.isPrefixUnaryExpression(parent))
      return parent.operator === ts.SyntaxKind.ExclamationToken;
    if (
      ts.isBinaryExpression(parent) &&
      (parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        parent.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    )
      continue;
    if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent))
      return parent.expression === child;
    if (ts.isForStatement(parent)) return parent.condition === child;
    if (ts.isConditionalExpression(parent)) return parent.condition === child;
    return false;
  }
}

/** `this` at the top level of a CommonJS module (directly, or inside
 * arrow functions there): Node calls the module wrapper with `this` bound
 * to the module's original exports object. */
export function isCjsTopLevelThis(lowerer: Lowerer, node: ts.Node): boolean {
  if (node.kind !== ts.SyntaxKind.ThisKeyword) return false;
  for (let p: ts.Node | undefined = node.parent; p && !ts.isSourceFile(p); p = p.parent) {
    if (ts.isArrowFunction(p)) continue;
    if (
      ts.isFunctionLike(p) ||
      ts.isClassDeclaration(p) ||
      ts.isClassExpression(p) ||
      ts.isClassStaticBlockDeclaration(p)
    )
      return false;
  }
  return isCjsJsFile(ts.getSourceFileOfNode(node), lowerer.program);
}

export function usesCjsTopLevelThis(lowerer: Lowerer, sf: ts.SourceFile): boolean {
  if (!isCjsJsFile(sf, lowerer.program)) return false;
  let found = false;
  ts.walkPreorder(sf, (node) => {
    if (
      node !== sf &&
      !ts.isArrowFunction(node) &&
      (ts.isFunctionLike(node) ||
        ts.isClassDeclaration(node) ||
        ts.isClassExpression(node) ||
        ts.isClassStaticBlockDeclaration(node))
    )
      return "skip";
    if (node.kind === ts.SyntaxKind.ThisKeyword) {
      found = true;
      return "stop";
    }
    return undefined;
  });
  return found;
}

/** The value of top-level `this` in a CommonJS module: the module's own
 * object standing for its original exports, created when the module starts
 * (lowerFileInit). Exports themselves are the static export table, so a
 * property access through `this` would read or write an object no requirer
 * sees; it keeps a named refusal instead. Typeof, truthiness, identity and
 * passing the value along (the UMD wrapper `(function (root) { ... })(this)`)
 * behave as in Node. */
export function lowerCjsTopLevelThis(lowerer: Lowerer, expr: ts.Expression): IrExpr | null {
  if (!isCjsTopLevelThis(lowerer, expr)) return null;
  const global = lowerer.cjsExportsThis.get(ts.getSourceFileOfNode(expr));
  if (!global) return null;
  let receiver: ts.Node = expr;
  while (ts.isParenthesizedExpression(receiver.parent)) receiver = receiver.parent;
  const access = receiver.parent;
  if (
    (ts.isPropertyAccessExpression(access) || ts.isElementAccessExpression(access)) &&
    access.expression === receiver
  ) {
    lowerer.unsupported(
      "SC1090",
      access,
      "property access through top-level 'this' in a CommonJS module (it is module.exports; spell exports.<name>)",
    );
  }
  return varRef(global.id, DYN, locOf(expr));
}

/** The declared type of the module member `node` names, which the checker
 * keeps even where the site type is `any` (a JS file that assigns
 * `module.exports`). */
function declaredModuleMemberType(
  lowerer: Lowerer,
  node: ts.Expression,
): IrType | null | undefined {
  if (!ts.isPropertyAccessExpression(node)) return undefined;
  const symbol = lowerer.checker.getSymbolAtLocation(node.name);
  if (!symbol) return undefined;
  const type = lowerer.checker.getTypeOfSymbolAtLocation(symbol, node);
  return type ? lowerer.mapTypeOf(type) : undefined;
}

function optionalModule(
  lowerer: Lowerer,
  node: ts.Expression,
  raw: IrExpr,
  absent: "undefined" | "parent",
): IrExpr {
  let target = lowerer.irTypeOf(node);
  if (target.kind !== "union") {
    // `module.exports = ...` in a JavaScript file leaves `module` typed as
    // any while the ambient declaration still says the member is nullable;
    // the union is what the value is, and the fields it serves need it.
    const declared = declaredModuleMemberType(lowerer, node);
    if (declared != null && declared.kind === "union") target = declared;
  }
  if (target.kind !== "union") return raw;
  const loc = locOf(node);
  const slot = lowerer.declareHiddenLocal("%module", F64);
  const ref = (): IrExpr => varRef(slot.id, F64, loc);
  const moduleValue = lowerer.coerceInto(node, ref(), target);
  const undefinedValue = lowerer.coerceInto(
    node,
    { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
    target,
  );
  const missing =
    absent === "undefined"
      ? undefinedValue
      : {
          kind: "ternary" as const,
          cond: {
            kind: "bin" as const,
            op: "===" as const,
            left: ref(),
            right: numLit(-1, loc),
            type: BOOL,
            loc,
          },
          then: lowerer.coerceInto(
            node,
            { kind: "unitLit", unit: "null", type: NULL_T, loc },
            target,
          ),
          else_: undefinedValue,
          type: target,
          loc,
        };
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: slot.id, init: raw, loc }],
    result: {
      kind: "ternary",
      cond: { kind: "bin", op: ">=", left: ref(), right: numLit(0, loc), type: BOOL, loc },
      then: moduleValue,
      else_: missing,
      type: target,
      loc,
    },
    type: target,
    loc,
  };
}

export function lowerRequireMainProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (
    expr.questionDotToken ||
    expr.name.text !== "main" ||
    !cjsGlobal(lowerer, expr.expression, "require")
  )
    return null;
  const entryId = lowerer.cjsModuleIdOf.get(lowerer.entry);
  const loc = locOf(expr);
  // JavaScript types `require.main` as `any`: Node's Module object, the same
  // one `module.children[i]` answers, so identity comparisons hold.
  if (isAnyTyped(lowerer, expr) || isCjsJsFile(ts.getSourceFileOfNode(expr), lowerer.program)) {
    if (entryId === undefined) return dynUndefined(loc);
    return {
      kind: "libCall",
      fn: "module.dynObject",
      args: [numLit(entryId, loc)],
      type: DYN,
      loc,
    };
  }
  const raw = entryId === undefined ? numLit(-1, loc) : numLit(entryId, loc);
  return lowerer.maybeNarrow(optionalModule(lowerer, expr, raw, "undefined"), expr);
}

/** Whether the use of the CommonJS `module` identifier `expr` keeps the
 * module object where its type is known: a member or element read, a
 * comparison, `typeof`, a truthiness test, or a position that hands the
 * value on with its type (an initializer, an assignment, a return, a
 * literal's element, a logical or conditional operand, an argument for a
 * parameter typed as the module). The value is a number handle there. Any
 * other use (an argument for an untyped parameter, a string conversion, a
 * template, an operator, `in`, a spread) would read that number where Node
 * reads the object. A typed position that later hands the value to an
 * untyped one is refused there (Lowerer.coerceIntoSlot). */
function keepsModuleTyped(lowerer: Lowerer, expr: ts.Identifier): boolean {
  let node: ts.Node = expr;
  for (;;) {
    const parent = node.parent;
    if (parent === undefined) return true;
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isTypeAssertion(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isSatisfiesExpression(parent)
    ) {
      node = parent;
      continue;
    }
    if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent))
      return parent.expression === node;
    if (ts.isBinaryExpression(parent)) {
      switch (parent.operatorToken.kind) {
        case ts.SyntaxKind.EqualsEqualsEqualsToken:
        case ts.SyntaxKind.ExclamationEqualsEqualsToken:
        case ts.SyntaxKind.EqualsEqualsToken:
        case ts.SyntaxKind.ExclamationEqualsToken:
        case ts.SyntaxKind.AmpersandAmpersandToken:
        case ts.SyntaxKind.BarBarToken:
        case ts.SyntaxKind.QuestionQuestionToken:
        case ts.SyntaxKind.CommaToken:
          return true;
        case ts.SyntaxKind.EqualsToken:
          return parent.right === node;
        default:
          return false;
      }
    }
    if (ts.isPrefixUnaryExpression(parent))
      return parent.operator === ts.SyntaxKind.ExclamationToken;
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
      if (parent.expression === node) return true;
      const contextual = lowerer.checker.getContextualType(node as ts.Expression);
      return (
        contextual !== undefined &&
        isNodeModuleType(lowerer, lowerer.checker.getNonNullableType(contextual))
      );
    }
    return (
      ts.isTypeOfExpression(parent) ||
      ts.isVoidExpression(parent) ||
      ts.isConditionalExpression(parent) ||
      ts.isIfStatement(parent) ||
      ts.isWhileStatement(parent) ||
      ts.isDoStatement(parent) ||
      ts.isForStatement(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isReturnStatement(parent) ||
      ts.isArrowFunction(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isShorthandPropertyAssignment(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isExpressionStatement(parent)
    );
  }
}

/** The refusal of the CommonJS module object in an untyped position. */
export function untypedModuleValueFence(lowerer: Lowerer, node: ts.Node): never {
  lowerer.unsupported(
    "SC1090",
    node,
    "the CommonJS 'module' object as a value in an untyped position (its members, typeof, and comparisons such as require.main === module lower; an untyped use would see a number where Node has the object)",
  );
}

export function lowerNodeModuleIdentifier(lowerer: Lowerer, expr: ts.Identifier): IrExpr | null {
  if (!isCjsModuleGlobal(lowerer, expr)) return null;
  const ref = cjsModuleRef(lowerer, expr);
  if (ref) {
    // In JavaScript the identifier is itself a value (`child.parent ===
    // module`, `module === require.main`), and Node compares objects: answer
    // the checked-dynamic view of this module, the same object its children
    // and `require.main` answer.
    if (
      (isAnyTyped(lowerer, expr) || isCjsJsFile(ts.getSourceFileOfNode(expr), lowerer.program)) &&
      ref.type.kind === "f64"
    ) {
      return { kind: "libCall", fn: "module.dynObject", args: [ref], type: DYN, loc: locOf(expr) };
    }
    if (!keepsModuleTyped(lowerer, expr)) untypedModuleValueFence(lowerer, expr);
    return ref;
  }
  if (isCjsJsFile(ts.getSourceFileOfNode(expr), lowerer.program)) {
    lowerer.unsupported(
      "SC1090",
      expr,
      "the CommonJS 'module' object in this position (module.exports members, the whole module.exports in comparisons, and the module metadata fields lower)",
    );
  }
  lowerer.unsupported("SC1090", expr, "the CommonJS 'module' object in an ES module");
}

/** The single non-unit arm of a module-valued union (`require.main`,
 * `module.parent`), or the type itself when it is not such a union. */
function moduleArmOf(lowerer: Lowerer, type: IrType): IrType {
  if (type.kind !== "union") return type;
  const arms = lowerer.unions.get(type.unionId)?.arms.filter((arm) => !isUnitType(arm)) ?? [];
  return arms.length === 1 ? arms[0]! : type;
}

/** Whether the checker gives this expression `any` (an untyped JavaScript
 * position, where Node's object itself is the value). */
function isAnyTyped(lowerer: Lowerer, node: ts.Expression): boolean {
  return (lowerer.typeOf(node).flags & ts.TypeFlags.Any) !== 0;
}

/** The checked-dynamic undefined value, for a branch of a dynamic ternary. */
function dynUndefined(loc: SrcLoc): IrExpr {
  return { kind: "dynFrom", value: unitUndefined(loc), type: DYN, loc };
}

function unitUndefined(loc: SrcLoc): IrExpr {
  return { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc };
}

export function lowerNodeModuleProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  const direct = isCjsModuleGlobal(lowerer, expr.expression);
  if (!direct && !nodeModuleType(lowerer, expr.expression)) return null;
  if (expr.questionDotToken) return null;
  const member = expr.name.text;
  if (member === "exports" && direct) {
    // A module whose whole export a run-time write chooses: the read is the
    // checked-dynamic slot that write filled (an empty object before it).
    const slot = lowerer.cjsRuntimeWholeExportValueSlotOf(ts.getSourceFileOfNode(expr));
    if (slot !== null && !moduleExportsAlwaysTruthy(lowerer, expr))
      return { kind: "varRef", localId: slot.id, type: DYN, loc: locOf(expr) };
  }
  if (member === "exports" && direct && moduleExportsAlwaysTruthy(lowerer, expr))
    return boolLit(true, locOf(expr));
  if (member === "exports" && direct) {
    const value = lowerCjsExportsObjectValue(lowerer, expr);
    if (value) return value;
  }
  if (member === "exports" || member === "require") return null;
  let moduleRef = direct
    ? cjsModuleRef(lowerer, expr.expression)
    : lowerer.lowerExpr(expr.expression);
  // A binding that holds a module view in checked-dynamic storage reads as
  // the view itself: the checker's handle type must not narrow the read back
  // to a number before the member is chosen.
  if (moduleRef && moduleRef.kind === "dynCheck" && moduleRef.value.type.kind === "dyn")
    moduleRef = moduleRef.value;
  if (moduleRef?.type.kind === "union") {
    // `module.parent` is `ScriptcModule | null | undefined`; the module arm
    // is the only non-unit arm, and it is the one every field read wants.
    const present = moduleArmOf(lowerer, moduleRef.type);
    const helper =
      present.kind === "f64"
        ? lowerer.narrowedArmHelper(moduleRef.type.unionId, present, locOf(expr.expression))
        : null;
    if (helper) {
      moduleRef = {
        kind: "call",
        callee: helper,
        args: [moduleRef],
        type: F64,
        loc: locOf(expr.expression),
      };
    }
  }
  if (moduleRef && moduleRef.type.kind === "dyn") {
    // A JavaScript binding holds the checked-dynamic Module object (an alias
    // of `module`, `require.main` or `module.children[i]`), so its members
    // read from that object.
    const memberLoc = locOf(expr);
    return {
      kind: "dynKeyGet",
      value: moduleRef,
      key: strLit(member, memberLoc),
      type: DYN,
      loc: memberLoc,
    };
  }
  if (!moduleRef || moduleRef.type.kind !== "f64") return null;
  const loc = locOf(expr);
  // `exports` read off ANOTHER module's handle is that module's own exports
  // object — what Node's Module view answers — so it lowers to the
  // checked-dynamic value the registry holds, not to a static exports table.
  // `require.cache[file].exports` and the module's own `module.exports`
  // therefore name one object.
  if (!direct && member === "exports") {
    return {
      kind: "dynKeyGet",
      value: { kind: "libCall", fn: "module.dynObject", args: [moduleRef], type: DYN, loc },
      key: strLit("exports", loc),
      type: DYN,
      loc,
    };
  }
  const call = (
    fn:
      | "module.filename"
      | "module.id"
      | "module.path"
      | "module.paths"
      | "module.children"
      | "module.parent"
      | "module.loaded",
    type: IrType,
  ): IrExpr => ({ kind: "libCall", fn, args: [moduleRef], type, loc });
  switch (member) {
    case "filename":
      return call("module.filename", STRING);
    case "id":
      return call("module.id", STRING);
    case "path":
      return call("module.path", STRING);
    case "paths":
      return call("module.paths", arrayOf(STRING));
    case "children":
      // JavaScript reads the CommonJS `module` global as `{ exports }`, so
      // the member is `any`: Node's array of Module objects as checked
      // values, where `children[i].id` and identity comparisons answer what
      // Node answers (the static handle array is for typed programs).
      return isAnyTyped(lowerer, expr) || isCjsJsFile(ts.getSourceFileOfNode(expr), lowerer.program)
        ? { kind: "libCall", fn: "module.dynChildren", args: [moduleRef], type: DYN, loc }
        : call("module.children", arrayOf(F64));
    case "loaded":
      return call("module.loaded", BOOL);
    case "isPreloading":
      return boolLit(false, loc);
    case "parent": {
      if (isAnyTyped(lowerer, expr) || isCjsJsFile(ts.getSourceFileOfNode(expr), lowerer.program)) {
        // The runtime keeps Node's two absent cases apart: the entry is
        // `null` and a module with no CommonJS parent is `undefined`.
        return { kind: "libCall", fn: "module.dynParent", args: [moduleRef], type: DYN, loc };
      }
      return lowerer.maybeNarrow(
        optionalModule(lowerer, expr, call("module.parent", F64), "parent"),
        expr,
      );
    }
    default:
      lowerer.noLowering(
        `module.${member}`,
        expr,
        "the static CommonJS module surface is id, filename, path, paths, loaded, isPreloading, parent, children, exports, and require",
      );
  }
}

/** `require.extensions`: Node's loader table (node:module's
 * Module._extensions), one shared null-prototype object whose three
 * handlers are function values that refuse when called — a compiled
 * program loads no module at run time. */
export function lowerRequireExtensionsProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken || expr.name.text !== "extensions") return null;
  if (!isCjsRequireGlobal(lowerer, expr.expression)) return null;
  return { kind: "libCall", fn: "module.extensions", args: [], type: DYN, loc: locOf(expr) };
}

/** `typeof module.parent`: null (the CommonJS entry) and a module (a module
 * required by CommonJS) both answer "object"; a module loaded by an ES-module
 * entry has no CommonJS parent and answers "undefined". The registry's
 * absent marker (-2) is the only one that renders "undefined". */
export function lowerModuleParentTypeof(lowerer: Lowerer, node: ts.Expression): IrExpr | null {
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return null;
  if (node.name.text !== "parent" || !isCjsModuleGlobal(lowerer, node.expression)) return null;
  const id = cjsModuleRef(lowerer, node.expression);
  if (!id) return null;
  const loc = locOf(node);
  return {
    kind: "ternary",
    cond: {
      kind: "bin",
      op: "===",
      left: { kind: "libCall", fn: "module.parent", args: [id], type: F64, loc },
      right: numLit(-2, loc),
      type: BOOL,
      loc,
    },
    then: { kind: "strLit", value: "undefined", type: STRING, loc },
    else_: { kind: "strLit", value: "object", type: STRING, loc },
    type: STRING,
    loc,
  };
}

/** The module handle a require.cache read names: `module.cacheGet` answers
 * the record's id, or -1 for a filename the cache does not hold. */
function cacheViewHandleOf(lowerer: Lowerer, read: ts.ElementAccessExpression): IrExpr {
  const key = lowerer.coerceInto(
    read.argumentExpression,
    lowerer.lowerExpr(read.argumentExpression),
    STRING,
  );
  return { kind: "libCall", fn: "module.cacheGet", args: [key], type: F64, loc: locOf(read) };
}

/** The require.cache read `receiver` stands for: the read itself, or the
 * initializer of a binding that holds one. */
function cacheReadReceiverOf(
  lowerer: Lowerer,
  receiver: ts.Expression,
): ts.ElementAccessExpression | null {
  const direct = withoutParenthesesTypeWrappers(receiver);
  const isCacheRead = (e: ts.Expression): e is ts.ElementAccessExpression =>
    ts.isElementAccessExpression(e) &&
    !e.questionDotToken &&
    isRequireCacheExpr(lowerer, e.expression);
  if (isCacheRead(direct)) return direct;
  if (!ts.isIdentifier(direct)) return null;
  let symbol = lowerer.checker.getSymbolAtLocation(direct);
  if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0)
    symbol = lowerer.checker.getAliasedSymbol(symbol);
  const decl = symbol ? symbol.declarations[0] : undefined;
  if (decl === undefined || !ts.isVariableDeclaration(decl) || decl.initializer === undefined)
    return null;
  const init = withoutParenthesesTypeWrappers(decl.initializer);
  return isCacheRead(init) ? init : null;
}

/** `require.cache[file].member` — and the same read through a binding that
 * holds it: the Module view's live member, read from the registry, because
 * Node's view IS the module's own object. `exports` is therefore the module's
 * own exports object, the one its `module.exports` reads, so identity holds
 * across the two. Null off the shape. */
export function lowerModuleViewMember(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken) return null;
  // A private name is never a plain member read: it runs the declaring
  // class's brand check, which throws Node's TypeError for a value that is
  // not one of its instances.
  if (ts.isPrivateIdentifier(expr.name)) return null;
  const read = cacheReadReceiverOf(lowerer, expr.expression);
  if (read === null) return null;
  const loc = locOf(expr);
  // A binding already holds the module the cache key picked: read it, and do
  // not run the key expression again (its side effects happen once, and the
  // module it picked then is the one this read answers).
  const receiver = withoutParenthesesTypeWrappers(expr.expression);
  const handle = ts.isIdentifier(receiver)
    ? lowerer.coerceInto(receiver, lowerer.lowerExpr(receiver), F64)
    : cacheViewHandleOf(lowerer, read);
  return {
    kind: "dynKeyGet",
    value: {
      kind: "libCall",
      fn: "module.dynObjectOrAbsent",
      args: [handle],
      type: DYN,
      loc,
    },
    key: strLit(expr.name.text, loc),
    type: DYN,
    loc,
  };
}

export function lowerRequireCacheElement(
  lowerer: Lowerer,
  expr: ts.ElementAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken || !isRequireCacheExpr(lowerer, expr.expression)) return null;
  const key = lowerer.lowerExpr(expr.argumentExpression);
  if (key.type.kind !== "string") {
    lowerer.noLowering("require.cache lookup with a non-string key", expr.argumentExpression);
  }
  const raw: IrExpr = {
    kind: "libCall",
    fn: "module.cacheGet",
    args: [key],
    type: F64,
    loc: locOf(expr),
  };
  return lowerer.maybeNarrow(optionalModule(lowerer, expr, raw, "undefined"), expr);
}

export function lowerRequireCacheHas(lowerer: Lowerer, expr: ts.BinaryExpression): IrExpr | null {
  if (
    expr.operatorToken.kind !== ts.SyntaxKind.InKeyword ||
    !isRequireCacheExpr(lowerer, expr.right)
  )
    return null;
  const key = lowerer.lowerExpr(expr.left);
  if (key.type.kind !== "string")
    lowerer.noLowering("require.cache membership with a non-string key", expr.left);
  return { kind: "libCall", fn: "module.cacheHas", args: [key], type: BOOL, loc: locOf(expr) };
}

export function lowerRequireCacheKeys(
  lowerer: Lowerer,
  call: ts.CallExpression,
  member: string,
): IrExpr | null {
  const argument = call.arguments.nodes[0];
  if (
    member !== "keys" ||
    call.arguments.nodes.length !== 1 ||
    argument === undefined ||
    !isRequireCacheExpr(lowerer, argument)
  )
    return null;
  return {
    kind: "libCall",
    fn: "module.cacheKeys",
    args: [],
    type: arrayOf(STRING),
    loc: locOf(call),
  };
}

function modulePropertyReceiver(lowerer: Lowerer, node: ts.Expression): boolean {
  return isNodeModuleValue(lowerer, node);
}

/** Where a node sits among statements: the position of the statement that
 * contains it and the list that statement belongs to (the source file, a
 * block, a module block or a case block). `ordered` says whether the list
 * gives textual execution order at all. Null when the node sits inside a
 * function or class body — a position that says nothing about when it runs. */
interface StatementSlot {
  parent: ts.Node;
  pos: number;
  ordered: boolean;
}

/** Whether `node` reaches `loop` through one of its header expressions
 * rather than through its body statement — the part that runs on every
 * pass. */
function isInLoopHeader(node: ts.Node, loop: ts.Node): boolean {
  let child: ts.Node = node;
  while (child.parent !== undefined && child.parent !== loop) child = child.parent;
  if (child.parent !== loop) return false;
  return !ts.isStatement(child) || ts.isVariableDeclarationList(child);
}

function statementSlotOf(node: ts.Node, sf: ts.SourceFile): StatementSlot | null {
  let cur: ts.Node = node;
  for (;;) {
    if (ts.isFunctionLike(cur)) return null;
    if (ts.isStatement(cur) && cur.parent !== undefined) {
      const parent = cur.parent;
      const list =
        parent === sf ||
        ts.isBlock(parent) ||
        ts.isModuleBlock(parent) ||
        ts.isCaseBlock(parent) ||
        ts.isCaseClause(parent) ||
        ts.isDefaultClause(parent);
      // A statement that can run MORE THAN ONCE — inside a loop body, in a
      // loop's own header (its test or update expression runs on every
      // pass, `for` heads included), or in a labeled statement a `continue`
      // can re-enter — has no single place in time: a write that follows it
      // in the text may already have run on an earlier pass, so its
      // position orders nothing.
      // A loop's own statement first runs at its position in the enclosing
      // list; only the code in its HEADER runs again on every pass (its test
      // and update expressions, a for-in/of head).
      const loop =
        ts.isForStatement(cur) ||
        ts.isForInStatement(cur) ||
        ts.isForOfStatement(cur) ||
        ts.isWhileStatement(cur) ||
        ts.isDoStatement(cur);
      let repeated = loop && isInLoopHeader(node, cur);
      for (let p: ts.Node | undefined = cur.parent; p !== undefined && p !== sf; p = p.parent) {
        if (
          ts.isForStatement(p) ||
          ts.isForInStatement(p) ||
          ts.isForOfStatement(p) ||
          ts.isWhileStatement(p) ||
          ts.isDoStatement(p) ||
          ts.isLabeledStatement(p)
        ) {
          repeated = true;
          break;
        }
        if (ts.isFunctionLike(p)) return null;
      }
      return { parent, pos: cur.pos, ordered: list && !repeated };
    }
    if (cur.parent === undefined || cur.parent === sf) {
      return ts.isStatement(cur) ? { parent: sf, pos: cur.pos, ordered: true } : null;
    }
    cur = cur.parent;
  }
}

function isModuleRequireTarget(lowerer: Lowerer, node: ts.Expression): boolean {
  const e = withoutParenthesesTypeWrappers(node);
  if (ts.isPropertyAccessExpression(e) && !e.questionDotToken && e.name.text === "require")
    return requireWriteMayTargetModule(lowerer, e.expression);
  if (ts.isElementAccessExpression(e) && !e.questionDotToken) {
    if (!requireWriteMayTargetModule(lowerer, e.expression)) return false;
    // `module[key] = f`: a computed key the analysis cannot decide may name
    // `require`, and the dispatch asks the effective member at run time.
    return keyMayBeRequire(lowerer, e.argumentExpression);
  }
  return false;
}

/** Every place a file writes the module object's own `require` member — by
 * name, a literal computed key, or `delete`. A write is either an ORDERED
 * statement (its slot's position is when it runs) or one inside a repeating
 * container (a loop or a labeled statement), where only the container's own
 * position says when it can first run; `null` region means the container
 * itself cannot be ordered. */
interface ModuleRequireWrites {
  slots: StatementSlot[];
  repeats: (StatementSlot | null)[];
  /** The module object (or an alias or parameter that may hold it) is handed
   * to code the analysis cannot follow: passed to a call, stored, spread,
   * compared. Any of those can install the member through a spelling no
   * census can enumerate, so every require site asks the effective member at
   * run time. */
  escaped: boolean;
  /** A `require` was installed on the Module PROTOTYPE (through
   * `Object.getPrototypeOf(module)`, `Module.prototype`, or a reflective
   * call): the prototype identity is unchanged, so every require site must
   * take the effective member. */
  prototypeInstall: boolean;
}

const moduleRequireWrites = new WeakMap<ts.SourceFile, ModuleRequireWrites>();

/** The outermost loop or labeled statement containing `node`, or null. */
function outermostRepeatingStatement(node: ts.Node, sf: ts.SourceFile): ts.Node | null {
  let outermost: ts.Node | null = null;
  for (let p: ts.Node | undefined = node; p !== undefined && p !== sf; p = p.parent) {
    if (
      ts.isForStatement(p) ||
      ts.isForInStatement(p) ||
      ts.isForOfStatement(p) ||
      ts.isWhileStatement(p) ||
      ts.isDoStatement(p) ||
      ts.isLabeledStatement(p)
    )
      outermost = p;
  }
  return outermost;
}

/** Whether `expr` denotes the SAME object as the CommonJS `module` global:
 * the global itself, a binding initialized from one, or a parameter of a
 * function the program calls with one. A prototype replacement through any
 * of those changes the member a require call delegates to. */
function denotesModuleObject(
  lowerer: Lowerer,
  expr: ts.Expression,
  seen: Set<ts.Symbol> = new Set(),
): boolean {
  const e = withoutParenthesesTypeWrappers(expr);
  if (isCjsModuleGlobal(lowerer, e)) return true;
  // `const a = cond ? module : other`: either arm may be the module.
  if (ts.isConditionalExpression(e))
    return (
      denotesModuleObject(lowerer, e.whenTrue, seen) ||
      denotesModuleObject(lowerer, e.whenFalse, new Set(seen))
    );
  if (!ts.isIdentifier(e)) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(e);
  if (symbol === undefined || seen.has(symbol)) return false;
  seen.add(symbol);
  const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
  if (decl === undefined || seen.size > 8) return false;
  // An ambient declaration (the standard library's `require`, `module`,
  // `console`) is not a program alias: its initializer, when it has one, is
  // library plumbing, not a value the module object reached.
  if (ts.getSourceFileOfNode(decl).isDeclarationFile) return false;
  if (ts.isVariableDeclaration(decl) && decl.initializer !== undefined)
    return denotesModuleObject(lowerer, decl.initializer, seen);
  if (!ts.isParameter(decl)) return false;
  const fn = decl.parent;
  if (fn === undefined || fn.parameters === undefined) return false;
  const index = fn.parameters.nodes.indexOf(decl);
  if (index < 0) return false;
  const name = ts.isFunctionDeclaration(fn) ? fn.name : undefined;
  if (name === undefined) return false;
  const fnSymbol = lowerer.checker.getSymbolAtLocation(name);
  if (fnSymbol === undefined) return false;
  const sf = ts.getSourceFileOfNode(fn);
  let passed = false;
  ts.walkPreorder(sf, (n) => {
    if (passed || !ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return undefined;
    if (lowerer.checker.getSymbolAtLocation(n.expression) !== fnSymbol) return undefined;
    const arg = n.arguments.nodes[index];
    if (arg !== undefined && denotesModuleObject(lowerer, arg, seen)) passed = true;
    return undefined;
  });
  return passed;
}

/** Whether a write to `<receiver>.require` may install the replacement on
 * the module object itself: the receiver denotes the module view (directly,
 * through a binding, or through a parameter a call hands it to), or its
 * type is one the compiler cannot exclude — an untyped JavaScript value or
 * a Module-typed alias. A write the census cannot attribute must still make
 * every later bare require ask the EFFECTIVE member, or a custom loader
 * installed on the view would be bypassed. */
function requireWriteMayTargetModule(lowerer: Lowerer, receiver: ts.Expression): boolean {
  // A member installed on the module's EXPORTS object is not module.require:
  // Node's require delegates to the module object's own/inherited `require`,
  // never to a property of what the module exports (`Object.defineProperty(
  // exports, key, …)` in a seal pass is the common shape).
  {
    const target = withoutParenthesesTypeWrappers(receiver);
    if (isCjsExportsIdentifier(lowerer, target) || isCjsModuleExports(lowerer, target))
      return false;
  }
  if (denotesModuleObject(lowerer, receiver)) return true;
  // A value the checker types as something that is neither the Module class
  // nor untyped cannot be the module object: the `require` function itself,
  // an ordinary object, a primitive. Without this every identifier in an
  // untyped file would count as a possible escape.
  const mayBeModuleType = (type: ts.Type): boolean => {
    if ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return true;
    // The `object` type is a supertype of the Module class: a JSDoc
    // `@type {object}` alias of require.main still holds the live module
    // view, so a policy installed through it must be recorded.
    if ((type.flags & ts.TypeFlags.NonPrimitive) !== 0) return true;
    // A generic identity (`@template T` / `<T>(x: T) => T`) hands the
    // module back as an unresolved type parameter.
    if ((type.flags & ts.TypeFlags.TypeParameter) !== 0) return true;
    if (type.isUnionType() || type.isIntersectionType())
      return ts.constituentTypes(type).some(mayBeModuleType);
    if (isNodeModuleType(lowerer, type)) return true;
    // The node:module NAMESPACE type (`typeof import("node:module")`) names
    // the module surface and can hold the module object at run time.
    {
      const symbol = type.getSymbol();
      if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Module) !== 0) return true;
    }
    // The remaining supertypes of the Module class: the empty object type
    // (what a JSDoc `unknown` or `{}` annotation narrows a value to) and the
    // library's `Object` interface. A type with members of its own cannot
    // hold the module view: the assignment would be a type error.
    if ((type.flags & ts.TypeFlags.Object) !== 0) {
      const symbol = type.getSymbol();
      // A member-free object type (`{}`, what a JSDoc `unknown` or `{{}}`
      // annotation narrows to) admits any object, the module included.
      if (lowerer.checker.getPropertiesOfType(type).length === 0) return true;
      if (
        symbol !== undefined &&
        ts.symbolName(symbol) === "Object" &&
        (symbol.declarations ?? []).some((declaration) =>
          lowerer.isStdlibFile(ts.getSourceFileOfNode(declaration)),
        )
      )
        return true;
    }
    return false;
  };
  if (!mayBeModuleType(lowerer.checker.getNonNullableType(lowerer.typeOf(receiver)))) return false;
  // The receiver the census cannot follow — a call's answer (an alias made
  // in another function and returned), a conditional, a parameter of a
  // function the program passes one to indirectly — may still hold the
  // module view. Only a value that provably is not it is excluded: a
  // literal, a function or class expression, a `new` answer. Everything
  // else leaves the replacement possible, and the site asks the EFFECTIVE
  // member at run time.
  const provablyNotModule = (e: ts.Expression, seen: Set<ts.Symbol> = new Set()): boolean => {
    const v = withoutParenthesesTypeWrappers(e);
    // The prototype of a standard library constructor is not the module
    // view: `Object.prototype.require` sits below the Module prototype the
    // loader's own `require` resolves through.
    if (
      ts.isPropertyAccessExpression(v) &&
      ts.isIdentifier(v.name) &&
      v.name.text === "prototype"
    ) {
      const base = withoutParenthesesTypeWrappers(v.expression);
      if (ts.isIdentifier(base) && lowerer.isStdlibGlobal(base, base.text)) return true;
    }
    // `Object.create(null)` / `Object.create({…})` answers a fresh object,
    // never the module view.
    if (
      ts.isCallExpression(v) &&
      ts.isPropertyAccessExpression(v.expression) &&
      ts.isIdentifier(v.expression.expression) &&
      lowerer.isStdlibGlobal(v.expression.expression, "Object") &&
      ts.isIdentifier(v.expression.name) &&
      v.expression.name.text === "create"
    )
      return true;
    if (
      ts.isObjectLiteralExpression(v) ||
      ts.isArrayLiteralExpression(v) ||
      ts.isFunctionExpression(v) ||
      ts.isArrowFunction(v) ||
      ts.isClassExpression(v) ||
      ts.isNewExpression(v) ||
      ts.isStringLiteralLike(v) ||
      ts.isNumericLiteral(v) ||
      ts.isTemplateExpression(v) ||
      ts.isNoSubstitutionTemplateLiteral(v) ||
      v.kind === ts.SyntaxKind.TrueKeyword ||
      v.kind === ts.SyntaxKind.FalseKeyword ||
      v.kind === ts.SyntaxKind.NullKeyword
    )
      return true;
    if (!ts.isIdentifier(v)) return false;
    const symbol = lowerer.checker.getSymbolAtLocation(v);
    if (symbol === undefined || seen.has(symbol)) return false;
    seen.add(symbol);
    const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (decl !== undefined && seen.size > 8) return false;
    if (decl !== undefined && ts.getSourceFileOfNode(decl).isDeclarationFile) return false;
    if (decl !== undefined && ts.isVariableDeclaration(decl) && decl.initializer !== undefined)
      return provablyNotModule(decl.initializer, seen);
    // A parameter is not the module when EVERY call of its function passes a
    // value that provably is not one (`install({})`): an ordinary mock keeps
    // its plain member write. A function value that escapes may be called
    // anywhere, so its parameters stay possible.
    if (decl !== undefined && ts.isParameter(decl)) {
      const fn = decl.parent;
      if (fn === undefined || fn.parameters === undefined) return false;
      const index = fn.parameters.nodes.indexOf(decl);
      if (index < 0) return false;
      // A function declaration names itself; a function or arrow expression
      // that a variable binding holds is reached through that binding, so its
      // calls are just as enumerable.
      const boundName = (): ts.Identifier | undefined => {
        if (ts.isFunctionDeclaration(fn)) return fn.name;
        const holder = fn.parent;
        if (holder === undefined || !ts.isVariableDeclaration(holder)) return undefined;
        if (holder.initializer !== fn) return undefined;
        return ts.isIdentifier(holder.name) ? holder.name : undefined;
      };
      const name = boundName();
      if (name === undefined) return false;
      const fnSymbol = lowerer.checker.getSymbolAtLocation(name);
      if (fnSymbol === undefined) return false;
      const sf = ts.getSourceFileOfNode(fn);
      let escapes = false;
      let calls = 0;
      let allPlain = true;
      ts.walkPreorder(sf, (n) => {
        if (!ts.isIdentifier(n) || n === name || n.text !== name.text) return undefined;
        if (lowerer.checker.getSymbolAtLocation(n) !== fnSymbol) return undefined;
        const parent = n.parent;
        if (parent === undefined || !ts.isCallExpression(parent) || parent.expression !== n) {
          escapes = true;
          return undefined;
        }
        calls += 1;
        const arg = parent.arguments.nodes[index];
        if (arg === undefined || !provablyNotModule(arg, new Set(seen))) allPlain = false;
        return undefined;
      });
      return !escapes && calls > 0 && allPlain;
    }
    return false;
  };
  return !provablyNotModule(receiver);
}

/** Whether the key expression can name `require`: a string literal compares
 * directly, a string-literal-typed key is decided by its values, anything
 * else may name it. */
function keyMayBeRequire(lowerer: Lowerer, key: ts.Expression): boolean {
  const k = withoutParenthesesTypeWrappers(key);
  if (ts.isStringLiteralLike(k)) return k.text === "require";
  if (ts.isNumericLiteral(k)) return false;
  const type = lowerer.typeOf(k);
  const arms = type.isUnionType() ? ts.constituentTypes(type) : [type];
  if (arms.every((arm) => (arm.flags & ts.TypeFlags.StringLiteral) !== 0))
    return arms.some((arm) => (arm as ts.StringLiteralType).value === "require");
  // A symbol- or number-keyed property is never the string `require`: a
  // computed key typed as a symbol names a class field or a table symbol, and
  // a numeric key stringifies to digits. Neither installs a loader.
  if (
    arms.every(
      (arm) => (arm.flags & (ts.TypeFlags.ESSymbolLike | ts.TypeFlags.NumberLike)) !== 0,
    )
  )
    return false;
  if (ts.isBinaryExpression(k)) {
    const op = k.operatorToken.kind;
    // Every operator but `+` answers a number string.
    if (
      op === ts.SyntaxKind.MinusToken ||
      op === ts.SyntaxKind.AsteriskToken ||
      op === ts.SyntaxKind.AsteriskAsteriskToken ||
      op === ts.SyntaxKind.SlashToken ||
      op === ts.SyntaxKind.PercentToken ||
      op === ts.SyntaxKind.LessThanLessThanToken ||
      op === ts.SyntaxKind.GreaterThanGreaterThanToken ||
      op === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken ||
      op === ts.SyntaxKind.AmpersandToken ||
      op === ts.SyntaxKind.BarToken ||
      op === ts.SyntaxKind.CaretToken
    )
      return false;
    // `value + 4` ends with the digits of that literal, so it never spells
    // `require`; neither does `4 + value`.
    if (
      op === ts.SyntaxKind.PlusToken &&
      (ts.isNumericLiteral(withoutParenthesesTypeWrappers(k.left)) ||
        ts.isNumericLiteral(withoutParenthesesTypeWrappers(k.right)))
    )
      return false;
  }
  return true;
}

/** `alias.__proto__.require = f`, `Object.getPrototypeOf(alias).require = f`
 * and `module.constructor.prototype.require = f`: a write to the member of
 * the PROTOTYPE the module object inherits. The exact dispatch models a
 * replaced prototype object, not a member replaced on the class prototype,
 * so a write there is refused by name when the base may be the module. */
function modulePrototypeMemberWrite(lowerer: Lowerer, target: ts.Expression): boolean {
  const e = withoutParenthesesTypeWrappers(target);
  if ((!ts.isPropertyAccessExpression(e) && !ts.isElementAccessExpression(e)) || e.questionDotToken)
    return false;
  const namesRequire = ts.isPropertyAccessExpression(e)
    ? ts.isIdentifier(e.name) && e.name.text === "require"
    : keyMayBeRequire(lowerer, e.argumentExpression);
  if (!namesRequire) return false;
  const receiver = withoutParenthesesTypeWrappers(e.expression);
  if (ts.isPropertyAccessExpression(receiver) && !receiver.questionDotToken) {
    if (receiver.name.text === "__proto__")
      return requireWriteMayTargetModule(lowerer, receiver.expression);
    if (receiver.name.text === "prototype") {
      const ctor = withoutParenthesesTypeWrappers(receiver.expression);
      if (
        ts.isPropertyAccessExpression(ctor) &&
        !ctor.questionDotToken &&
        ctor.name.text === "constructor"
      )
        return requireWriteMayTargetModule(lowerer, ctor.expression);
    }
  }
  if (ts.isCallExpression(receiver) && ts.isPropertyAccessExpression(receiver.expression)) {
    const callee = receiver.expression;
    if (
      callee.name.text === "getPrototypeOf" &&
      ts.isIdentifier(callee.expression) &&
      (lowerer.isStdlibGlobal(callee.expression, "Object") ||
        lowerer.isStdlibGlobal(callee.expression, "Reflect"))
    ) {
      const arg = receiver.arguments.nodes[0];
      return arg !== undefined && requireWriteMayTargetModule(lowerer, arg);
    }
  }
  return false;
}

/** `Object.defineProperty(alias, "require", …)`, `Reflect.defineProperty`
 * and `Object.assign(alias, { require: … })`: member installs the
 * assignment census cannot see as a write. A source the call cannot read is
 * treated as one that may carry the member. */
function isModuleRequireInstallCall(lowerer: Lowerer, node: ts.CallExpression): boolean {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken) return false;
  const receiver = callee.expression;
  if (!ts.isIdentifier(receiver)) return false;
  const target = node.arguments.nodes[0];
  if (target === undefined) return false;
  if (callee.name.text === "defineProperty" || callee.name.text === "set") {
    const isSet = callee.name.text === "set";
    if (!lowerer.isStdlibGlobal(receiver, "Object") && !lowerer.isStdlibGlobal(receiver, "Reflect"))
      return false;
    if (isSet && !lowerer.isStdlibGlobal(receiver, "Reflect")) return false;
    const key = node.arguments.nodes[1];
    if (process.env["SCRIPTC_DBG_INS"] === "1")
      console.error(
        "DBG ins",
        target.getText().slice(0, 40),
        key?.getText(),
        requireWriteMayTargetModule(lowerer, target),
        key === undefined ? null : keyMayBeRequire(lowerer, key),
      );
    if (key === undefined || !requireWriteMayTargetModule(lowerer, target)) return false;
    // A literal `"require"` installs it; a key the analysis cannot decide may
    // install it too, and the dispatch asks the effective member at run time.
    return keyMayBeRequire(lowerer, key);
  }
  if (callee.name.text === "defineProperties") {
    if (!lowerer.isStdlibGlobal(receiver, "Object")) return false;
    if (!requireWriteMayTargetModule(lowerer, target)) return false;
    const descriptors = node.arguments.nodes[1];
    if (descriptors === undefined) return false;
    const d = withoutParenthesesTypeWrappers(descriptors);
    if (!ts.isObjectLiteralExpression(d)) return true;
    for (const prop of d.properties.nodes) {
      if (ts.isSpreadAssignment(prop)) return true;
      const name =
        prop.name !== undefined && ts.isIdentifier(prop.name)
          ? prop.name.text
          : prop.name !== undefined && ts.isStringLiteralLike(prop.name)
            ? prop.name.text
            : null;
      if (name === null) return true;
      if (name === "require") return true;
    }
    return false;
  }
  if (callee.name.text !== "assign" || !lowerer.isStdlibGlobal(receiver, "Object")) return false;
  if (!requireWriteMayTargetModule(lowerer, target)) return false;
  for (const source of node.arguments.nodes.slice(1)) {
    const s = withoutParenthesesTypeWrappers(source);
    if (ts.isObjectLiteralExpression(s)) {
      for (const prop of s.properties.nodes) {
        if (ts.isSpreadAssignment(prop)) return true;
        const name =
          prop.name !== undefined && ts.isIdentifier(prop.name)
            ? prop.name.text
            : prop.name !== undefined && ts.isStringLiteralLike(prop.name)
              ? prop.name.text
              : null;
        if (name === null) return true;
        if (name === "require") return true;
      }
      continue;
    }
    return true; // a source the call cannot read may carry the member
  }
  return false;
}

/** `module.__proto__ = p` (by name or a literal computed key): Node's
 * prototype setter, which replaces the member a require call delegates to. */
function isModuleProtoTarget(lowerer: Lowerer, node: ts.Expression): boolean {
  const e = withoutParenthesesTypeWrappers(node);
  if (ts.isPropertyAccessExpression(e) && !e.questionDotToken && e.name.text === "__proto__")
    return denotesModuleObject(lowerer, e.expression);
  if (
    ts.isElementAccessExpression(e) &&
    !e.questionDotToken &&
    denotesModuleObject(lowerer, e.expression)
  ) {
    const key = withoutParenthesesTypeWrappers(e.argumentExpression);
    return ts.isStringLiteralLike(key) && key.text === "__proto__";
  }
  return false;
}

/** `Object.setPrototypeOf(module, …)` / `Reflect.setPrototypeOf(module, …)`:
 * the prototype a require call resolves through is replaced, so the member
 * the call answers is not the loader's. */
function isModulePrototypeSetCall(lowerer: Lowerer, node: ts.CallExpression): boolean {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken) return false;
  if (callee.name.text !== "setPrototypeOf") return false;
  const receiver = callee.expression;
  if (!ts.isIdentifier(receiver)) return false;
  if (!lowerer.isStdlibGlobal(receiver, "Object") && !lowerer.isStdlibGlobal(receiver, "Reflect"))
    return false;
  const target = node.arguments.nodes[0];
  return target !== undefined && denotesModuleObject(lowerer, target);
}

/** A destructuring assignment whose pattern names `require` writes it on
 * the object on the right. */
function destructuringTargetNamesRequire(lowerer: Lowerer, n: ts.BinaryExpression): boolean {
  const left = withoutParenthesesTypeWrappers(n.left);
  return (
    ts.isObjectLiteralExpression(left) &&
    destructuringNamesRequire(left) &&
    requireWriteMayTargetModule(lowerer, n.right)
  );
}

/** Whether an assignment pattern written as an object literal names the
 * `require` member (or carries a spread that may). */
function destructuringNamesRequire(pattern: ts.ObjectLiteralExpression): boolean {
  for (const prop of pattern.properties.nodes) {
    if (ts.isSpreadAssignment(prop)) return true;
    const name =
      prop.name !== undefined && ts.isIdentifier(prop.name)
        ? prop.name.text
        : prop.name !== undefined && ts.isStringLiteralLike(prop.name)
          ? prop.name.text
          : null;
    if (name === null || name === "require") return true;
  }
  return false;
}

/** Whether `node` is the module object itself (directly, through a binding,
 * or through a parameter a call hands one to) used in a position that is not
 * one of the member reads and writes the census already understands. Such a
 * value can reach a function that installs `require` through a spelling no
 * census can enumerate (an aliased `Reflect.set`, a comma call, a
 * destructuring target), so the module's require sites go dynamic. */
function moduleValueEscapes(lowerer: Lowerer, node: ts.Identifier): boolean {
  const parent = node.parent;
  if (parent === undefined) return false;
  // The NAME of a member or declaration is not a value that can escape.
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent)) return false;
  if (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent))
    return false;
  if (
    ts.isImportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isExportSpecifier(parent)
  )
    return false;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return false;
  if (ts.isElementAccessExpression(parent) && parent.expression === node) return false;
  // A call that only READS the value (String(module), console.log(module),
  // JSON.stringify(module)) cannot install the member.
  if (
    (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
    parent.arguments !== undefined
  ) {
    const argIndex = parent.arguments.nodes.findIndex((a) => a === node);
    if (argIndex >= 0 && parent.expression !== undefined) {
      const callee = parent.expression;
      const stdlib = (e: ts.Expression, name: string): boolean =>
        ts.isIdentifier(e) && lowerer.isStdlibGlobal(e, name);
      const readOnly =
        (ts.isIdentifier(callee) &&
          (callee.text === "String" || callee.text === "Number" || callee.text === "Boolean") &&
          lowerer.isStdlibGlobal(callee, callee.text)) ||
        (ts.isPropertyAccessExpression(callee) &&
          ts.isIdentifier(callee.name) &&
          ((stdlib(callee.expression, "console") &&
            (callee.name.text === "log" ||
              callee.name.text === "info" ||
              callee.name.text === "warn" ||
              callee.name.text === "error" ||
              callee.name.text === "debug" ||
              callee.name.text === "dir")) ||
            (stdlib(callee.expression, "JSON") && callee.name.text === "stringify") ||
            (stdlib(callee.expression, "Array") && callee.name.text === "isArray") ||
            (stdlib(callee.expression, "Object") &&
              (callee.name.text === "keys" ||
                callee.name.text === "values" ||
                callee.name.text === "entries" ||
                callee.name.text === "getOwnPropertyNames" ||
                callee.name.text === "getOwnPropertyDescriptor" ||
                callee.name.text === "getOwnPropertyDescriptors" ||
                callee.name.text === "getPrototypeOf" ||
                callee.name.text === "is" ||
                callee.name.text === "hasOwn" ||
                callee.name.text === "isExtensible" ||
                callee.name.text === "isFrozen" ||
                callee.name.text === "isSealed")) ||
            (stdlib(callee.expression, "Reflect") &&
              (callee.name.text === "get" ||
                callee.name.text === "getOwnPropertyDescriptor" ||
                callee.name.text === "getPrototypeOf" ||
                callee.name.text === "has" ||
                callee.name.text === "isExtensible" ||
                callee.name.text === "ownKeys"))));
      if (readOnly) return false;
    }
  }
  // A write to the binding, and an `in` operand, read/assign the value
  // without handing it to code that could install the member.
  if (ts.isBinaryExpression(parent) && parent.left === node) return false;
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.InKeyword)
    return false;
  // A comparison or `typeof` reads the value; it does not hand it to code
  // that could install the member. `require.main === module` and the other
  // identity checks stay on the static loader.
  if (ts.isTypeOfExpression(parent)) return false;
  if (
    ts.isBinaryExpression(parent) &&
    (parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken)
  )
    return false;
  // Only a value with module PROVENANCE escapes: an any-typed parameter or
  // local that never touches the module is not an alias of it.
  return denotesModuleObject(lowerer, node);
}

/** An array destructuring assignment whose elements write a member the census
 * tracks (`[module.require] = [guard]`). */
function arrayTargetWritesRequire(lowerer: Lowerer, n: ts.BinaryExpression): boolean {
  const left = withoutParenthesesTypeWrappers(n.left);
  if (!ts.isArrayLiteralExpression(left)) return false;
  return left.elements.nodes.some(
    (el) =>
      (ts.isPropertyAccessExpression(el) || ts.isElementAccessExpression(el)) &&
      isModuleRequireTarget(lowerer, el),
  );
}

export function moduleRequireWritesOf(lowerer: Lowerer, sf: ts.SourceFile): ModuleRequireWrites {
  const cached = moduleRequireWrites.get(sf);
  if (cached !== undefined) return cached;
  const found: ModuleRequireWrites = {
    slots: [],
    repeats: [],
    escaped: false,
    prototypeInstall: false,
  };
  // Cached BEFORE the walk: a checker query during it (`typeOf` asks
  // readsWrittenModuleRequireValue) re-enters this census, and the partial
  // answer is the one a site lowering may see. The walk only adds.
  moduleRequireWrites.set(sf, found);
  const note = (n: ts.Node): void => {
    const slot = statementSlotOf(n, sf);
    if (slot !== null && slot.ordered) {
      found.slots.push(slot);
      return;
    }
    // The write sits where it can run more than once (or inside a function):
    // only its repeating container's own place says when it can first run.
    for (let p: ts.Node | undefined = n; p !== undefined && p !== sf; p = p.parent) {
      if (ts.isFunctionLike(p)) {
        found.repeats.push(null);
        return;
      }
    }
    const outer = outermostRepeatingStatement(n, sf);
    found.repeats.push(outer === null ? null : statementSlotOf(outer, sf));
  };
  ts.walkPreorder(sf, (n) => {
    const assignment =
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
    if (assignment && isModuleRequireTarget(lowerer, n.left)) note(n);
    else if (ts.isDeleteExpression(n) && isModuleRequireTarget(lowerer, n.expression)) note(n);
    else if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isModuleProtoTarget(lowerer, n.left)
    )
      note(n);
    // `for (alias.require of …)` writes the member on every pass.
    else if (
      (ts.isForOfStatement(n) || ts.isForInStatement(n)) &&
      (ts.isPropertyAccessExpression(n.initializer) ||
        ts.isElementAccessExpression(n.initializer)) &&
      isModuleRequireTarget(lowerer, n.initializer)
    )
      note(n);
    // A destructuring assignment whose pattern names `require` writes it on
    // the source object.
    else if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      destructuringTargetNamesRequire(lowerer, n)
    )
      note(n);
    else if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      arrayTargetWritesRequire(lowerer, n)
    )
      note(n);
    // The module object handed anywhere the analysis cannot follow.
    else if (ts.isIdentifier(n) && moduleValueEscapes(lowerer, n)) found.escaped = true;
    else if (ts.isCallExpression(n) && isModulePrototypeSetCall(lowerer, n)) note(n);
    else if (ts.isCallExpression(n) && isModuleRequireInstallCall(lowerer, n)) {
      note(n);
      // An install whose target is not the module view itself — the
      // prototype reached through `Object.getPrototypeOf(module)`, a
      // reflective set — changes no own member and no prototype identity:
      // the sites take the effective member from then on.
      const target = n.arguments.nodes[0];
      if (target !== undefined && isModulePrototypeInstallTarget(lowerer, target))
        found.prototypeInstall = true;
    }
    return undefined;
  });
  moduleRequireWrites.set(sf, found);
  return found;
}

/** Whether the file's module object is handed to code the census cannot
 * follow, so an install through a spelling it cannot name is possible. */
export function moduleRequireEscapePossible(lowerer: Lowerer, node: ts.Node): boolean {
  return moduleRequireWritesOf(lowerer, ts.getSourceFileOfNode(node)).escaped;
}

/** A member READ on a literal builtin require result in a file whose module
 * object escapes: the static chain would answer the loader whatever the
 * program installed, so the read refuses by name like the call does. */
export function fenceEscapedRequireMemberRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): void {
  const recv = withoutParenthesesTypeWrappers(expr.expression);
  if (!ts.isCallExpression(recv) || recv.questionDotToken) return;
  const callee = recv.expression;
  if (!ts.isIdentifier(callee) || callee.text !== "require") return;
  if (!isCjsRequireGlobal(lowerer, callee)) return;
  if (recv.arguments.nodes.length !== 1) return;
  const spec = recv.arguments.nodes[0]!;
  if (!ts.isStringLiteralLike(spec) || canonicalBuiltinModule(spec.text) === null) return;
  if (writesModuleRequire(lowerer, recv)) return;
  if (!moduleRequireEscapePossible(lowerer, recv)) return;
  lowerer.noLowering(
    "a require whose answer depends on a module object that escapes",
    expr,
    "keep the module object from escaping (no alias, no call argument that may install `require`), or require the builtin before the module object is handed on",
  );
}

/** Whether a require site may see a REPLACED `module.require` when it runs.
 * Node's require delegates to that member at call time, so the answer is only
 * "no" when every write provably runs after the site: the site is an ordered
 * statement, and every write is either an ordered later sibling in the same
 * statement list or lies in a repeating container that starts later in that
 * list. Anything else — a function body, a site that can run more than once,
 * a different list, a container that cannot be ordered — leaves the
 * replacement possible and the site takes the dynamic lookup. */
export function writesModuleRequire(lowerer: Lowerer, node: ts.Node): boolean {
  if (lowerer.moduleRequireWritesIgnored > 0) return false;
  const sf = ts.getSourceFileOfNode(node);
  const writes = moduleRequireWritesOf(lowerer, sf);
  if (writes.slots.length === 0 && writes.repeats.length === 0) return false;
  const call = statementSlotOf(node, sf);
  if (call === null || !call.ordered) return true;
  for (const write of writes.slots) {
    if (write.parent !== call.parent) return true;
    if (write.pos < call.pos) return true;
  }
  for (const region of writes.repeats) {
    if (region === null || !region.ordered || region.parent !== call.parent) return true;
    // The loop starts before the site: an earlier pass may have installed it.
    if (region.pos < call.pos) return true;
  }
  return false;
}
/** `module.require` read in a file that writes that member: the value the
 * program stored (Node's require function delegates to it). Null when the
 * file never writes it — the canonical loader lowerings keep that shape. */
export function lowerModuleRequireMember(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken || expr.name.text !== "require") return null;
  if (!isCjsModuleGlobal(lowerer, expr.expression)) return null;
  if (!writesModuleRequire(lowerer, expr)) return null;
  const ref = cjsModuleRef(lowerer, expr);
  if (ref === null) return null;
  const loc = locOf(expr);
  // The Module class unit carries the loader's `require` on the prototype,
  // so the view falls back to it when no own member is installed (after a
  // `delete`, or before the program's write runs). Linking it here also
  // keeps the view's prototype the one the dispatch compares against.
  return {
    kind: "seqExpr",
    stmts: [
      {
        kind: "exprStmt",
        expr: { kind: "libCall", fn: "module.ctorPrototype", args: [], type: DYN, loc },
        loc,
      },
    ],
    result: {
      kind: "dynKeyGet",
      value: { kind: "libCall", fn: "module.dynObject", args: [ref], type: DYN, loc },
      key: strLit("require", loc),
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
}

/** `module.require(...)` in a file that writes that member: a call of the
 * value the program stored (Node's require function delegates to it), not of
 * the loader. Null off that shape. */
/** Whether `call` is `module.require(...)` in a file that writes that member:
 * Node calls the replacement, with `this` bound to the module object. */
export function isWrittenModuleRequireCall(lowerer: Lowerer, call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken) return false;
  if (callee.name.text !== "require" || !isCjsModuleGlobal(lowerer, callee.expression))
    return false;
  if (!writesModuleRequire(lowerer, call)) return false;
  return !call.arguments.nodes.some((arg) => ts.isSpreadElement(arg));
}

/** The module object's checked-dynamic view. */
function moduleViewValue(lowerer: Lowerer, node: ts.Node, loc: SrcLoc): IrExpr | null {
  const ref = cjsModuleRef(lowerer, node);
  if (ref === null) return null;
  return { kind: "libCall", fn: "module.dynObject", args: [ref], type: DYN, loc };
}

/** Whether `init` is a require call whose value the program's replacement
 * answered: `module.require(...)` in a file that writes that member, or the
 * bare require global there (Node's require delegates to the member). */
function writtenRequireCallValue(lowerer: Lowerer, init: ts.CallExpression): boolean {
  if (isWrittenModuleRequireCall(lowerer, init)) return true;
  return (
    ts.isIdentifier(init.expression) &&
    init.expression.text === "require" &&
    writesModuleRequire(lowerer, init)
  );
}

/** `p.member` where `p` holds a written `module.require(...)` result: the
 * checker types `p` from the module the specifier names, but the program's
 * replacement answered the call, so the member reads dynamically. */
export function lowerModuleRequireResultMember(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken) return null;
  // A private name (#x) is never a plain property read: it runs the brand
  // check of the class that declares it, which throws Node's TypeError when
  // the value is not one of that class's instances. Reading it here as a
  // public member would let a dynamic value fake private state.
  if (ts.isPrivateIdentifier(expr.name)) return null;
  const recv = withoutParenthesesTypeWrappers(expr.expression);
  if (!ts.isIdentifier(recv)) return null;
  const decl = lowerer.checker
    .getSymbolAtLocation(recv)
    ?.declarations.find(ts.isVariableDeclaration);
  if (decl?.initializer === undefined) return null;
  const init = withoutParenthesesTypeWrappers(decl.initializer);
  if (!ts.isCallExpression(init) || !writtenRequireCallValue(lowerer, init)) return null;
  const loc = locOf(expr);
  return {
    kind: "dynKeyGet",
    value: lowerer.coerceInto(recv, lowerer.lowerExpr(recv), DYN),
    key: strLit(expr.name.text, loc),
    type: DYN,
    loc,
  };
}

export function lowerModuleRequireCall(lowerer: Lowerer, call: ts.CallExpression): IrExpr | null {
  if (!isWrittenModuleRequireCall(lowerer, call)) return null;
  const callee = call.expression as ts.PropertyAccessExpression;
  const calleeValue = lowerModuleRequireMember(lowerer, callee);
  if (calleeValue === null) return null;
  const loc = locOf(call);
  // Node calls module.require with `this` bound to the module object.
  const receiver = moduleViewValue(lowerer, call, loc);
  return {
    kind: "dynCall",
    callee: calleeValue,
    ...(receiver === null ? {} : { receiver }),
    calleeName: ts.getTextOfNode(callee),
    args: call.arguments.nodes.map((arg) => lowerer.coerceInto(arg, lowerer.lowerExpr(arg), DYN)),
    type: DYN,
    loc,
  };
}

/** `module.require(<literal builtin>)` on a site that may run before the
 * program replaces the member: the module object's live view, which answers
 * whether a replacement is installed. Null for every other call. */
export function possiblyUnwrittenBuiltinRequire(
  lowerer: Lowerer,
  call: ts.CallExpression,
): { view: IrExpr; replaced: IrExpr } | null {
  const written = isWrittenModuleRequireCall(lowerer, call);
  // The bare require global delegates to the member too: in a file that
  // replaces it, `require("fs")` on a site that may run before the write is
  // the same live question.
  const bare =
    !written &&
    ts.isIdentifier(call.expression) &&
    call.expression.text === "require" &&
    isCjsRequireGlobal(lowerer, call.expression) &&
    writesModuleRequire(lowerer, call);
  if (!written && !bare) return null;
  if (call.arguments.nodes.length !== 1) return null;
  const spec = call.arguments.nodes[0]!;
  if (!ts.isStringLiteralLike(spec) || canonicalBuiltinModule(spec.text) === null) return null;
  const loc = locOf(call);
  return moduleRequireLiveView(lowerer, call, loc);
}

/** The module object's live view and the run-time question "is its require
 * the loader's still". Node's require delegates to the module's EFFECTIVE
 * `require` when it runs. The loader's member is the one the Module class
 * prototype carries, so the member is still the loader when the module
 * object owns no `require` AND its prototype is that class prototype. A
 * program can replace the member (an own write) or the whole prototype
 * (`Object.setPrototypeOf(module, …)`, `Reflect.setPrototypeOf`,
 * `module.__proto__ = …`); both take the dynamic read. */
function moduleRequireLiveView(
  lowerer: Lowerer,
  call: ts.CallExpression,
  loc: SrcLoc,
): { view: IrExpr; replaced: IrExpr } | null {
  const view = moduleViewValue(lowerer, call, loc);
  if (view === null) return null;
  const protoView = moduleViewValue(lowerer, call, loc);
  if (protoView === null) return null;
  if (moduleRequireWritesOf(lowerer, ts.getSourceFileOfNode(call)).prototypeInstall)
    return { view, replaced: { kind: "boolLit", value: true, type: BOOL, loc } };
  return {
    view,
    replaced: {
      kind: "logical",
      op: "||",
      left: {
        kind: "libCall",
        fn: "dyn.hasOwn",
        args: [view, strLit("require", loc)],
        type: BOOL,
        loc,
      },
      right: {
        kind: "unary",
        op: "!",
        operand: {
          kind: "libCall",
          fn: "dyn.sameValue",
          args: [
            { kind: "libCall", fn: "dyn.getPrototype", args: [protoView], type: DYN, loc },
            { kind: "libCall", fn: "module.ctorPrototype", args: [], type: DYN, loc },
          ],
          type: BOOL,
          loc,
        },
        type: BOOL,
        loc,
      },
      type: BOOL,
      loc,
    },
  };
}

/** Whether an install target names the Module PROTOTYPE: `Module.prototype`,
 * `Object.getPrototypeOf(module)`, or a binding holding either. A member
 * installed there changes no own member and no prototype identity. */
function isModulePrototypeInstallTarget(lowerer: Lowerer, target: ts.Expression): boolean {
  const t = withoutParenthesesTypeWrappers(target);
  const viaPrototypeCall = (e: ts.Expression): boolean => {
    if (!ts.isCallExpression(e) || !ts.isPropertyAccessExpression(e.expression)) return false;
    const callee = e.expression;
    const object = ts.isIdentifier(callee.expression) ? callee.expression : null;
    if (object === null || !lowerer.isStdlibGlobal(object, "Object")) return false;
    if (callee.name.text !== "getPrototypeOf") return false;
    const arg = e.arguments.nodes[0];
    return arg !== undefined && denotesModuleObject(lowerer, arg);
  };
  if (viaPrototypeCall(t)) return true;
  if (ts.isPropertyAccessExpression(t) && t.name.text === "prototype") {
    const base = withoutParenthesesTypeWrappers(t.expression);
    return ts.isIdentifier(base) && base.text === "Module" && isCjsRequireGlobal(lowerer, base);
  }
  if (!ts.isIdentifier(t)) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(t);
  const decl = symbol?.valueDeclaration;
  if (decl === undefined || !ts.isVariableDeclaration(decl) || decl.initializer === undefined)
    return false;
  return isModulePrototypeInstallTarget(lowerer, decl.initializer);
}

/** A bare `require(...)` in a file that writes the module object's own
 * `require`: Node's require function delegates to that member, so the call
 * IS the program's replacement, with `this` bound to the module object. */
export function lowerWrittenRequireCall(lowerer: Lowerer, call: ts.CallExpression): IrExpr | null {
  const callee = call.expression;
  if (!ts.isIdentifier(callee) || callee.text !== "require") return null;
  if (!isCjsRequireGlobal(lowerer, callee)) return null;
  // Only a write the census TRACKS makes a bare require answer the member on
  // its own. A file whose module object escapes may hold an install the
  // census cannot name: the MEMBER-CHAIN dispatch lowers this call as its
  // dynamic arm (hybridRequireSiteDepth > 0) and asks the effective member at
  // run time; a bare VALUE use cannot carry the live choice between a typed
  // loader answer and the replacement, so it refuses by name, and an
  // expression statement (a graph edge the compiled program runs anyway)
  // keeps the loader.
  const tracked = writesModuleRequire(lowerer, call);
  const escaped = moduleRequireWritesOf(lowerer, ts.getSourceFileOfNode(call)).escaped;
  if (!tracked && escaped && lowerer.hybridRequireSiteDepth === 0) {
    const parent = call.parent;
    const statement =
      parent !== undefined && ts.isExpressionStatement(parent) && parent.expression === call;
    if (!statement)
      lowerer.noLowering(
        "a require whose value is used after the module object escapes",
        call,
        "keep the module object from escaping (no alias, no call argument that may install `require`), or load this specifier before the module object is handed on",
      );
    return null;
  }
  if (!tracked && !escaped) return null;
  if (call.arguments.nodes.some((arg) => ts.isSpreadElement(arg))) return null;
  const ref = cjsModuleRef(lowerer, call);
  if (ref === null) return null;
  const loc = locOf(call);
  const calleeValue: IrExpr = {
    kind: "dynKeyGet",
    value: { kind: "libCall", fn: "module.dynObject", args: [ref], type: DYN, loc },
    key: strLit("require", loc),
    type: DYN,
    loc,
  };
  const receiver = moduleViewValue(lowerer, call, loc);
  const invoked: IrExpr = {
    kind: "dynCall",
    callee: calleeValue,
    ...(receiver === null ? {} : { receiver }),
    // Node's bare require is a wrapper that calls `mod.require(path)`, so a
    // missing or non-callable member names that member in the TypeError.
    calleeName: "mod.require",
    args: call.arguments.nodes.map((arg) => lowerer.coerceInto(arg, lowerer.lowerExpr(arg), DYN)),
    type: DYN,
    loc,
  };
  // Escaped without a tracked write: this call is the member-chain
  // dispatch's DYNAMIC arm, and the member call IS its answer (the dispatch
  // wraps it in the live choice against the loader's arm).
  if (!tracked)
    return {
      kind: "seqExpr",
      stmts: [
        {
          kind: "exprStmt",
          expr: { kind: "libCall", fn: "module.ctorPrototype", args: [], type: DYN, loc },
          loc,
        },
      ],
      result: invoked,
      type: DYN,
      loc,
    };
  // The loader's member lives on the Module class prototype; a file that
  // escapes the module object dispatches here even when no member was
  // written, and the member answers the loader then — at run time the class
  // carries no loader, so the site asks which answer it has: the member's
  // when the program replaced it, the compiled loader answer otherwise.
  const hit = moduleRequireLiveView(lowerer, call, loc);
  if (hit === null) return null;
  const diagsBefore = lowerer.diags.length;
  const fencesBefore = lowerer.runtimeFences.length;
  let loaded: IrExpr | null = null;
  let usedFence: IrExpr | null = null;
  lowerer.moduleRequireWritesIgnored += 1;
  try {
    loaded = lowerer.lowerExpr(call);
  } catch {
    loaded = null;
  } finally {
    lowerer.moduleRequireWritesIgnored -= 1;
  }
  if (
    loaded === null ||
    lowerer.diags.length !== diagsBefore ||
    lowerer.runtimeFences.length !== fencesBefore
  ) {
    lowerer.diags.length = diagsBefore;
    lowerer.runtimeFences.length = fencesBefore;
    // The loader's answer for this specifier has no lowering (a computed
    // specifier, say). The replacement's answer is still exact: only a site
    // that RUNS without a replacement throws, and it throws this named
    // refusal instead of answering with the loader's value.
    const d = noLoweringDiag(
      "a require whose loader answer cannot be compiled once the module object escapes",
      loc,
    );
    lowerer.runtimeFences.push(d);
    usedFence = nodeThrowExpr(1, "", `${d.message} [SC2020]`, DYN, loc);
  }
  return {
    kind: "seqExpr",
    stmts: [
      {
        kind: "exprStmt",
        expr: { kind: "libCall", fn: "module.ctorPrototype", args: [], type: DYN, loc },
        loc,
      },
    ],
    result: {
      kind: "ternary",
      cond: hit.replaced,
      then: lowerer.coerceInto(call, invoked, DYN),
      else_: usedFence ?? lowerer.coerceInto(call, loaded as IrExpr, DYN),
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
}

/** Whether `node` reads a value out of the module.require a file writes — the
 * call, a member read through its result, or a binding initialized with one.
 * The checker types those from the module the specifier names; the program's
 * own replacement answers them. */
export function readsWrittenModuleRequireValue(lowerer: Lowerer, node: ts.Node): boolean {
  let current: ts.Node = node;
  for (;;) {
    // The require call itself (`require("util").inspect`): its result is the
    // replacement's, so the member read is dynamic.
    if (ts.isCallExpression(current) && writtenRequireCallValue(lowerer, current)) return true;
    if (
      ts.isParenthesizedExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isPropertyAccessExpression(current) ||
      ts.isElementAccessExpression(current) ||
      ts.isCallExpression(current) ||
      ts.isNewExpression(current)
    ) {
      current = current.expression;
      continue;
    }
    break;
  }
  if (!ts.isIdentifier(current)) return false;
  const decl = lowerer.checker
    .getSymbolAtLocation(current)
    ?.declarations.find(ts.isVariableDeclaration);
  if (decl?.initializer === undefined) return false;
  const init = withoutParenthesesTypeWrappers(decl.initializer);
  return ts.isCallExpression(init) && writtenRequireCallValue(lowerer, init);
}

/** `require.cache` read as a VALUE — typeof, identity with Module._cache,
 * storing it, `for..in` over it: the live cache object the runtime keeps (the
 * same records the lookup, `in` and Object.keys lowerings walk). A program
 * cannot change it (every write through require.cache is refused where it
 * stands), so the object a program holds and the one the lookups read stay
 * the same. `typeOfNode` answers `any` for the read, so its uses lower as
 * checked-dynamic values. */
export function lowerRequireCacheValue(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken || !isRequireCacheExpr(lowerer, expr)) return null;
  return { kind: "libCall", fn: "module.cacheObject", args: [], type: DYN, loc: locOf(expr) };
}

export function fenceNodeModuleMutation(
  lowerer: Lowerer,
  target: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  action: "assignment" | "delete",
): void {
  // A write to the PROTOTYPE's `require` member: the exact dispatch models a
  // replaced prototype object, not a member replaced on the prototype the
  // module inherits, so the write refuses by name instead of leaving the
  // loader answering the calls it meant to guard.
  if (modulePrototypeMemberWrite(lowerer, target)) {
    lowerer.noLowering(
      action === "delete"
        ? "a delete of the module object's prototype's require member"
        : "a write to the module object's prototype's require member",
      target,
      "the prototype carries the loader; write the member on the module object itself (module.require = f) or keep it on a plain object",
    );
  }
  if (ts.isElementAccessExpression(target) && isRequireCacheExpr(lowerer, target.expression)) {
    lowerer.noLowering(
      `${action} through require.cache`,
      target,
      "a compiled binary has a fixed module graph; cache lookup and Object.keys(require.cache) are read-only",
      undefined,
      "loader-hook",
    );
  }
  // `module.require = f` is Node's own replacement path: the member is read
  // when a require call runs, and the assignment stores the replacement on
  // the module object. Only the plain assignment stores it — a compound
  // assignment or an update reads the inherited loader method first, which a
  // program that never links the Module class does not carry — so those keep
  // the refusal.
  const replacesRequire =
    ts.isPropertyAccessExpression(target) &&
    target.name.text === "require" &&
    ts.isBinaryExpression(target.parent) &&
    target.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  if (
    ts.isPropertyAccessExpression(target) &&
    target.name.text !== "exports" &&
    !replacesRequire &&
    modulePropertyReceiver(lowerer, target.expression)
  ) {
    lowerer.noLowering(
      `${action} to module.${target.name.text}`,
      target,
      "CommonJS module metadata is read-only in static builds; assign application state to a separate binding",
    );
  }
  if (
    ts.isElementAccessExpression(target) &&
    ts.isPropertyAccessExpression(target.expression) &&
    target.expression.name.text === "paths" &&
    modulePropertyReceiver(lowerer, target.expression.expression)
  ) {
    lowerer.noLowering(
      `${action} through module.paths`,
      target,
      "module.paths is introspection-only in a fixed compiled graph; configure resolution at build time",
    );
  }
}

export function fenceNodeModuleMutationCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (!ts.isPropertyAccessExpression(access.expression)) return null;
  const paths = access.expression;
  if (paths.name.text !== "paths" || !modulePropertyReceiver(lowerer, paths.expression))
    return null;
  const mutators = new Set([
    "copyWithin",
    "fill",
    "pop",
    "push",
    "reverse",
    "shift",
    "sort",
    "splice",
    "unshift",
  ]);
  if (!mutators.has(access.name.text)) return null;
  lowerer.noLowering(
    `module.paths.${access.name.text}()`,
    call,
    "module.paths is introspection-only in a fixed compiled graph; configure resolution at build time",
  );
}

/** True when `expr` evaluates to node:module's `Module` class value: the
 * member read on the node:module namespace, directly or through a const
 * binding initialized with it. */
export function isModuleClassValue(lowerer: Lowerer, expr: ts.Expression): boolean {
  const value = withoutParenthesesTypeWrappers(expr);
  const moduleMember = (e: ts.Expression): boolean => {
    if (!ts.isPropertyAccessExpression(e) || e.questionDotToken || e.name.text !== "Module")
      return false;
    const bi = lowerer.builtinMemberOf(e);
    return bi !== null && bi.module === "module" && bi.member === "Module";
  };
  if (moduleMember(value)) return true;
  if (!ts.isIdentifier(value)) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(value);
  const decl = symbol?.valueDeclaration;
  if (
    decl === undefined ||
    !ts.isVariableDeclaration(decl) ||
    decl.initializer === undefined ||
    !ts.isVariableDeclarationList(decl.parent) ||
    (decl.parent.flags & ts.NodeFlags.Const) === 0
  )
    return false;
  return moduleMember(withoutParenthesesTypeWrappers(decl.initializer));
}

/** A static member of node:module's `Module` class read as a value
 * (`Module.isBuiltin`, `Module.builtinModules`): the class carries the
 * module surface as statics, identical to the namespace's exports, so the
 * read lowers through the same member tables. Null when the class value is
 * not the receiver or the member has no value lowering (an internal such as
 * `_cache` stays unrepresented). */
/** The members node:module's `Module` class carries as statics that the
 * compiled surface can answer. */
const MODULE_CLASS_STATIC_NAMES: readonly string[] = [
  "Module",
  "builtinModules",
  "constants",
  "isBuiltin",
  "syncBuiltinESMExports",
  "enableCompileCache",
  "flushCompileCache",
  "getCompileCacheDir",
  "findPackageJSON",
  "createRequire",
  "getSourceMapsSupport",
  "setSourceMapsSupport",
  "findSourceMap",
  "SourceMap",
  "register",
  "registerHooks",
  "runMain",
  "stripTypeScriptTypes",
];

/** `value`, preceded by the receiver's own evaluation when the receiver is
 * an awaited literal import (`(await import("node:module")).Module`), which
 * the read does not lower: Node evaluates the await where the member is
 * read, before the call's own arguments and the computed key. */
export function withModuleClassReceiverLoad(
  lowerer: Lowerer,
  receiver: ts.Expression,
  value: IrExpr,
  loc: SrcLoc,
): IrExpr {
  const load = lowerer.builtinReceiverLoad(receiver, loc);
  return load === null
    ? value
    : { kind: "seqExpr", stmts: [load], result: value, type: value.type, loc };
}

/** `Module[key]` with a runtime STRING key: the key is evaluated once and
 * matched against the class's statics the compiled surface answers, so a
 * computed name reads the same value its own spelling does; any other name
 * reads the class value itself, which answers the constructor's own `name`,
 * `length` and `prototype` and undefined for a name it lacks. Non-string
 * keys keep the general element-read behavior (Node's ToPropertyKey would
 * stringify them, which no static needs here). */
export function lowerModuleClassDynamicStatic(
  lowerer: Lowerer,
  expr: ts.ElementAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken !== undefined) return null;
  if (!isModuleClassValue(lowerer, expr.expression)) return null;
  if (lowerer.foldedStringKeyOf(expr.argumentExpression) !== null) return null;
  const type = lowerer.mapTypeOf(lowerer.typeOf(expr.argumentExpression));
  if (type === null || type.kind !== "string") return null;
  const loc = locOf(expr);
  const keyLocal = lowerer.declareHiddenLocal("%moduleStaticKey", STRING);
  const classValue = lowerer.lowerBuiltinMemberDynValue("module", "Module", loc);
  let chain: IrExpr =
    classValue === null
      ? dynUndefinedExpr(loc)
      : {
          kind: "dynKeyGet",
          value: classValue,
          key: varRef(keyLocal.id, STRING, loc),
          type: DYN,
          loc,
        };
  for (let i = MODULE_CLASS_STATIC_NAMES.length - 1; i >= 0; i--) {
    const member = MODULE_CLASS_STATIC_NAMES[i]!;
    const value = lowerer.lowerBuiltinMemberDynValue("module", member, loc);
    if (value === null) continue;
    chain = {
      kind: "ternary",
      cond: {
        kind: "strEq",
        negated: false,
        left: varRef(keyLocal.id, STRING, loc),
        right: { kind: "strLit", value: member, type: STRING, loc },
        type: { kind: "bool" },
        loc,
      },
      then: lowerer.coerceInto(expr, value, DYN),
      else_: chain,
      type: DYN,
      loc,
    };
  }
  const load = lowerer.builtinReceiverLoad(expr.expression, loc);
  return {
    kind: "seqExpr",
    stmts: [
      ...(load === null ? [] : [load]),
      {
        kind: "varDecl",
        localId: keyLocal.id,
        init: lowerer.coerceInto(
          expr.argumentExpression,
          lowerer.lowerExpr(expr.argumentExpression),
          STRING,
        ),
        loc,
      },
    ],
    result: chain,
    type: DYN,
    loc,
  };
}

export function lowerModuleClassStatic(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken) return null;
  if (!isModuleClassValue(lowerer, expr.expression)) return null;
  const value = lowerer.lowerBuiltinMemberDynValue("module", expr.name.text, locOf(expr));
  return value === null
    ? null
    : withModuleClassReceiverLoad(lowerer, expr.expression, value, locOf(expr));
}

/** A call to a static of node:module's `Module` class (`Module.isBuiltin(
 * "fs")`): the static is the module surface's own value, so the call runs
 * the same callable the namespace export is. Null when the receiver is not
 * the class value, the call spreads, or the member has no value lowering. */
export function lowerModuleClassStaticCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
): IrExpr | null {
  const callee = call.expression;
  if (call.questionDotToken !== undefined) return null;
  let member: string | null = null;
  let receiver: ts.Expression;
  if (ts.isPropertyAccessExpression(callee) && !callee.questionDotToken) {
    member = callee.name.text;
    receiver = callee.expression;
  } else if (ts.isElementAccessExpression(callee) && callee.questionDotToken === undefined) {
    member = lowerer.foldedStringKeyOf(callee.argumentExpression);
    receiver = callee.expression;
  } else {
    return null;
  }
  if (member === null) return null;
  if (!isModuleClassValue(lowerer, receiver)) return null;
  if (call.arguments.nodes.some(ts.isSpreadElement)) return null;
  const value = lowerer.lowerBuiltinMemberDynValue("module", member, locOf(callee));
  if (value === null) return null;
  const loc = locOf(call);
  const args = call.arguments.nodes.map((arg) =>
    lowerer.coerceInto(arg, lowerer.lowerExpr(arg), DYN),
  );
  const called: IrExpr = {
    kind: "dynCall",
    callee: value,
    calleeName: ts.getTextOfNode(callee),
    args,
    type: DYN,
    loc,
  };
  const result = lowerer.mapTypeOf(lowerer.typeOf(call));
  const value_ =
    result !== null && result.kind !== "dyn" ? lowerer.coerceToExpected(called, result) : called;
  // The receiver evaluates before the call's own arguments: an awaited
  // literal import does its microtask hop where the call stands.
  return withModuleClassReceiverLoad(lowerer, receiver, value_, loc);
}
