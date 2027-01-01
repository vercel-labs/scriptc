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
 * not guaranteed either, and a field whose declared type names a shape
 * carries the same treatment inside it: the fields the declaration names in a
 * record, in the positions of a tuple, or in each element of an array, however
 * the array is spelled (`T[]`, `readonly T[]`, `ReadonlyArray<T>`). An array
 * and a tuple are both sequences, and a sequence guarantees what its elements
 * do at every index its own positions do not spell: a homogeneous rest tuple
 * (`[T, ...T[]]`), which the IR maps to an array, keeps the element guarantees
 * of the declaration it is widened against. A parameter bound by a
 * destructuring pattern is that same record at the same position, so it widens
 * the same way. A field the declaration types `any` or
 * `unknown` guarantees nothing inside its value, so every field the
 * implementation holds there widens, however deep. Fields the declaration
 * requires keep their declared type, so the module's own documented contract
 * still holds for everything the public surface promises. */

import * as ts from "../ts7/adapter.js";
import { isCjsJsFile, isJsSourceFile } from "../program.js";
import { withoutParenthesesTypeWrappers } from "../outer-expressions.js";
import {
  NAMES_NOTHING_PUBLIC_PARAM_SHAPE,
  type PublicParamField,
  type PublicParamShape,
  publicParamFieldInfo,
} from "../type-mapper.js";

/** How far an exported binding's value is followed through factory calls and
 * returned values to the function it carries (`export const open =
 * factory()`, and a factory of a factory). Naming a binding is not a level:
 * `export const open = factory()` and `const open = factory(); export {
 * open }` start every export root at the same depth. */
const MAX_VALUE_DEPTH = 4;

/** How deep a declared parameter type's nested records contribute field
 * shapes. Recursive declared types stop at the first repeated type. */
const MAX_DECLARED_TYPE_DEPTH = 8;

/** The most type expansions one declaration's collection may spend. A shared
 * type graph reaches a shape once per depth it sits at, but a graph deeper
 * than the bound that runs out of depth on every path is collected once per
 * path, and `k` types per level with a fan-out of `n` has `n` to the `k`
 * paths. Past this budget the collection stops expanding: a type it did not
 * expand guarantees no field, which is the same answer the depth bound gives
 * and the conservative one for every caller (js-public-params.test.ts). */
const MAX_DECLARED_SHAPE_WORK = 8192;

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

/** The shape pairs one intersection has finished. The shapes a declaration
 * collects share the types every path of a type graph reaches, so the same
 * pair of shapes is asked once per path; the memo answers every path after
 * the first. */
type ShapeIntersections = Map<PublicParamShape, Map<PublicParamShape, PublicParamShape>>;

/** The fields both shapes guarantee, and the fields both guarantee inside
 * them. A field only one side names stays unguaranteed, because a caller
 * typed by the other side may leave it absent, and keeps the shape the naming
 * side states inside it: a caller that does supply the field comes from that
 * side, so what it guarantees there still holds, and a position it types `any`
 * or `unknown` keeps widening everything the implementation holds inside. A
 * position either side types `any` or `unknown` guarantees nothing inside it,
 * so the intersection guarantees nothing. Two declared sequences meet in the
 * positions both of them spell and in the shape they both guarantee inside
 * each element; a sequence on one side and a record on the other share
 * nothing inside, so a caller typed by either may leave everything inside
 * unset. */
function intersectPublicParamShapes(
  a: PublicParamShape | null,
  b: PublicParamShape,
): PublicParamShape {
  return intersectShapePair(a, b, new Map());
}

/** `intersectPublicParamShapes`, keeping each pair's answer in `finished` so
 * two shared shapes meet once. */
