/* JavaScript modules that ship a companion declaration file.
 *
 * TypeScript resolves an import of `host.mjs` to `host.d.mts`, so every
 * caller builds its values against the DECLARED signature. scriptc also
 * compiles the `.mjs` implementation, whose parameters may carry JSDoc types
 * of their own, and the compiled module's exported value kept that
 * implementation type — so a call the declaration accepts, whose argument
 * omits a field only the JSDoc names, was refused with SC2002 and deferred to
 * a runtime throw.
 *
 * The declaration is the module's public type surface. For each exported name
 * and each parameter position, a record field the implementation's JSDoc
 * names and the declaration does not guarantee cannot be supplied by a caller
 * typed by that declaration, so the field is compiled as `T | undefined` in
 * the parameter's record (widenPublicParamRecord): the public-shaped argument
 * widens into the parameter with the field absent, and a read of the field
 * inside the implementation keeps the undefined arm instead of reading
 * storage no caller set. A field the declaration names but makes optional is
 * not guaranteed either, and a field whose declared type is a record carries
 * the same treatment for the fields the declaration names inside it. Fields
 * the declaration requires keep their declared type, so the module's own
 * documented contract still holds for everything the public surface
 * promises. */

import * as ts from "../ts7/adapter.js";
import { isJsSourceFile } from "../program.js";
import { withoutParenthesesTypeWrappers } from "../outer-expressions.js";
import type { PublicParamField, PublicParamShape } from "../type-mapper.js";

/** How far an exported binding's value is followed through factory calls and
 * returned values to the function it carries (`export const open =
 * factory()`, and a factory of a factory). Naming a binding is not a level:
 * `export const open = factory()` and `const open = factory(); export {
 * open }` start every export root at the same depth. */
const MAX_VALUE_DEPTH = 4;

/** How deep a declared parameter type's nested records contribute field
 * shapes. Recursive declared types stop at the first repeated type. */
const MAX_DECLARED_TYPE_DEPTH = 8;

/** The exported name of `export =`: a value a CommonJS importer receives as
 * the module itself. */
const EXPORT_EQUALS = "export=";

/** A parameter position the declaration does not type: nothing is
 * guaranteed there, so every field of the implementation's record widens. */
const NO_PUBLIC_PARAM_FIELDS: PublicParamShape = { fields: new Map() };

/** The functions of a JavaScript module whose parameters the module's
 * companion declaration types, each with the fields that declaration
 * guarantees for every parameter position. Null when the file has no
 * companion declaration, when the declaration types no parameter (it says
 * nothing about them), or when no exported function's record parameter needs
 * widening. */
export function jsPublicParamShapes(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
  declaration: ts.SourceFile | null,
): Map<ts.Node, readonly PublicParamShape[]> | null {
  if (declaration === null || file.isDeclarationFile || !isJsSourceFile(file)) return null;
  const declared = publicParameterShapes(checker, declaration);
  // A declaration that types no parameter at all says nothing about the
  // module's parameters: every record keeps its implementation shape. One
  // that types them with no record field (`(config: {})`) guarantees none, so
  // every field is widened.
  if (!declared.typesParameters) return null;
  const out = new Map<ts.Node, readonly PublicParamShape[]>();
  for (const [fn, names] of exportedFunctionNames(file, checker)) {
    if (!ts.isFunctionLike(fn) || fn.parameters.nodes.length === 0) continue;
    const shapes = declaredShapesFor(fn, names, declared.byName);
    if (shapes === null) continue;
    const widens = fn.parameters.nodes.some((parameter, index) => {
      const shape = shapes[index];
      const type = parameterType(checker, parameter);
      return shape !== undefined && type !== null && needsWidening(checker, type, shape);
    });
    if (widens) out.set(fn, shapes);
  }
  return out.size === 0 ? null : out;
}

/** For one implementation function value, the declaration's guaranteed
 * fields at each parameter position. A function exported under several names
 * keeps only the fields every one of those names guarantees. Null when the
 * declaration exports none of the function's names: it does not type this
 * value. */
