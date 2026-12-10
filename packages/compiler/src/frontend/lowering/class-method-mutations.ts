import { isErrorPrototypeValue } from "./class-prototypes.js";
import * as ts from "../ts7/adapter.js";
import { withoutParenthesesAssertionsNonNull } from "../outer-expressions.js";
import { literalValues } from "../literal-values.js";
import { isJsSourceFile } from "../program.js";
import { mockMethodTarget } from "./mock-callsites.js";
import { methodNameAncestry } from "./method-name-ancestry.js";
import type { Lowerer } from "./lowerer.js";

/** Members every function value has (Function.prototype and
 * Object.prototype, plus own `length`/`name`/`prototype`). */
const FUNCTION_MEMBER_NAMES = new Set([
  "apply",
  "arguments",
  "bind",
  "call",
  "caller",
  "constructor",
  "hasOwnProperty",
  "isPrototypeOf",
  "length",
  "name",
  "propertyIsEnumerable",
  "prototype",
  "toLocaleString",
  "toString",
  "valueOf",
]);

/** Whether a setPrototypeOf call the census found may give an instance of
 * `info` another prototype (Lowerer.reprototypedClasses). */
export function mayReplacePrototype(
  lowerer: Lowerer,
  info: { decl: ts.Node | null; def: { runtime?: boolean } },
): boolean {
  if (info.def.runtime) return false;
  const facts = lowerer.reprototypedClasses;
  return facts.all || (info.decl !== null && facts.decls.has(info.decl));
}

/** Census observable slots before choosing native calls. Names are shared
 * conservatively across classes: aliases cannot hide a named replacement. */