function intersectShapePair(
  a: PublicParamShape | null,
  b: PublicParamShape,
  finished: ShapeIntersections,
): PublicParamShape {
  if (a === null) return b;
  let byOther = finished.get(a);
  if (byOther === undefined) {
    byOther = new Map();
    finished.set(a, byOther);
  }
  const remembered = byOther.get(b);
  if (remembered !== undefined) return remembered;
  const shape = meetShapes(a, b, finished);
  byOther.set(b, shape);
  return shape;
}

function meetShapes(
  a: PublicParamShape,
  b: PublicParamShape,
  finished: ShapeIntersections,
): PublicParamShape {
  if (a.namesNothing === true || b.namesNothing === true) return NAMES_NOTHING_PUBLIC_PARAM_SHAPE;
  if (a.sequence === true || b.sequence === true) return intersectDeclaredSequences(a, b, finished);
  const fields = new Map<string, PublicParamField>();
  const onlyA = new Map(a.fields);
  for (const [name, info] of b.fields) {
    const other = onlyA.get(name);
    if (other === undefined) {
      fields.set(name, { guaranteed: false, nested: info.nested });
      continue;
    }
    onlyA.delete(name);
    fields.set(name, {
      guaranteed: other.guaranteed && info.guaranteed,
      nested:
        other.nested !== null || info.nested !== null
          ? intersectShapePair(
              other.nested ?? NO_PUBLIC_PARAM_FIELDS,
              info.nested ?? NO_PUBLIC_PARAM_FIELDS,
              finished,
            )
          : null,
    });
  }
  for (const [name, info] of onlyA) fields.set(name, { guaranteed: false, nested: info.nested });
  return { fields };
}

/** What two declared sequences both guarantee. The positions both of them
 * spell meet the way record fields do; a position only one of them spells
 * keeps no entry, because the other arm's elements answer for it and the
 * element shape carries that guarantee. The element shape both of them name
 * inside every element is their intersection, and a sequence that names no
 * field inside its elements (`[string]`, whose one position is a primitive)
 * guarantees nothing inside the other's. A record on either side shares
 * nothing with a sequence, so a caller typed by either may leave everything
 * inside unset. */