function declaredShapesFor(
  fn: ts.SignatureDeclaration,
  names: ReadonlySet<string>,
  byName: ReadonlyMap<string, readonly PublicParamShape[]>,
): readonly PublicParamShape[] | null {
  const declared: (readonly PublicParamShape[])[] = [];
  for (const name of names) {
    const shapes = byName.get(name);
    if (shapes !== undefined) declared.push(shapes);
  }
  if (declared.length === 0) return null;
  return fn.parameters.nodes.map((_, index) => {
    let shape: PublicParamShape | null = null;
    for (const shapes of declared)
      shape = intersectPublicParamShapes(shape, shapes[index] ?? NO_PUBLIC_PARAM_FIELDS);
    return shape ?? NO_PUBLIC_PARAM_FIELDS;
  });
}

/** The fields both shapes guarantee, and the fields both guarantee inside
 * them. A field either side does not name is dropped: a caller typed by that
 * declaration may omit it. */
function intersectPublicParamShapes(
  a: PublicParamShape | null,
  b: PublicParamShape,
): PublicParamShape {
  if (a === null) return b;
  const fields = new Map<string, PublicParamField>();
  for (const [name, info] of a.fields) {
    const other = b.fields.get(name);
    if (other === undefined) continue;
    fields.set(name, {
      guaranteed: info.guaranteed && other.guaranteed,
      nested:
        info.nested !== null || other.nested !== null
          ? intersectPublicParamShapes(
              info.nested ?? NO_PUBLIC_PARAM_FIELDS,
              other.nested ?? NO_PUBLIC_PARAM_FIELDS,
            )
          : null,
    });
  }
  return { fields };
}

interface DeclaredParameters {
  readonly byName: ReadonlyMap<string, readonly PublicParamShape[]>;
  readonly typesParameters: boolean;
}

/** The record field shapes the declaration names for the parameter positions
 * of the module's exported callables: exactly what a caller typed by the
 * declaration can supply. */
function publicParameterShapes(
  checker: ts.TypeChecker,
  declaration: ts.SourceFile,
): DeclaredParameters {
  const byName = new Map<string, PublicParamShape[]>();
  let typesParameters = false;

  const addSignatures = (name: string, signatures: readonly ts.Signature[]): void => {
    let shapes = byName.get(name);
    if (shapes === undefined) {
      shapes = [];
      byName.set(name, shapes);
    }
    for (const signature of signatures) {
      const parameters = signature.getParameters();
      if (parameters.length > 0) typesParameters = true;
      for (let index = 0; index < parameters.length; index++) {
        const shape = declaredParamShape(checker, checker.getTypeOfSymbol(parameters[index]!));
        shapes[index] =
          shapes[index] === undefined ? shape : intersectPublicParamShapes(shapes[index]!, shape);
      }
    }
  };

  const addSymbol = (name: string, symbol: ts.Symbol | undefined): void => {
    if (symbol === undefined) return;
    const target =
      (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
    addSignatures(name, checker.getCallSignatures(checker.getTypeOfSymbol(target)));
  };

  // The declaration's own exported names, read from the syntax: a
  // declaration file has no module-level value table to walk, and the
  // checker's symbol for a whole file is not every server's answer.
  for (const statement of declaration.statements.nodes) {
    if (isExported(statement) && ts.isVariableStatement(statement)) {
      for (const declarator of statement.declarationList.declarations.nodes)
        if (ts.isIdentifier(declarator.name))
          addSymbol(declarator.name.text, symbolAt(declarator.name, checker));
      continue;
    }
    if (isExported(statement) && ts.isFunctionDeclaration(statement)) {
      if (statement.name === undefined) {
        // `export default function (config: {...})`: the value is the
        // function itself, and its public name is `default`.
        addSignatures("default", checker.getCallSignatures(checker.getTypeAtLocation(statement)));
        continue;
      }
      addSymbol(
        hasDefaultModifier(statement) ? "default" : statement.name.text,
        symbolAt(statement.name, checker),
      );
      continue;
    }
    if (
      ts.isExportDeclaration(statement) &&
      statement.exportClause !== undefined &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements.nodes)
        addSymbol(element.name.text, symbolAt(element.propertyName ?? element.name, checker));
      continue;
    }
    if (ts.isExportAssignment(statement)) {
      const value = withoutParenthesesTypeWrappers(statement.expression);
      const name = statement.isExportEquals ? EXPORT_EQUALS : "default";
      if (ts.isIdentifier(value)) addSymbol(name, symbolAt(value, checker));
      else addSignatures(name, checker.getCallSignatures(checker.getTypeAtLocation(value)));
      continue;
    }
  }
  return { byName, typesParameters };
}