export function collectClassMethodMutations(
  lowerer: Lowerer,
  files: readonly ts.SourceFile[],
): void {
  const methods = new Set<string>();
  /** Every name a WRITE can route per receiver: the typed methods above and
   * the methods of unchecked JavaScript classes (whose instances a write can
   * shadow, though the native-call proof leaves those files alone). The
   * unknown-key expansion below stays on the typed set: a write under an
   * unknown key in a large unchecked dependency names no class, so folding
   * its whole API into "possibly replaced" would widen every method of every
   * such class into checked-dynamic storage. */
  const knownMethods = new Set<string>();
  const arrowFields = new Set<string>();
  const receiverFields = new Set<string>();
  const computedWrites: {
    key: ts.Expression | undefined;
    receiver: ts.Expression | undefined;
    /** The written element access, when the write has one. */
    target?: ts.ElementAccessExpression;
    site: ts.Node;
  }[] = [];
  const propertyWrites: { target: ts.PropertyAccessExpression; site: ts.Node }[] = [];
  /** `mock.method(object, "name", …)` calls: the mock stores a wrapper in
   * the object's property, so the name is replaced like an assignment to
   * it. */
  const mockWrites: { name: string; receiver: ts.Expression; site: ts.Node }[] = [];
  /** Writes and deletes of a method name through an element access with a
   * known key (`o["m"] = f`, `o[k] = f` with `k: "m" | "n"`), judged like
   * the named writes in propertyWrites. */
  const keyedWrites: {
    name: string;
    receiver: ts.Expression;
    target: ts.ElementAccessExpression;
    site: ts.Node;
  }[] = [];
  const reflection: ts.PropertyAccessExpression[] = [];
  const globals: ts.Identifier[] = [];
  const jsAssignments: (ts.PropertyAccessExpression | ts.ElementAccessExpression)[] = [];
  const computedMethods: ts.Expression[] = [];
  const typedClasses: (ts.ClassDeclaration | ts.ClassExpression)[] = [];
  /** Every class of the program, and the targets of the setPrototypeOf
   * calls the census found (null: a reference to the function that is not
   * a call, or a call without a target). */
  const allClasses: (ts.ClassDeclaration | ts.ClassExpression)[] = [];
  /** Classes declared in unchecked JavaScript files, whose methods the
   * native-call proof skips but whose instances a write can still shadow. */
  const untypedClasses: (ts.ClassDeclaration | ts.ClassExpression)[] = [];
  const prototypeTargets: (ts.Expression | null)[] = [];
  const symbolMethods = new Set<string>();
  let unknownKey: ts.Node | undefined;
  /** Every write with an unknown key: each may install a replacement of any
   * method name, and the key-order witness asks what each one installs. */
  const unknownKeySites: ts.Node[] = [];
  const markUnknownKey = (site: ts.Node): void => {
    unknownKey = site;
    unknownKeySites.push(site);
  };
  let numericKey: ts.Node | undefined;
  let unknownOwnField = false;
  // `sym:iterator` for `Symbol.iterator`: the name a class method declared
  // with a well-known symbol key takes.
  const wellKnownMethodName = (key: ts.Expression): string | null => {
    while (ts.isParenthesizedExpression(key)) key = key.expression;
    if (!ts.isPropertyAccessExpression(key)) return null;
    const member = lowerer.stdlibGlobalMember(key, "Symbol");
    if (member === null || !(lowerer.typeOf(key).flags & ts.TypeFlags.ESSymbolLike)) return null;
    return `sym:${member}`;
  };
  // JavaScript method inference and dynamic class factories keep their
  // existing dispatch contract. The native-call proof applies to typed
  // declarations (including JavaScript files TypeScript checks), while
  // writes in either source language can invalidate it.
  for (const file of files) {
    if (isJsSourceFile(file) && !lowerer.checkedJsFile(file)) continue;
    ts.walkPreorder(file, (node) => {
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) typedClasses.push(node);
      // A LEGACY accessor decorator gets the property's get/set descriptor
      // and may replace either half; the accessor's reads and writes must be
      // able to observe a replaced prototype accessor, so its name becomes an
      // observed property name.
      if (
        (ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) &&
        (ts.isClassDeclaration(node.parent) || ts.isClassExpression(node.parent)) &&
        (ts.isIdentifier(node.name) ||
          ts.isStringLiteralLike(node.name) ||
          ts.isNumericLiteral(node.name)) &&
        ((node as { modifiers?: ts.NodeArray<ts.Node> }).modifiers?.nodes ?? []).some(
          (m) => m.kind === ts.SyntaxKind.Decorator,
        ) &&
        lowerer.legacyDecoratorFiles !== null &&
        lowerer.legacyDecoratorFiles.has(ts.getSourceFileOfNode(node).fileName)
      )
        lowerer.noteMethodAccess(node.name.text, node);
      if (
        !ts.isMethodDeclaration(node) ||
        (!ts.isClassDeclaration(node.parent) && !ts.isClassExpression(node.parent))
      )
        return;
      if (
        ts.isIdentifier(node.name) ||
        ts.isStringLiteralLike(node.name) ||
        ts.isNumericLiteral(node.name)
      ) {
        methods.add(node.name.text);
        knownMethods.add(node.name.text);
        // A LEGACY method decorator runs at the class statement with the
        // member's descriptor and may replace its value (`descriptor.value =
        // wrapper`), so every call of the name must be able to observe a
        // replaced prototype slot. The class lowering emits the definition;
        // this census only widens dispatch.
        const decorated = (
          (node as { modifiers?: ts.NodeArray<ts.Node> }).modifiers?.nodes ?? []
        ).some((m) => m.kind === ts.SyntaxKind.Decorator);
        if (
          decorated &&
          lowerer.legacyDecoratorFiles !== null &&
          lowerer.legacyDecoratorFiles.has(ts.getSourceFileOfNode(node).fileName)
        )
          lowerer.noteMethodAccess(node.name.text, node);
      } else if (ts.isComputedPropertyName(node.name)) computedMethods.push(node.name.expression);
    });
  }
  lowerer.checker.prefetchClassCollection(computedMethods, []);
  for (const key of computedMethods)
    for (const name of literalValues(lowerer.typeOf(key)) ?? []) {
      methods.add(String(name));
      knownMethods.add(String(name));
    }
  const markName = (name: string, site: ts.Node, arrow = false): void => {
    if (name === "prototype" || name === "__proto__") markUnknownKey(site);
    if (knownMethods.has(name)) lowerer.noteMethodAccess(name, site);
    if (!arrow) receiverFields.add(name);
  };
  // Structural types can be live views of class instances. A fresh
  // allocation in a constant binding proves that a dictionary write cannot
  // replace a class method without relying on its declared shape.
  const freshReceiver = (value: ts.Expression): boolean => {
    value = withoutParenthesesAssertionsNonNull(value);
    if (ts.isIdentifier(value)) {
      const symbol = lowerer.checker.getSymbolAtLocation(value);
      const decl = symbol && symbol.declarations[0];
      if (
        !decl ||
        !ts.isVariableDeclaration(decl) ||
        !ts.isIdentifier(decl.name) ||
        !ts.isVariableDeclarationList(decl.parent) ||
        !(decl.parent.flags & ts.NodeFlags.Const) ||
        !decl.initializer
      )
        return false;
      value = withoutParenthesesAssertionsNonNull(decl.initializer);
    }
    if (ts.isObjectLiteralExpression(value) || ts.isArrayLiteralExpression(value)) return true;
    return (
      ts.isCallExpression(value) &&
      ts.isPropertyAccessExpression(value.expression) &&
      lowerer.stdlibGlobalMember(value.expression, "Object") === "create"
    );
  };
  // Whether no function value can inhabit `type`. Primitives qualify, and so
  // do non-callable object types a function is not assignable to: one that
  // requires a property functions lack, a weak (all-optional) type that
  // shares no property with functions (TypeScript's weak-type rule rejects
  // callable sources too), or a dictionary with no properties whose index
  // signatures hold function-free values (functions have no index
  // signature). `seen` stops recursive dictionary types.
  const functionFree = (type: ts.Type, seen: Set<ts.Type> = new Set()): boolean => {
    if (type.isUnionType()) return ts.constituentTypes(type).every((t) => functionFree(t, seen));
    if (
      (type.flags &
        (ts.TypeFlags.StringLike |
          ts.TypeFlags.NumberLike |
          ts.TypeFlags.BooleanLike |
          ts.TypeFlags.BigIntLike |
          ts.TypeFlags.Null |
          ts.TypeFlags.Undefined |
          ts.TypeFlags.ESSymbolLike)) !==
      0
    )
      return true;
    if (
      !(type.flags & ts.TypeFlags.Object) ||
      lowerer.checker.getCallSignatures(type).length > 0 ||
      lowerer.checker.getConstructSignatures(type).length > 0
    )
      return false;
    const properties = lowerer.checker.getPropertiesOfType(type);
    if (properties.length === 0) {
      if (seen.has(type)) return true;
      seen.add(type);
      const indexes = lowerer.checker.getIndexInfosOfType(type);
      return indexes.length > 0 && indexes.every((index) => functionFree(index.type, seen));
    }
    const required = properties.filter(
      (property) => (property.flags & ts.SymbolFlags.Optional) === 0,
    );
    if (required.some((property) => !FUNCTION_MEMBER_NAMES.has(ts.symbolName(property))))
      return true;
    return (
      required.length === 0 &&
      properties.every((property) => !FUNCTION_MEMBER_NAMES.has(ts.symbolName(property)))
    );
  };
  // A string index whose values cannot be functions excludes callable
  // method slots. Class instances have no implicit index signature, so such
  // a dictionary is only a class view when the class declares that index
  // signature, and then every method must be assignable to its value type,
  // or when the dictionary keeps checked identity: it then holds the
  // existing objects it receives, class instances included.
  // A string-keyed dictionary that keeps checked identity holds the
  // existing objects it receives, class instances included, so any write
  // through it can replace a method.
  const dictionaryView = (value: ts.Expression): boolean => {
    const type = lowerer.typeOf(value);
    return (
      lowerer.checker.getPropertiesOfType(type).length === 0 &&
      lowerer.checker
        .getIndexInfosOfType(type)
        .some((index) => (index.keyType.flags & ts.TypeFlags.StringLike) !== 0) &&
      lowerer.classImplementedProtocol(type)
    );
  };
  const functionFreeDictionary = (value: ts.Expression): boolean => {
    const type = lowerer.typeOf(value);
    if (lowerer.classImplementedProtocol(type)) return false;
    return lowerer.checker
      .getIndexInfosOfType(type)
      .some(
        (index) =>
          (index.keyType.flags & ts.TypeFlags.StringLike) !== 0 && functionFree(index.type),
      );
  };
  const literalLoopKeys = (key: ts.Expression): (string | number)[] | null => {
    if (!ts.isIdentifier(key)) return null;
    const symbol = lowerer.checker.getSymbolAtLocation(key);
    const decl = symbol && symbol.declarations[0];
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) return null;
    const list = decl.parent;
    if (!ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Const)) return null;
    const loop = list.parent;
    if (!ts.isForOfStatement(loop) || loop.initializer !== list) return null;
    const values = withoutParenthesesAssertionsNonNull(loop.expression);
    if (!ts.isArrayLiteralExpression(values)) return null;
    const names: (string | number)[] = [];
    for (const value of values.elements.nodes) {
      if (ts.isStringLiteralLike(value)) names.push(value.text);
      else if (ts.isNumericLiteral(value)) names.push(Number(value.text));
      else return null;
    }
    return names;
  };
  const sameBinding = (left: ts.Expression, right: ts.Expression): boolean => {
    left = withoutParenthesesAssertionsNonNull(left);
    right = withoutParenthesesAssertionsNonNull(right);
    if (!ts.isIdentifier(left) || !ts.isIdentifier(right)) return false;
    const symbol = lowerer.checker.getSymbolAtLocation(left);
    return symbol !== undefined && symbol === lowerer.checker.getSymbolAtLocation(right);
  };
  const preservesExistingMethod = (
    key: ts.Expression,
    receiver: ts.Expression,
    site: ts.Node,
  ): boolean => {
    // An immediately guarded insertion cannot replace a method already
    // present on the receiver or its prototype. Restrict the body to this
    // one write so no intervening statement can change either binding.
    const statement = site.parent;
    if (!ts.isExpressionStatement(statement)) return false;
    const branch = statement.parent;
    if (!ts.isIfStatement(branch) || branch.thenStatement !== statement) return false;
    const test = withoutParenthesesAssertionsNonNull(branch.expression);
    if (!ts.isPrefixUnaryExpression(test) || test.operator !== ts.SyntaxKind.ExclamationToken)
      return false;
    const present = withoutParenthesesAssertionsNonNull(test.operand);
    return (
      ts.isBinaryExpression(present) &&
      present.operatorToken.kind === ts.SyntaxKind.InKeyword &&
      sameBinding(key, present.left) &&
      sameBinding(receiver, present.right)
    );
  };
  const deletesOwnEnumerableKey = (
    key: ts.Expression,
    receiver: ts.Expression,
    site: ts.Node,
  ): boolean => {
    if (!ts.isDeleteExpression(site) || !ts.isIdentifier(withoutParenthesesAssertionsNonNull(key)))
      return false;
    const statement = site.parent;
    if (!ts.isExpressionStatement(statement)) return false;
    const loop = statement.parent;
    if (!ts.isForOfStatement(loop) || loop.statement !== statement) return false;
    if (!ts.isVariableDeclarationList(loop.initializer)) return false;
    const decl = loop.initializer.declarations.nodes[0];
    if (!decl || !ts.isIdentifier(decl.name) || !sameBinding(key, decl.name)) return false;
    const keys = withoutParenthesesAssertionsNonNull(loop.expression);
    return (
      ts.isCallExpression(keys) &&
      ts.isPropertyAccessExpression(keys.expression) &&
      lowerer.stdlibGlobalMember(keys.expression, "Object") === "keys" &&
      keys.arguments.nodes.length === 1 &&
      sameBinding(receiver, keys.arguments.nodes[0]!)
    );
  };
  /** A write of the known key `name`: through an element access, a write
   * to a method name is judged like a named write (keyedWrites). */
  const markKeyed = (
    name: string,
    site: ts.Node,
    receiver?: ts.Expression,
    target?: ts.ElementAccessExpression,
  ): void => {
    if (
      receiver &&
      target &&
      knownMethods.has(name) &&
      name !== "prototype" &&
      name !== "__proto__"
    ) {
      receiverFields.add(name);
      keyedWrites.push({ name, receiver, target, site });
    } else markName(name, site);
  };
  const markKey = (
    key: ts.Expression,
    site: ts.Node,
    receiver?: ts.Expression,
    target?: ts.ElementAccessExpression,
  ): void => {
    const value = withoutParenthesesAssertionsNonNull(key);
    if (ts.isStringLiteralLike(value)) markKeyed(value.text, site, receiver, target);
    else if (ts.isNumericLiteral(value))
      markKeyed(String(Number(value.text)), site, receiver, target);
    // The key keeps its assertions: `slots[at as number]` and `slots[at!]`
    // write a number key whatever the type of `at`.
    else computedWrites.push(target ? { key, receiver, target, site } : { key, receiver, site });
  };
  const markFields = (value: ts.Expression, site: ts.Node, receiver?: ts.Expression): void => {
    value = withoutParenthesesAssertionsNonNull(value);
    if (!ts.isObjectLiteralExpression(value)) {
      computedWrites.push({ key: undefined, receiver, site });
      return;
    }
    for (const field of value.properties.nodes) {
      if (ts.isSpreadAssignment(field)) markFields(field.expression, site, receiver);
      else if (field.name && (ts.isIdentifier(field.name) || ts.isStringLiteralLike(field.name)))
        markName(field.name.text, site);
      else if (field.name && ts.isComputedPropertyName(field.name))
        markKey(field.name.expression, site, receiver);
    }
  };
  const markTarget = (target: ts.Expression, site: ts.Node, arrow = false): void => {
    target = withoutParenthesesAssertionsNonNull(target);
    if (ts.isPropertyAccessExpression(target)) {
      const name = target.name.text;
      // A named write to a method name is judged by the written property's
      // type once types are prefetched (see propertyWrites below).
      if (knownMethods.has(name) && name !== "prototype" && name !== "__proto__") {
        if (!arrow) receiverFields.add(name);
        propertyWrites.push({ target, site });
      } else markName(name, site, arrow);
    } else if (ts.isElementAccessExpression(target))
      markKey(target.argumentExpression, site, target.expression, target);
    else if (ts.isArrayLiteralExpression(target)) {
      for (const element of target.elements.nodes) {
        if (ts.isSpreadElement(element)) markTarget(element.expression, site);
        else if (!ts.isOmittedExpression(element)) markTarget(element, site);
      }
    } else if (ts.isObjectLiteralExpression(target)) {
      for (const field of target.properties.nodes) {
        if (ts.isPropertyAssignment(field)) markTarget(field.initializer, site);
        else if (ts.isSpreadAssignment(field)) markTarget(field.expression, site);
      }
    } else if (
      ts.isBinaryExpression(target) &&
      target.operatorToken.kind === ts.SyntaxKind.EqualsToken
    )
      markTarget(target.left, site);
  };
  for (const file of files) {
    const untypedFile = isJsSourceFile(file) && !lowerer.checkedJsFile(file);
    ts.walkPreorder(file, (node) => {
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
        allClasses.push(node);
        if (untypedFile) untypedClasses.push(node);
      }
      // A method of an unchecked JavaScript class is a method Node can call
      // and a write can replace, so a write to its name routes per receiver
      // even though the native-call proof does not cover the file.
      if (
        untypedFile &&
        (ts.isMethodDeclaration(node) ||
          ts.isGetAccessorDeclaration(node) ||
          ts.isSetAccessorDeclaration(node)) &&
        (ts.isClassDeclaration(node.parent) || ts.isClassExpression(node.parent)) &&
        (ts.isIdentifier(node.name) ||
          ts.isStringLiteralLike(node.name) ||
          ts.isNumericLiteral(node.name))
      )
        knownMethods.add(node.name.text);
      if (
        (ts.isPropertyDeclaration(node) ||
          ts.isPropertyAssignment(node) ||
          ts.isMethodDeclaration(node) ||
          ts.isGetAccessorDeclaration(node) ||
          ts.isSetAccessorDeclaration(node)) &&
        ts.isComputedPropertyName(node.name) &&
        // A computed key in an object literal defines a property of the new
        // object, which is not a class instance. Literals passed to
        // Object.assign or Object.defineProperties are judged with their
        // receiver below.
        !ts.isObjectLiteralExpression(node.parent)
      ) {
        markKey(node.name.expression, node);
      }

      if (
        (ts.isPropertyDeclaration(node) ||
          ts.isGetAccessorDeclaration(node) ||
          ts.isSetAccessorDeclaration(node)) &&
        (ts.isIdentifier(node.name) ||
          ts.isStringLiteralLike(node.name) ||
          ts.isNumericLiteral(node.name))
      ) {
        if (
          ts.isPropertyDeclaration(node) &&
          node.initializer &&
          ts.isArrowFunction(withoutParenthesesAssertionsNonNull(node.initializer))
        )
          arrowFields.add(node.name.text);
        else receiverFields.add(node.name.text);
      }
      if (
        (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
        (ts.isIdentifier(node.name) ||
          ts.isStringLiteralLike(node.name) ||
          ts.isNumericLiteral(node.name))
      ) {
        if (
          !ts.isPropertyAssignment(node) ||
          !ts.isArrowFunction(withoutParenthesesAssertionsNonNull(node.initializer))
        )
          receiverFields.add(node.name.text);
      }
      if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.modifiers?.nodes.length)
        receiverFields.add(node.name.text);
      if (
        ts.isMethodDeclaration(node) &&
        (ts.isIdentifier(node.name) ||
          ts.isStringLiteralLike(node.name) ||
          ts.isNumericLiteral(node.name))
      ) {
        receiverFields.add(node.name.text);
      }
      if (ts.isCallExpression(node)) {
        const mock = mockMethodTarget(lowerer, node);
        if (mock) mockWrites.push({ ...mock, site: node });
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      ) {
        markTarget(
          node.left,
          node,
          node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isArrowFunction(withoutParenthesesAssertionsNonNull(node.right)),
        );
        if (
          isJsSourceFile(file) &&
          node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          (ts.isPropertyAccessExpression(node.left) ||
            (ts.isElementAccessExpression(node.left) &&
              ts.isStringLiteralLike(node.left.argumentExpression)))
        )
          jsAssignments.push(node.left);
      }
      if (ts.isDeleteExpression(node)) markTarget(node.expression, node);
      if (
        (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken ||
          node.operator === ts.SyntaxKind.MinusMinusToken)
      )
        markTarget(node.operand, node);
      if (
        (ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
        !ts.isVariableDeclarationList(node.initializer) &&
        node.initializer.kind !== ts.SyntaxKind.MissingDeclaration
      )
        markTarget(node.initializer, node);
      if (ts.isPropertyAccessExpression(node) && isErrorPrototypeValue(lowerer, node))
        lowerer.errorPrototypeValues = true;
      // `C.prototype.m = <non-async function>` replaces an async method with
      // a synchronous one: a call through the slot answers the replacement's
      // value, not a promise.
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(node.left) &&
        ts.isPropertyAccessExpression(node.left.expression) &&
        node.left.expression.name.text === "prototype"
      ) {
        const rhs = withoutParenthesesAssertionsNonNull(node.right);
        const asynchronous =
          (ts.isFunctionExpression(rhs) ||
            ts.isArrowFunction(rhs) ||
            ts.isMethodDeclaration(rhs)) &&
          rhs.modifiers?.nodes.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ===
            true;
        if (!asynchronous) lowerer.prototypeMethodSyncReplaced.add(node.left.name.text);
      }
      // A heritage evaluated at run time may be Error, which links the
      // class's instances to Error.prototype.
      if (
        (ts.isClassDeclaration(node) || ts.isClassExpression(node)) &&
        runtimeHeritage(lowerer, node)
      )
        lowerer.errorPrototypeValues = true;
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const base = withoutParenthesesAssertionsNonNull(node.expression);
        const prototype =
          (ts.isPropertyAccessExpression(base) && base.name.text === "prototype") ||
          (ts.isElementAccessExpression(base) &&
            ts.isStringLiteralLike(base.argumentExpression) &&
            base.argumentExpression.text === "prototype");
        // `Object.prototype.toString.call(value)` calls the builtin and
        // keeps no reference to it, so it replaces nothing.
        const builtinCall =
          ts.isPropertyAccessExpression(node) &&
          ts.isPropertyAccessExpression(base) &&
          ts.isIdentifier(withoutParenthesesAssertionsNonNull(base.expression)) &&
          lowerer.isStdlibGlobal(
            withoutParenthesesAssertionsNonNull(base.expression) as ts.Identifier,
            "Object",
          ) &&
          ts.isPropertyAccessExpression(node.parent) &&
          node.parent.expression === node &&
          (node.parent.name.text === "call" || node.parent.name.text === "apply") &&
          ts.isCallExpression(node.parent.parent) &&
          node.parent.parent.expression === node.parent;
        if (prototype && !builtinCall) {
          if (ts.isPropertyAccessExpression(node)) lowerer.noteMethodAccess(node.name.text, node);
          else if (ts.isStringLiteralLike(node.argumentExpression))
            lowerer.noteMethodAccess(node.argumentExpression.text, node);
          else markKey(node.argumentExpression, node);
        }
      }
      // Extracted reflection functions and aliases of Object/Reflect can
      // mutate arbitrary names. Direct calls below retain precise keys.
      if (ts.isIdentifier(node) && (node.text === "Object" || node.text === "Reflect"))
        globals.push(node);
      if (
        ts.isPropertyAccessExpression(node) &&
        [
          "setPrototypeOf",
          "defineProperty",
          "set",
          "deleteProperty",
          "defineProperties",
          "assign",
        ].includes(node.name.text)
      )
        reflection.push(node);
    });
  }
  // The census crosses deferred bodies. Batch only the binding and key
  // queries it actually needs instead of eagerly querying every identifier.
  lowerer.checker.prefetchClassCollection(
    jsAssignments.flatMap((access) =>
      ts.isElementAccessExpression(access) ? [access.expression] : [],
    ),
    jsAssignments.flatMap((access) => (ts.isPropertyAccessExpression(access) ? [access.name] : [])),
  );
  for (const access of jsAssignments) {
    const name = ts.isPropertyAccessExpression(access)
      ? access.name.text
      : (access.argumentExpression as ts.StringLiteral).text;
    const symbol = ts.isPropertyAccessExpression(access)
      ? lowerer.checker.getSymbolAtLocation(access.name)
      : lowerer.checker.getPropertyOfType(lowerer.typeOf(access.expression), name);
    if (symbol && symbol.declarations.some(ts.isMethodDeclaration))
      lowerer.noteMethodAccess(name, access);
  }
  lowerer.checker.prefetchSymbolRoots([...globals, ...reflection]);
  for (const node of globals) {
    const stdlibObject = lowerer.isStdlibGlobal(node, "Object");
    const stdlibReflect = lowerer.isStdlibGlobal(node, "Reflect");
    if (!stdlibObject && !stdlibReflect) continue;
    // Any reference to Object or Reflect can reach a prototype-creating or
    // prototype-changing operation, including through an alias
    // (`const getProto = Reflect.getPrototypeOf`): the instanceof fast path
    // is only sound when the program names neither global at all.
    lowerer.errorPrototypeValues = true;
    if (!ts.isPropertyAccessExpression(node.parent) || node.parent.expression !== node)
      markUnknownKey(node);
  }
  for (const node of reflection) {
    const objectMethod = lowerer.stdlibGlobalMember(node, "Object");
    const reflectMethod = lowerer.stdlibGlobalMember(node, "Reflect");
    if (objectMethod === "setPrototypeOf" || reflectMethod === "setPrototypeOf") {
      markUnknownKey(node);
      const call = node.parent;
      const target =
        ts.isCallExpression(call) && call.expression === node ? call.arguments.nodes[0] : undefined;
      prototypeTargets.push(target && !ts.isSpreadElement(target) ? target : null);
    }
    const single =
      objectMethod === "defineProperty" ||
      reflectMethod === "defineProperty" ||
      reflectMethod === "set" ||
      reflectMethod === "deleteProperty";
    const multiple = objectMethod === "defineProperties" || objectMethod === "assign";
    if (!single && !multiple) continue;
    const call = node.parent;
    if (!ts.isCallExpression(call) || call.expression !== node) {
      markUnknownKey(node);
      continue;
    }
    const receiver = call.arguments.nodes[0];
    const receiverNode =
      receiver !== undefined && !ts.isSpreadElement(receiver)
        ? withoutParenthesesAssertionsNonNull(receiver)
        : null;
    const prototypeTarget =
      receiverNode !== null &&
      ts.isPropertyAccessExpression(receiverNode) &&
      receiverNode.name.text === "prototype";
    // Every name a definition on a class's prototype writes may replace an
    // accessor or a method there, which the instances' compiled dispatch
    // must observe (a read or write through the prototype view).
    const notePrototypeKeys = (value: ts.Expression | undefined): void => {
      if (!prototypeTarget || value === undefined) return;
      const map = withoutParenthesesAssertionsNonNull(value);
      if (!ts.isObjectLiteralExpression(map)) return;
      for (const field of map.properties.nodes) {
        if (ts.isSpreadAssignment(field) || !field.name) continue;
        const name = field.name;
        if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name))
          lowerer.noteMethodAccess(
            ts.isNumericLiteral(name) ? String(Number(name.text)) : name.text,
            call,
          );
      }
    };
    if (single && prototypeTarget && call.arguments.nodes[1]) {
      const key = withoutParenthesesAssertionsNonNull(call.arguments.nodes[1]);
      if (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key))
        lowerer.noteMethodAccess(String(key.text), call);
    }
    // A descriptor defined on an INSTANCE (Object.defineProperty(obj, "x",
    // …)) makes `x` an own property: a compiled accessor write of that name
    // must consult the instance's own descriptor before the class's
    // prototype setter, as Node's [[Set]] does.
    if (single && !prototypeTarget && call.arguments.nodes[1]) {
      const key = withoutParenthesesAssertionsNonNull(call.arguments.nodes[1]);
      if (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key))
        lowerer.noteMethodAccess(String(key.text), call);
    }
    if (single && call.arguments.nodes[1]) markKey(call.arguments.nodes[1], call, receiver);
    else if (objectMethod === "defineProperties" && call.arguments.nodes[1]) {
      notePrototypeKeys(call.arguments.nodes[1]);
      markFields(call.arguments.nodes[1], call, receiver);
    } else if (objectMethod === "assign")
      for (const source of call.arguments.nodes.slice(1)) {
        notePrototypeKeys(source);
        markFields(source, call, receiver);
      }
  }
  lowerer.checker.prefetchClassCollection(
    computedWrites.flatMap((write) => [
      ...(write.key ? [write.key] : []),
      ...(write.receiver ? [write.receiver] : []),
    ]),
    computedWrites.flatMap((write) => [
      ...(write.key ? [write.key] : []),
      ...(write.receiver ? [write.receiver] : []),
    ]),
  );
  // Instance types of the typed classes that have method `name` (declared or
  // inherited), or null when one of them cannot be judged by assignability:
  // a generic class (an instantiation may fit where the declaration does not)
  // or an anonymous class with a base or its own such method.
  const ownerTypes = new Map<string, ts.Type[] | null>();
  type ClassNode = ts.ClassDeclaration | ts.ClassExpression;
  /** The class a class extends: the class declaration its heritage expression
   * resolves to. Memoized: the ancestry query and the reachability walk both
   * ask for the same links repeatedly. */
  const baseCache = new Map<ClassNode, ClassNode | undefined>();
  const classOfBase = (cls: ClassNode): ClassNode | undefined => {
    const memo = baseCache.get(cls);
    if (memo !== undefined || baseCache.has(cls)) return memo;
    const resolve = (): ClassNode | undefined => {
      for (const clause of cls.heritageClauses?.nodes ?? []) {
        if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
        const type = clause.types.nodes[0];
        if (type === undefined) return undefined;
        let expression = type.expression;
        if (expression === undefined) return undefined;
        while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
        // `Sub`, `mod.Sub` and `mod.ns.Sub` all name the class through their
        // final identifier; an import binding is an alias the checker must
        // resolve to the class declaration in its own file.
        const nameNode = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
        if (!ts.isIdentifier(nameNode)) return undefined;
        let symbol = lowerer.checker.getSymbolAtLocation(nameNode);
        if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0)
          symbol = lowerer.checker.getAliasedSymbol(symbol);
        const declaration = symbol?.valueDeclaration;
        if (
          declaration !== undefined &&
          (ts.isClassDeclaration(declaration) || ts.isClassExpression(declaration))
        )
          return declaration;
        // A CommonJS export table (`module.exports = { Greeter }`) resolves
        // the import alias to the export entry, not the class, and the
        // heritage expression's type may carry no class symbol: ask the
        // checker for the class's own declared type and take its first base
        // type. That names the superclass declaration in its own file
        // regardless of how the heritage expression was written.
        const ownSymbol = classSymbol(cls);
        if (ownSymbol !== undefined) {
          const declared = lowerer.checker.getDeclaredTypeOfSymbol(ownSymbol);
          const target = declared.isTypeReference() ? (declared.getTarget() ?? declared) : declared;
          if (target?.isClassOrInterface()) {
            const base = lowerer.checker.getBaseTypes(target)[0];
            const baseSymbol = base?.getSymbol();
            const baseDeclaration = baseSymbol?.declarations?.find(
              (d): d is ts.ClassDeclaration | ts.ClassExpression =>
                ts.isClassDeclaration(d) || ts.isClassExpression(d),
            );
            if (baseDeclaration !== undefined) return baseDeclaration;
          }
        }
      }
      return undefined;
    };
    const resolved = resolve();
    baseCache.set(cls, resolved);
    return resolved;
  };
  /** The class's own symbol. A class expression need not have a name
   * (`const C = class { ... }`, `module.exports = class { ... }`), so the
   * declaration node itself — then its constructor type — answers the symbol
   * a name would otherwise provide. */
  const classSymbol = (cls: ClassNode): ts.Symbol | undefined =>
    (cls.name ? lowerer.checker.getSymbolAtLocation(cls.name) : undefined) ??
    lowerer.checker.getSymbolAtLocation(cls) ??
    lowerer.checker.getTypeAtLocation(cls).getSymbol();
  /** The method-like names the class declares itself. */
  const declaredMethodNames = (cls: ClassNode): string[] => {
    const names: string[] = [];
    for (const member of cls.members.nodes) {
      if (
        !(
          ts.isMethodDeclaration(member) ||
          ts.isGetAccessorDeclaration(member) ||
          ts.isSetAccessorDeclaration(member) ||
          ts.isPropertyDeclaration(member)
        )
      )
        continue;
      if (!(ts.isIdentifier(member.name) || ts.isStringLiteralLike(member.name))) continue;
      const text = member.name.text;
      // Accessors are keyed by their half, as ClassInfo spells them; a bare
      // property name would make a plain field of that name look like a
      // replaceable method.
      names.push(
        ts.isGetAccessorDeclaration(member)
          ? `get:${text}`
          : ts.isSetAccessorDeclaration(member)
            ? `set:${text}`
            : text,
      );
    }
    return names;
  };
  /** The method names a class declares or inherits. The inherited names are
   * not stored per class: a chain whose classes each declare one unique member
   * would retain a full inherited set at every link, quadratic work and memory
   * over a graph that is linear. The index keeps each class's own declarations
   * and its superclass links, and a query descends from the classes declaring
   * the name to the classes that inherit it. It is built on the first query,
   * since only a write that can replace an unchecked class's method needs it. */
  const untypedMethodAncestry = methodNameAncestry(
    untypedClasses,
    classOfBase,
    declaredMethodNames,
  );
  const methodOwners = (name: string): ts.Type[] | null => {
    const cached = ownerTypes.get(name);
    if (cached !== undefined) return cached;
    let owners: ts.Type[] | null = [];
    for (const cls of typedClasses) {
      const symbol = classSymbol(cls);
      if (!symbol) {
        const declares = cls.members.nodes.some(
          (member) =>
            ts.isMethodDeclaration(member) &&
            ts.isIdentifier(member.name) &&
            member.name.text === name,
        );
        if (declares || cls.heritageClauses !== undefined) owners = null;
        if (owners === null) break;
        continue;
      }
      const type = lowerer.checker.getDeclaredTypeOfSymbol(symbol);
      const property = lowerer.checker.getPropertyOfType(type, name);
      if (!property || !property.declarations.some(ts.isMethodDeclaration)) continue;
      if (cls.typeParameters !== undefined && cls.typeParameters.nodes.length > 0) {
        owners = null;
        break;
      }
      owners.push(type);
    }
    // A class from an unchecked JavaScript file can have the method too — its
    // own declaration, or one it inherits (a subclass that adds its own field
    // and shadows the inherited method declares no method itself). A write onto
    // one of its instances replaces the method Node calls, even though the
    // native-call proof leaves those files alone.
    if (owners !== null) {
      const holders = untypedMethodAncestry.holdersOf(name);
      for (const cls of untypedClasses) {
        if (!holders.has(cls)) continue;
        const symbol = classSymbol(cls);
        if (!symbol || (cls.typeParameters !== undefined && cls.typeParameters.nodes.length > 0)) {
          owners = null;
          break;
        }
        owners.push(lowerer.checker.getDeclaredTypeOfSymbol(symbol));
      }
    }
    ownerTypes.set(name, owners);
    return owners;
  };
  // The type a write's receiver can hold: `this` in an instance member of a
  // class is an instance of that class (or a subclass); `this` elsewhere,
  // other type parameters, `any` and `unknown` answer null.
  const receiverType = (receiver: ts.Expression): ts.Type | null => {
    receiver = withoutParenthesesAssertionsNonNull(receiver);
    if (receiver.kind === ts.SyntaxKind.ThisKeyword) {
      let member: ts.Node = receiver;
      while (
        member.parent &&
        !ts.isClassDeclaration(member.parent) &&
        !ts.isClassExpression(member.parent)
      ) {
        if (ts.isFunctionDeclaration(member) || ts.isFunctionExpression(member)) return null;
        member = member.parent;
      }
      const cls = member.parent;
      if (!cls || !(ts.isClassDeclaration(cls) || ts.isClassExpression(cls))) return null;
      if (ts.isConstructorDeclaration(member)) {
        // The constructor's `this` is the instance.
      } else if (
        ts.isMethodDeclaration(member) ||
        ts.isPropertyDeclaration(member) ||
        ts.isGetAccessorDeclaration(member) ||
        ts.isSetAccessorDeclaration(member)
      ) {
        if (
          member.modifiers?.nodes.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword)
        )
          return null;
      } else return null;
      const symbol = classSymbol(cls);
      return symbol ? lowerer.checker.getDeclaredTypeOfSymbol(symbol) : null;
    }
    const type = lowerer.typeOf(receiver);
    if (type.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Any | ts.TypeFlags.Unknown))
      return null;
    return type;
  };
  // The classes whose instances a setPrototypeOf call may reprototype: every
  // class whose instances its target's type admits, or all of them for a
  // target `receiverType` cannot judge.
  for (const target of prototypeTargets) {
    const type = target ? receiverType(target) : null;
    if (type === null) {
      lowerer.reprototypedClasses.all = true;
      break;
    }
    for (const cls of allClasses) {
      const symbol = classSymbol(cls);
      if (!symbol) {
        lowerer.reprototypedClasses.decls.add(cls);
        continue;
      }
      if (lowerer.checker.isTypeAssignableTo(lowerer.checker.getDeclaredTypeOfSymbol(symbol), type))
        lowerer.reprototypedClasses.decls.add(cls);
    }
  }
  // A function-typed write shadows a method only on an object that has the
  // method: an instance of a class with method `name` that the receiver's
  // type admits. Without one (a callback field of an unrelated class that
  // happens to share the name), the write leaves every method in place.
  const methodOwnerCanInhabit = (receiver: ts.Expression, name: string): boolean => {
    const owners = methodOwners(name);
    const type = receiverType(receiver);
    if (owners === null || type === null) return true;
    return owners.some((owner) => lowerer.checker.isTypeAssignableTo(owner, type));
  };
  // A named write can replace a method only when the written property can
  // hold a function: a class instance seen through the receiver's type must
  // have its method assignable to that property's type. Data fields (an AST
  // node, a string, a JSON record) cannot shadow a same-named method of an
  // unrelated class, so they stay out of the observed-slot census.
  lowerer.checker.prefetchClassCollection(
    propertyWrites.map((write) => write.target),
    [],
  );
  for (const { target, site } of propertyWrites) {
    const name = target.name.text;
    if (
      !dictionaryView(target.expression) &&
      (functionFree(lowerer.typeOf(target)) || !methodOwnerCanInhabit(target.expression, name))
    )
      continue;
    if (lowerer.prototypeMethodAccesses.has(name)) lowerer.noteMethodSite(name, site);
    else lowerer.noteMethodAccess(name, site);
  }
  for (const { key, receiver, target, site } of computedWrites) {
    // A class method declared with a well-known symbol key is not a write;
    // any other write with one can replace that method.
    const symbolName = key ? wellKnownMethodName(withoutParenthesesAssertionsNonNull(key)) : null;
    if (symbolName) {
      const declaration =
        (ts.isMethodDeclaration(site) ||
          ts.isGetAccessorDeclaration(site) ||
          ts.isSetAccessorDeclaration(site)) &&
        (ts.isClassDeclaration(site.parent) || ts.isClassExpression(site.parent));
      if (declaration) symbolMethods.add(symbolName);
      else lowerer.replacedSymbolMethods.add(symbolName);
      continue;
    }
    const type = key ? lowerer.typeOf(key) : undefined;
    const names =
      type &&
      (literalValues(type) ??
        (key ? literalLoopKeys(withoutParenthesesAssertionsNonNull(key)) : null));
    if (names) {
      for (const name of names) markKeyed(String(name), site, receiver, target);
      continue;
    }
    if (key && receiver && preservesExistingMethod(key, receiver, site)) continue;
    if (key && receiver && deletesOwnEnumerableKey(key, receiver, site)) {
      // Class methods are non-enumerable prototype properties. Own callback
      // fields remain observable, so this proof does not certify those.
      unknownOwnField = true;
      continue;
    }
    // A string index whose values cannot be functions excludes callable
    // method slots. Unlike structural interfaces, it cannot be a live
    // class-method view.
    if (receiver && (freshReceiver(receiver) || functionFreeDictionary(receiver))) continue;
    const flags = type?.flags ?? ts.TypeFlags.Unknown;
    if (flags & ts.TypeFlags.NumberLike) {
      // Numeric writes can replace numeric names but not ordinary names.
      numericKey = site;
    } else if (!(flags & ts.TypeFlags.ESSymbolLike)) {
      markUnknownKey(site);
    }
  }
  lowerer.checker.prefetchClassCollection(
    keyedWrites.flatMap((write) => [write.target, write.receiver]),
    [],
  );
  for (const { name, receiver, target, site } of keyedWrites) {
    if (
      !dictionaryView(receiver) &&
      (functionFree(lowerer.typeOf(target)) || !methodOwnerCanInhabit(receiver, name))
    )
      continue;
    if (lowerer.prototypeMethodAccesses.has(name)) lowerer.noteMethodSite(name, site);
    else lowerer.noteMethodAccess(name, site);
  }
  // A mock on a class instance or on a class's prototype object replaces
  // that method for the class's compiled calls: the call sites must be able
  // to observe the property the mock writes.
  for (const { name, receiver, site } of mockWrites) {
    const base = withoutParenthesesAssertionsNonNull(receiver);
    const prototype = ts.isPropertyAccessExpression(base) && base.name.text === "prototype";
    if (!prototype && !methodOwnerCanInhabit(receiver, name)) continue;
    if (lowerer.prototypeMethodAccesses.has(name)) lowerer.noteMethodSite(name, site);
    else lowerer.noteMethodAccess(name, site);
  }
  if (numericKey) {
    for (const name of [...methods, ...arrowFields]) {
      if (String(Number(name)) === name) markName(name, numericKey);
    }
  }
  if (unknownKey) {
    // A write under a runtime-computed key can reach a class instance
    // through any subclass of it as well: when an instance of some class C
    // can be the receiver, every unchecked JavaScript class in C's
    // prototype chain can have its methods replaced. Add those classes'
    // names for this case only; computed writes on unrelated values keep
    // the narrower per-name routing (a large dependency's API is not
    // widened wholesale).
    const uncheckedSet = new Set<ts.Node>(untypedClasses);
    const instanceTypes = new Map<ts.Node, ts.Type | null>();
    const instanceTypeOf = (cls: ts.ClassDeclaration | ts.ClassExpression): ts.Type | null => {
      if (instanceTypes.has(cls)) return instanceTypes.get(cls) ?? null;
      const symbol = classSymbol(cls);
      const type = symbol ? lowerer.checker.getDeclaredTypeOfSymbol(symbol) : null;
      instanceTypes.set(cls, type);
      return type;
    };
    const addUncheckedMethods = (cls: ts.ClassDeclaration | ts.ClassExpression): void => {
      for (const member of cls.members.nodes) {
        if (
          !(
            ts.isMethodDeclaration(member) ||
            ts.isGetAccessorDeclaration(member) ||
            ts.isSetAccessorDeclaration(member)
          )
        )
          continue;
        if (
          ts.isIdentifier(member.name) ||
          ts.isStringLiteralLike(member.name) ||
          ts.isNumericLiteral(member.name)
        )
          methods.add(member.name.text);
      }
    };
    const addAllUnchecked = (): void => {
      for (const cls of untypedClasses) addUncheckedMethods(cls);
    };
    for (const write of computedWrites) {
      if (write.receiver === undefined) {
        addAllUnchecked();
        continue;
      }
      const type = receiverType(write.receiver);
      // An any/unknown receiver can hold an instance of any class.
      if (type === null) {
        addAllUnchecked();
        continue;
      }
      for (const candidate of allClasses) {
        const instance = instanceTypeOf(candidate);
        if (instance === null || !lowerer.checker.isTypeAssignableTo(instance, type)) continue;
        // Unchecked JavaScript may declare cyclic heritage in code that never
        // runs (`class A extends B {} class B extends A {}`). Stop at a class
        // already on this walk: every class visited, each member of a cycle
        // included, is reachable from the receiver, so its unchecked methods
        // join the census (fail closed) and the walk still terminates.
        const visited = new Set<ts.ClassDeclaration | ts.ClassExpression>();
        for (
          let ancestor: ts.ClassDeclaration | ts.ClassExpression | undefined = candidate;
          ancestor !== undefined && !visited.has(ancestor);
          ancestor = classOfBase(ancestor)
        ) {
          visited.add(ancestor);
          if (uncheckedSet.has(ancestor)) addUncheckedMethods(ancestor);
        }
      }
    }
    for (const method of methods) {
      lowerer.prototypeMethodAccesses.set(method, unknownKey);
      for (const site of unknownKeySites) lowerer.noteMethodSite(method, site);
    }
    for (const method of symbolMethods) lowerer.replacedSymbolMethods.add(method);
  }
  if (!unknownKey && !unknownOwnField)
    for (const field of arrowFields) {
      if (!receiverFields.has(field)) lowerer.receiverFreeCallbackFields.add(field);
    }
}

/** Whether a class's `extends` expression is a value computed at run time:
 * anything other than a name of a class declaration or of a builtin
 * constructor (`extends Parent` over `const Parent = params.Parent ?? Object`,
 * `extends make()`). */
function runtimeHeritage(
  lowerer: Lowerer,
  node: ts.ClassDeclaration | ts.ClassExpression,
): boolean {
  const heritage = node.heritageClauses?.nodes.find(
    (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
  )?.types?.nodes[0]?.expression;
  if (heritage === undefined) return false;
  if (!ts.isIdentifier(heritage) && !ts.isPropertyAccessExpression(heritage)) return true;
  let symbol = lowerer.checker.getSymbolAtLocation(heritage);
  if (symbol === undefined) return true;
  if (symbol.flags & ts.SymbolFlags.Alias) symbol = lowerer.checker.getAliasedSymbol(symbol);
  return !(symbol.flags & ts.SymbolFlags.Class) && !lowerer.isStdlibSymbol(symbol);
}