function intersectDeclaredSequences(
  a: PublicParamShape,
  b: PublicParamShape,
  finished: ShapeIntersections,
): PublicParamShape {
  if (a.sequence !== true || b.sequence !== true) return NAMES_NOTHING_PUBLIC_PARAM_SHAPE;
  const fields = new Map<string, PublicParamField>();
  const meetOptional = (
    present: PublicParamField,
    fallback: PublicParamShape | undefined,
  ): PublicParamField => ({
    guaranteed: false,
    nested:
      fallback === undefined
        ? present.nested === null
          ? null
          : NAMES_NOTHING_PUBLIC_PARAM_SHAPE
        : intersectShapePair(present.nested ?? NO_PUBLIC_PARAM_FIELDS, fallback, finished),
  });
  for (const [name, info] of a.fields) {
    const other = b.fields.get(name);
    if (other === undefined) {
      fields.set(name, meetOptional(info, b.element));
      continue;
    }
    fields.set(name, {
      guaranteed: info.guaranteed && other.guaranteed,
      nested:
        info.nested !== null || other.nested !== null
          ? intersectShapePair(
              info.nested ?? NO_PUBLIC_PARAM_FIELDS,
              other.nested ?? NO_PUBLIC_PARAM_FIELDS,
              finished,
            )
          : null,
    });
  }
  for (const [name, other] of b.fields) {
    if (a.fields.has(name)) continue;
    fields.set(name, meetOptional(other, a.element));
  }
  const element =
    a.element === undefined && b.element === undefined
      ? undefined
      : a.element === undefined || b.element === undefined
        ? NAMES_NOTHING_PUBLIC_PARAM_SHAPE
        : intersectShapePair(a.element, b.element, finished);
  return element === undefined ? { fields, sequence: true } : { fields, element, sequence: true };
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
  // One collection for the whole declaration: every exported name and
  // overload of it asks about the same shared types.
  const collection: DeclaredShapeCollection = {
    finished: new Map(),
    repeats: 0,
    depthCuts: 0,
    work: 0,
  };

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
        const shape = declaredParamShape(
          checker,
          checker.getTypeOfSymbol(parameters[index]!),
          collection,
        );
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

/** The declared shapes one collection has finished, keyed by the type it
 * collected and the depth that type sat at, with the number of times a
 * collection met a type already under way and the number of times it ran out
 * of depth. A shape collected without meeting either answers the same
 * question under any enclosing types, so a shared type graph reaches it once
 * per depth instead of once per path; one collected while a type was under
 * way, or while a deeper type was cut off, depends on the enclosing path and
 * is not kept. The work counter bounds what that rule's repeated collection
 * can spend (MAX_DECLARED_SHAPE_WORK). */
interface DeclaredShapeCollection {
  readonly finished: Map<ts.Type, Map<number, PublicParamShape | null>>;
  repeats: number;
  depthCuts: number;
  /** The expansions this collection has spent (MAX_DECLARED_SHAPE_WORK). */
  work: number;
}

/** The counter behind `takeDeclaredShapeExpansions`. */
let shapeExpansions = 0;

/** The declared types the collector has expanded since the last call. A
 * shared record type graph must expand each of its types once per depth, not
 * once per path through it (js-public-params.test.ts). */
export function takeDeclaredShapeExpansions(): number {
  const expansions = shapeExpansions;
  shapeExpansions = 0;
  return expansions;
}

/** The record fields one declared parameter type names, and the fields its
 * record fields name. A primitive, array, tuple or callable type names no
 * record field. */
function declaredParamShape(
  checker: ts.TypeChecker,
  type: ts.Type,
  collection: DeclaredShapeCollection,
): PublicParamShape {
  const shape = declaredInnerShape(checker, type, MAX_DECLARED_TYPE_DEPTH, new Set(), collection);
  return shape ?? { fields: new Map() };
}

/** The fields a declared type guarantees inside a value of it: the fields of
 * a record type, the positions of a tuple type, or the element shape of an
 * array type. A type of `any` or `unknown` admits every shape and guarantees
 * no field at any depth, so it widens everything the implementation holds
 * there. Null when the type names no record field at all. */
function declaredInnerShape(
  checker: ts.TypeChecker,
  type: ts.Type,
  depth: number,
  seen: Set<ts.Type>,
  collection: DeclaredShapeCollection,
): PublicParamShape | null {
  if ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0)
    return NAMES_NOTHING_PUBLIC_PARAM_SHAPE;
  return recordShapeOfDeclaredType(checker, type, depth, seen, collection);
}

/** The record fields a declared type names: the fields of a record type, the
 * positions of a tuple type, or the shape of each element of an array type. A
 * caller typed by a union may supply any arm, so a field is present here only
 * when every arm names it, and a field they share is guaranteed only as far
 * as every arm guarantees it. Null when the type names no record field at
 * all. Every path of a shared type graph asks a type and depth once: the
 * first path expands it and the collection answers the rest. */