/** The record fields one declared parameter type names, and the fields its
 * record fields name. A primitive, array, tuple or callable type names no
 * record field. */
function declaredParamShape(checker: ts.TypeChecker, type: ts.Type): PublicParamShape {
  return collectDeclaredShape(checker, type, MAX_DECLARED_TYPE_DEPTH, new Set());
}

function collectDeclaredShape(
  checker: ts.TypeChecker,
  type: ts.Type,
  depth: number,
  seen: Set<ts.Type>,
): PublicParamShape {
  return recordShapeOfDeclaredType(checker, type, depth, seen) ?? { fields: new Map() };
}

/** The record fields a declared type names: the fields of a record type, or
 * the fields of a union's record arms. A caller typed by the union may supply
 * any arm, so a field is present here only when every record arm names it,
 * and a field they share is guaranteed only as far as every arm guarantees
 * it. Null when the type names no record field at all. */
function recordShapeOfDeclaredType(
  checker: ts.TypeChecker,
  type: ts.Type,
  depth: number,
  seen: Set<ts.Type>,
): PublicParamShape | null {
  if (depth < 0) return null;
  // A union is not a level of record nesting: its arms are collected at the
  // same depth the union sits at.
  if (type.isUnionType()) {
    let shape: PublicParamShape | null = null;
    for (const arm of ts.constituentTypes(type)) {
      const armShape = recordShapeOfDeclaredType(checker, arm, depth, seen);
      if (armShape === null) continue;
      shape = shape === null ? armShape : intersectPublicParamShapes(shape, armShape);
    }
    return shape;
  }
  if (!isRecordType(checker, type)) return null;
  // A declared type that contains itself stops at the first repeat, where it
  // guarantees no field.
  if (seen.has(type)) return { fields: new Map() };
  seen.add(type);
  const fields = new Map<string, PublicParamField>();
  for (const property of checker.getPropertiesOfType(type)) {
    const propertyType = checker.getTypeOfSymbol(property);
    const guaranteed =
      (property.flags & ts.SymbolFlags.Optional) === 0 && !mayBeUndefinedValue(propertyType);
    fields.set(ts.symbolName(property), {
      guaranteed,
      nested: recordShapeOfDeclaredType(checker, propertyType, depth - 1, seen),
    });
  }
  seen.delete(type);
  return { fields };
}

/** Whether the declaration promises a defined value at all: a required field
 * whose declared type can also be `undefined` or `void` does not, and neither
 * does one the declaration types `any` or `unknown`. */