function recordShapeOfDeclaredType(
  checker: ts.TypeChecker,
  type: ts.Type,
  depth: number,
  seen: Set<ts.Type>,
  collection: DeclaredShapeCollection,
): PublicParamShape | null {
  if (depth < 0) {
    // A type that names no field at any depth answers the same cut-off as it
    // would expanded: only one that would have expanded further can hide a
    // type a later path holds under way.
    if (
      type.isUnionType() ||
      checker.isArrayType(type) ||
      checker.isTupleType(type) ||
      isRecordType(checker, type)
    )
      collection.depthCuts += 1;
    return null;
  }
  // A declared type that contains itself stops at the first repeat, where it
  // guarantees no field.
  if (seen.has(type)) {
    collection.repeats += 1;
    return { fields: new Map() };
  }
  // Past the budget the collection stops expanding. The answer a type of a
  // kind it would have expanded gets is the one it would give for `any`: it
  // guarantees no field but admits every shape, which widens whatever the
  // implementation holds there. Answering null instead would say the type
  // names no field at all, which suppresses a widening the caller's
  // declaration requires and makes the budget's effect depend on what an
  // earlier field spent it on.
  if (collection.work > MAX_DECLARED_SHAPE_WORK) {
    return type.isUnionType() ||
      checker.isArrayType(type) ||
      checker.isTupleType(type) ||
      isRecordType(checker, type)
      ? NAMES_NOTHING_PUBLIC_PARAM_SHAPE
      : null;
  }
  const finished = collection.finished.get(type)?.get(depth);
  if (finished !== undefined) return finished;
  // A shape whose collection met no type under way and never ran out of depth
  // answers the same question under any enclosing types: a type it names that
  // a later path holds under way would have made this collection meet it
  // again, or run out of depth on the way back to this type, and the shape
  // would not have been kept. One that met either depends on the enclosing
  // paths and is collected again.
  const repeats = collection.repeats;
  const depthCuts = collection.depthCuts;
  shapeExpansions += 1;
  collection.work += 1;
  const shape = expandDeclaredType(checker, type, depth, seen, collection);
  if (collection.repeats === repeats && collection.depthCuts === depthCuts) {
    let byDepth = collection.finished.get(type);
    if (byDepth === undefined) {
      byDepth = new Map();
      collection.finished.set(type, byDepth);
    }
    byDepth.set(depth, shape);
  }
  return shape;
}

/** The shape one declared type names at one remaining depth, with each type
 * it reaches asked of `recordShapeOfDeclaredType`. */
function expandDeclaredType(
  checker: ts.TypeChecker,
  type: ts.Type,
  depth: number,
  seen: Set<ts.Type>,
  collection: DeclaredShapeCollection,
): PublicParamShape | null {
  // A union is not a level of record nesting: its arms are collected at the
  // same depth the union sits at.
  if (type.isUnionType()) {
    let shape: PublicParamShape | null = null;
    for (const arm of ts.constituentTypes(type)) {
      const armShape = recordShapeOfDeclaredType(checker, arm, depth, seen, collection);
      if (armShape === null) continue;
      shape = shape === null ? armShape : intersectPublicParamShapes(shape, armShape);
    }
    return shape;
  }
  // An array names the shape inside each of its elements: what a caller
  // typed by the declaration supplies at every index, whether the type is
  // spelled `T[]`, `readonly T[]` or `ReadonlyArray<T>`.
  if (checker.isArrayType(type)) {
    const element = checker.getTypeArguments(type as ts.TypeReference)[0];
    if (element === undefined) return null;
    const elementShape = declaredInnerShape(checker, element, depth - 1, seen, collection);
    return elementShape === null
      ? null
      : { fields: new Map(), element: elementShape, sequence: true };
  }
  // A tuple names its positions the way the IR names them on a tuple shape
  // (`"0".."n-1"`), so a declared element widens the matching position, and
  // every one of its elements is also a position whose shape holds at any
  // index the fixed positions do not spell: the elements of a rest tuple
  // (`[T, ...T[]]`, which the IR maps to an array), and the positions an
  // implementation spells beyond the ones this tuple does.
  if (checker.isTupleType(type)) {
    const elements = checker.getTypeArguments(type as ts.TypeReference);
    if (elements.length === 0) return null;
    seen.add(type);
    const elementFlags = tupleElementFlags(type);
    const fields = new Map<string, PublicParamField>();
    let elementShape: PublicParamShape | undefined;
    let everyElementNamesOne = true;
    for (let index = 0; index < elements.length; index++) {
      const element = elements[index]!;
      const nested = declaredInnerShape(checker, element, depth - 1, seen, collection);
      // A rest element's position is a pattern for every later index, not a
      // position a caller has to fill: only its shape is guaranteed.
      const rest = ((elementFlags?.[index] ?? 0) & ts.ElementFlags.Rest) !== 0;
      fields.set(String(index), {
        guaranteed: !rest && !mayBeUndefinedValue(element),
        nested,
      });
      if (nested === null) everyElementNamesOne = false;
      else if (elementShape !== undefined)
        elementShape = intersectPublicParamShapes(elementShape, nested);
      else elementShape = nested;
    }
    seen.delete(type);
    return everyElementNamesOne && elementShape !== undefined
      ? { fields, element: elementShape, sequence: true }
      : { fields, sequence: true };
  }
  if (!isRecordType(checker, type)) return null;
  seen.add(type);
  const fields = new Map<string, PublicParamField>();
  for (const property of checker.getPropertiesOfType(type)) {
    const propertyType = checker.getTypeOfSymbol(property);
    const guaranteed =
      (property.flags & ts.SymbolFlags.Optional) === 0 && !mayBeUndefinedValue(propertyType);
    fields.set(ts.symbolName(property), {
      guaranteed,
      nested: declaredInnerShape(checker, propertyType, depth - 1, seen, collection),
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

/** The answers one widening search has finished, keyed by the implementation
 * type and the declared shape it was asked about, with the number of times it
 * met a pair already under way. An answer reached without meeting one holds
 * for every path that asks the same pair, so a shared implementation type
 * graph or a shared declared shape graph is walked once per pair instead of
 * once per path. */
interface WideningSearch {
  readonly finished: Map<ts.Type, Map<PublicParamShape, boolean>>;
  repeats: number;
}

/** Whether one of the function's record parameters, at the given position,
 * holds a field (or a nested field, or a sequence element's field) the
 * declaration does not guarantee. `seen` holds the (implementation type,
 * declared shape) pairs under way: a pair that repeats is a back-edge of a
 * declared type that contains itself, which guarantees no field at the
 * repeat, while the same implementation type under another declared shape is
 * a different question and is still asked. */
function needsWidening(
  checker: ts.TypeChecker,
  type: ts.Type,
  shape: PublicParamShape,
  search: WideningSearch = { finished: new Map(), repeats: 0 },
  seen: Map<ts.Type, Set<PublicParamShape>> = new Map(),
): boolean {
  if (type.isUnionType())
    return ts
      .constituentTypes(type)
      .some((part) => needsWidening(checker, part, shape, search, seen));
  const under = seen.get(type);
  if (under?.has(shape) === true) {
    search.repeats += 1;
    return false;
  }
  const finished = search.finished.get(type);
  if (finished !== undefined && finished.has(shape)) return finished.get(shape) === true;
  if (under === undefined) seen.set(type, new Set([shape]));
  else under.add(shape);
  const repeats = search.repeats;
  /** Records the answer for a pair, and leaves `seen` as it found it. An
   * answer that met no pair under way is kept for the next path that asks the
   * same pair. */
  const answer = (needs: boolean): boolean => {
    if (search.repeats === repeats) {
      let byShape = search.finished.get(type);
      if (byShape === undefined) {
        byShape = new Map();
        search.finished.set(type, byShape);
      }
      byShape.set(shape, needs);
    }
    const pairs = seen.get(type);
    if (pairs === undefined) return needs;
    pairs.delete(shape);
    if (pairs.size === 0) seen.delete(type);
    return needs;
  };
  // An array's elements are where the declaration names a shape inside it, or
  // (typing the position `any` or `unknown`) nothing at all.
  if (checker.isArrayType(type)) {
    const elementShape = shape.namesNothing === true ? shape : shape.element;
    if (elementShape === undefined) return answer(false);
    const element = checker.getTypeArguments(type as ts.TypeReference)[0];
    return answer(
      element !== undefined && needsWidening(checker, element, elementShape, search, seen),
    );
  }
  const positions = recordPositions(checker, type);
  if (positions === null) return answer(false);
  // A declared sequence names nothing inside a record and a declared record
  // names nothing inside a sequence: only a matching kind carries shapes.
  if (shape.sequence === true && !checker.isTupleType(type)) return answer(false);
  for (const [name, value] of positions) {
    const info = publicParamFieldInfo(shape, name);
    if (info === undefined || !info.guaranteed) return answer(true);
    if (info.nested !== null && needsWidening(checker, value, info.nested, search, seen))
      return answer(true);
  }
  return answer(false);
}

/** The element flags of a tuple type, read off the type itself or off the
 * tuple it references. */
function tupleElementFlags(type: ts.Type): readonly ts.ElementFlags[] | undefined {
  const reference = type as ts.TupleTypeReference;
  const direct = reference.elementFlags as readonly ts.ElementFlags[] | undefined;
  return direct ?? (reference.getTarget() as ts.TupleType | undefined)?.elementFlags;
}

/** The record positions of a record or tuple type, each with the name a
 * declared shape uses for it: a record's own field names, or `"0".."n-1"` for
 * a tuple, the way the IR names tuple fields. Null for a type that names no
 * position: a primitive, an array, or the empty tuple. */
function recordPositions(checker: ts.TypeChecker, type: ts.Type): [string, ts.Type][] | null {
  if (checker.isTupleType(type)) {
    const elements = checker.getTypeArguments(type as ts.TypeReference);
    if (elements.length === 0) return null;
    return elements.map((element, index): [string, ts.Type] => [String(index), element]);
  }
  if (!isRecordType(checker, type)) return null;
  return checker
    .getPropertiesOfType(type)
    .map((property): [string, ts.Type] => [
      ts.symbolName(property),
      checker.getTypeOfSymbol(property),
    ]);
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

/** The type a parameter is typed with: the type of its name, or the type of
 * the value an object binding pattern destructures. Null for an array
 * binding pattern and for a name the checker cannot type. */
function parameterType(
  checker: ts.TypeChecker,
  parameter: ts.ParameterDeclaration,
): ts.Type | null {
  if (ts.isIdentifier(parameter.name)) {
    const symbol = symbolAt(parameter.name, checker);
    return symbol === undefined ? null : checker.getTypeOfSymbol(symbol);
  }
  // A destructured record parameter binds names out of the record the
  // declaration types at this position; the pattern itself carries that
  // record's type.
  if (ts.isObjectBindingPattern(parameter.name)) return checker.getTypeAtLocation(parameter.name);
  return null;
}

/** The function values each exported name of `file` can carry: an exported
 * function declaration or function-valued binding, and the function
 * expressions or arrows a module-local factory returns for one. A CommonJS
 * module has no export syntax: its `module.exports = value` is the module's
 * own value and `exports.name = value` or `module.exports.name = value` is
 * the module's `name`, which is how its companion `.d.cts`/`.d.ts`
 * declaration spells `export = value` and `export declare function name`.
 * The walk is local to the file, so a factory is reached only when its value
 * is written here. */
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

  const commonjs = isCjsJsFile(file);
  for (const statement of file.statements.nodes) {
    if (commonjs) {
      const assigned = commonjsExportsOf(statement);
      if (assigned.length > 0) {
        for (const exported of assigned) {
          // A method entry is the function value itself; the expression walk
          // only ever records function expressions and arrows.
          if (ts.isMethodDeclaration(exported.value)) record(exported.value, exported.name);
          else collect(exported.value, exported.name);
        }
        continue;
      }
    }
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

/** One value a CommonJS statement exports: the expression it carries, or a
 * method entry of an object literal, which is already the function value. */
type CommonjsExport = { name: string; value: ts.Expression | ts.MethodDeclaration };

/** The exports a CommonJS statement installs: `module.exports = value` is the
 * module's own value (the name a companion declaration spells `export =
 * value`), `exports.name = value` or `module.exports.name = value` is the
 * module's `name`, and an object literal assigned to `module.exports` names
 * each of its own properties, including the methods it declares. */
function commonjsExportsOf(statement: ts.Statement): CommonjsExport[] {
  if (!ts.isExpressionStatement(statement)) return [];
  const assignment = withoutParenthesesTypeWrappers(statement.expression);
  if (!ts.isBinaryExpression(assignment)) return [];
  if (assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return [];
  const target = withoutParenthesesTypeWrappers(assignment.left);
  const value = withoutParenthesesTypeWrappers(assignment.right);
  if (isCommonjsModuleExports(target))
    return exportedObjectMembers(value) ?? [{ name: EXPORT_EQUALS, value }];
  const name = commonjsExportName(target);
  return name === null ? [] : [{ name, value }];
}

/** Whether an expression is exactly `module.exports`. */
function isCommonjsModuleExports(node: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.questionDotToken === undefined &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "module" &&
    ts.isIdentifier(node.name) &&
    node.name.text === "exports"
  );
}

/** The export name `exports.name`, `exports['name']`, `module.exports.name`
 * or `module.exports['name']` installs. Null for any other expression. */
function commonjsExportName(node: ts.Expression): string | null {
  if (ts.isPropertyAccessExpression(node) && node.questionDotToken === undefined) {
    if (!isCommonjsExportsOwner(node.expression) || !ts.isIdentifier(node.name)) return null;
    return node.name.text;
  }
  if (ts.isElementAccessExpression(node) && node.questionDotToken === undefined) {
    const name = node.argumentExpression;
    if (!isCommonjsExportsOwner(node.expression) || name === undefined) return null;
    return ts.isStringLiteral(name) ? name.text : null;
  }
  return null;
}

/** Whether an expression is the `exports` or `module.exports` object a
 * CommonJS export installs a name on. */
function isCommonjsExportsOwner(node: ts.Expression): boolean {
  return (ts.isIdentifier(node) && node.text === "exports") || isCommonjsModuleExports(node);
}

/** The own properties of the object literal a CommonJS module assigns to
 * `module.exports`, each with the value it exports. Null when the value is
 * not an object literal. */
function exportedObjectMembers(value: ts.Expression): CommonjsExport[] | null {
  if (!ts.isObjectLiteralExpression(value)) return null;
  const out: CommonjsExport[] = [];
  for (const property of value.properties.nodes) {
    if (ts.isShorthandPropertyAssignment(property)) {
      const name = property.name;
      if (!ts.isIdentifier(name)) continue;
      out.push({ name: name.text, value: name });
      continue;
    }
    if (ts.isPropertyAssignment(property)) {
      const name = property.name;
      if (!ts.isIdentifier(name)) continue;
      out.push({ name: name.text, value: property.initializer });
      continue;
    }
    if (ts.isMethodDeclaration(property)) {
      const name = property.name;
      if (!ts.isIdentifier(name)) continue;
      out.push({ name: name.text, value: property });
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
  // A shorthand object property's name is also the value it exports, and the
  // checker answers the property symbol for it: the binding the property
  // reads is the shorthand's value symbol.
  const shorthand =
    name.parent !== undefined && ts.isShorthandPropertyAssignment(name.parent)
      ? checker.getShorthandAssignmentValueSymbol(name.parent)
      : undefined;
  return localDeclarationAt(name, shorthand ?? checker.getSymbolAtLocation(name), checker);
}

/** The module-local declaration a symbol names, or undefined when another
 * file declares it. */
function localDeclarationAt(
  at: ts.Node,
  target: ts.Symbol | undefined,
  checker: ts.TypeChecker,
): ts.Node | undefined {
  if (target === undefined) return undefined;
  const symbol =
    (target.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(target) : target;
  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
  if (declaration === undefined) return undefined;
  return ts.getSourceFileOfNode(declaration) === ts.getSourceFileOfNode(at)
    ? declaration
    : undefined;
}