function mayBeUndefinedValue(type: ts.Type): boolean {
  if ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return true;
  const parts = type.isUnionType() ? ts.constituentTypes(type) : [type];
  return parts.some((part) => (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0);
}

/** Whether one of the function's record parameters, at the given position,
 * holds a field (or a nested field) the declaration does not guarantee. */
function needsWidening(
  checker: ts.TypeChecker,
  type: ts.Type,
  shape: PublicParamShape,
  seen: Set<ts.Type> = new Set(),
): boolean {
  if (type.isUnionType())
    return ts.constituentTypes(type).some((part) => needsWidening(checker, part, shape, seen));
  if (!isRecordType(checker, type) || seen.has(type)) return false;
  seen.add(type);
  for (const property of checker.getPropertiesOfType(type)) {
    const info = shape.fields.get(ts.symbolName(property));
    if (info === undefined || !info.guaranteed) {
      seen.delete(type);
      return true;
    }
    if (
      info.nested !== null &&
      needsWidening(checker, checker.getTypeOfSymbol(property), info.nested, seen)
    ) {
      seen.delete(type);
      return true;
    }
  }
  seen.delete(type);
  return false;
}

/** Whether a type is an object type with named fields: not a primitive,
 * array, tuple or callable. */
function isRecordType(checker: ts.TypeChecker, type: ts.Type): boolean {
  return (
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    checker.getCallSignatures(type).length === 0 &&
    checker.getConstructSignatures(type).length === 0 &&
    !checker.isArrayType(type) &&
    !checker.isTupleType(type)
  );
}

/** The type of an identifier-named parameter, or null for a binding
 * pattern. */
function parameterType(
  checker: ts.TypeChecker,
  parameter: ts.ParameterDeclaration,
): ts.Type | null {
  if (!ts.isIdentifier(parameter.name)) return null;
  const symbol = symbolAt(parameter.name, checker);
  return symbol === undefined ? null : checker.getTypeOfSymbol(symbol);
}

/** The function values each exported name of `file` can carry: an exported
 * function declaration or function-valued binding, and the function
 * expressions or arrows a module-local factory returns for one. The walk is
 * local to the file, so a factory is reached only when its value is written
 * here. */
function exportedFunctionNames(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
): Map<ts.Node, Set<string>> {
  const out = new Map<ts.Node, Set<string>>();

  const record = (value: ts.Node, name: string): void => {
    const names = out.get(value);
    if (names === undefined) out.set(value, new Set([name]));
    else names.add(name);
  };

  /** Follows one export root to the function values its value can be. Every
   * root starts at depth 0, so equivalent export spellings reach the same
   * function at the same depth. */
  const collect = (expression: ts.Expression | undefined, name: string): void => {
    if (expression === undefined) return;
    // The shallowest depth each node was reached at, per walk. Reachability
    // depends on the depth a node is reached at, not merely on having reached
    // it: a node first reached through a longer chain may still reach the
    // function when a shorter chain reaches it, so only an equally shallow or
    // shallower visit lets that walk skip it. A cycle keeps following deeper
    // visits until the depth cap stops it. The two walks below do different
    // work over one function node: the declaration walk records the function
    // itself as the exported value, while the returned-value walk follows its
    // body to the function it returns. Each keeps its own map so a declaration
    // visit at depth 0 cannot suppress the returned-value walk a call to the
    // same function needs at depth 1 (`cond ? factory : factory()`).
    const shallowestDeclaration = new Map<ts.Node, number>();
    const shallowestReturned = new Map<ts.Node, number>();

    /** Whether `walk` already followed `node` from `depth` or shallower. */
    const followed = (walk: Map<ts.Node, number>, node: ts.Node, depth: number): boolean => {
      const previous = walk.get(node);
      if (previous !== undefined && previous <= depth) return true;
      walk.set(node, depth);
      return false;
    };

    const functionOf = (declaration: ts.Node | undefined): ts.Node | undefined => {
      if (declaration === undefined) return undefined;
      if (ts.isFunctionDeclaration(declaration)) return declaration;
      if (ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) {
        const value = withoutParenthesesTypeWrappers(declaration.initializer);
        if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return value;
      }
      return undefined;
    };

    const fromDeclaration = (declaration: ts.Node | undefined, depth: number): void => {
      if (declaration === undefined || depth > MAX_VALUE_DEPTH) return;
      if (followed(shallowestDeclaration, declaration, depth)) return;
      if (ts.isFunctionDeclaration(declaration)) {
        record(declaration, name);
        return;
      }
      // A binding names its initializer; following the name is not a level
      // of value nesting.
      if (ts.isVariableDeclaration(declaration)) fromExpression(declaration.initializer, depth);
    };

    const fromExpression = (expression: ts.Expression | undefined, depth: number): void => {
      if (expression === undefined || depth > MAX_VALUE_DEPTH) return;
      const value = withoutParenthesesTypeWrappers(expression);
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) {
        record(value, name);
        return;
      }
      if (ts.isConditionalExpression(value)) {
        fromExpression(value.whenTrue, depth);
        fromExpression(value.whenFalse, depth);
        return;
      }
      if (ts.isIdentifier(value)) {
        fromDeclaration(localDeclarationOf(value, checker), depth);
        return;
      }
      if (ts.isCallExpression(value)) {
        // `export const open = factory()`: the binding carries what the
        // module-local factory returns, not the factory.
        const callee = withoutParenthesesTypeWrappers(value.expression);
        if (!ts.isIdentifier(callee)) return;
        const factory = functionOf(localDeclarationOf(callee, checker));
        if (factory !== undefined) fromReturnedValues(factory, depth + 1);
      }
    };

    const fromReturnedValues = (fn: ts.Node, depth: number): void => {
      if (depth > MAX_VALUE_DEPTH) return;
      if (followed(shallowestReturned, fn, depth)) return;
      const body = (fn as { body?: ts.Node }).body;
      if (body === undefined) return;
      if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && !ts.isBlock(body)) {
        fromExpression(body as ts.Expression, depth);
        return;
      }
      ts.walkPreorder(body, (node) => {
        // A nested function's returns answer for that function's own value.
        if (node !== body && ts.isFunctionLike(node)) return "skip";
        if (ts.isReturnStatement(node)) fromExpression(node.expression, depth);
        return undefined;
      });
    };

    fromExpression(expression, 0);
  };

  for (const statement of file.statements.nodes) {
    if (ts.isFunctionDeclaration(statement) && isExported(statement)) {
      const name = hasDefaultModifier(statement) ? "default" : statement.name?.text;
      if (name !== undefined) record(statement, name);
      continue;
    }
    if (ts.isVariableStatement(statement) && isExported(statement)) {
      for (const declaration of statement.declarationList.declarations.nodes)
        if (ts.isIdentifier(declaration.name))
          collect(declaration.initializer, declaration.name.text);
      continue;
    }
    if (ts.isExportAssignment(statement)) {
      collect(statement.expression, statement.isExportEquals ? EXPORT_EQUALS : "default");
      continue;
    }
    // `export { open }` re-exports a name this file declares; a re-export
    // from another module's specifier is that module's value.
    if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier === undefined &&
      statement.exportClause !== undefined &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements.nodes) {
        const declaration = localDeclarationOf(element.propertyName ?? element.name, checker);
        const name = element.name.text;
        if (declaration === undefined) continue;
        if (ts.isFunctionDeclaration(declaration)) record(declaration, name);
        else if (ts.isVariableDeclaration(declaration)) collect(declaration.initializer, name);
      }
    }
  }
  return out;
}

/** The symbol a name refers to, or undefined when the checker has none. */
function symbolAt(name: ts.Node, checker: ts.TypeChecker): ts.Symbol | undefined {
  return ts.isIdentifier(name) ? checker.getSymbolAtLocation(name) : undefined;
}

/** Whether a declaration carries an `export` modifier. */
function isExported(node: ts.Node): boolean {
  return (ts.getModifiers(node) ?? []).some(
    (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
  );
}

/** Whether a declaration carries a `default` modifier. */
function hasDefaultModifier(node: ts.Node): boolean {
  return (ts.getModifiers(node) ?? []).some(
    (modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword,
  );
}

/** The module-local declaration a name refers to. A name another file
 * declares is that file's value, which this walk does not follow. */
function localDeclarationOf(name: ts.Node, checker: ts.TypeChecker): ts.Node | undefined {
  if (!ts.isIdentifier(name)) return undefined;
  let symbol = checker.getSymbolAtLocation(name);
  if (symbol === undefined) return undefined;
  if ((symbol.flags & ts.SymbolFlags.Alias) !== 0) symbol = checker.getAliasedSymbol(symbol);
  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
  if (declaration === undefined) return undefined;
  return ts.getSourceFileOfNode(declaration) === ts.getSourceFileOfNode(name)
    ? declaration
    : undefined;
}
