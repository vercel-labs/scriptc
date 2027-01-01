import { isErrorPrototypeValue } from "./class-prototypes.js";
import * as ts from "../ts7/adapter.js";
import { withoutParenthesesAssertionsNonNull } from "../outer-expressions.js";
import { literalValues } from "../literal-values.js";
import { isJsSourceFile } from "../program.js";
import { npmPackageNameOf } from "../workspace-registry.js";
import { isCheckerPanic } from "../../diagnostics/diagnostic.js";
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

/** Every assignment operator: a slot written by one of these takes the
 * operator's result, not a fresh allocation. */
const ASSIGNMENT_OPERATORS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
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

/** Whether every use of an identifier is reading or writing a member of the
 * object it names, or asking its type: the uses that keep a fresh allocation
 * provably unshared. Any other use hands the object to other code. */
function memberOrTypeofUse(reference: ts.Identifier): boolean {
  let node: ts.Node = reference;
  for (;;) {
    const parent = node.parent;
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isTypeAssertion(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isNonNullExpression(parent)
    ) {
      node = parent;
      continue;
    }
    return (
      ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
        parent.expression === node) ||
      ts.isTypeOfExpression(parent)
    );
  }
}

/** Census observable slots before choosing native calls. Names are shared
 * conservatively across classes: aliases cannot hide a named replacement. */
export function collectClassMethodMutations(
  lowerer: Lowerer,
  files: readonly ts.SourceFile[],
): void {
  const methods = new Set<string>();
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
  /** Keys a reflective definition (Object.defineProperty/defineProperties,
   * Reflect.defineProperty) installs on a class instance: a literal or
   * literal-typed name, or "*" for one the compiler cannot name. The
   * receiver type is resolved after `receiverType` exists; a null receiver
   * is a definition whose target type leaves no bound. */
  const definedInstanceKeys: { name: string; receiver: ts.Expression | null }[] = [];
  const globals: ts.Identifier[] = [];
  /** Every identifier reference the census walked that is not a member access
   * or a typeof operand, by name: these are the uses that can hand a binding
   * to other code (freshReceiver). */
  const referencesByName = new Map<string, ts.Identifier[]>();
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
  /** Every write with an unknown key: each may install a replacement of a
   * method name the receiver's type admits, and the key-order witness asks
   * what each one installs. Without a receiver the write may reach any
   * class. */
  const unknownKeySites: { site: ts.Node; receiver: ts.Expression | undefined }[] = [];
  const markUnknownKey = (site: ts.Node, receiver?: ts.Expression): void => {
    unknownKey = site;
    unknownKeySites.push({ site, receiver });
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
      if (ts.isIdentifier(node) && !memberOrTypeofUse(node)) {
        const references = referencesByName.get(node.text);
        if (references === undefined) referencesByName.set(node.text, [node]);
        else references.push(node);
      }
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
    for (const name of literalValues(lowerer.typeOf(key)) ?? []) methods.add(String(name));
  const markName = (name: string, site: ts.Node, arrow = false): void => {
    if (name === "prototype" || name === "__proto__") markUnknownKey(site);
    if (methods.has(name)) lowerer.noteMethodAccess(name, site);
    if (!arrow) receiverFields.add(name);
  };
  // Structural types can be live views of class instances. A fresh
  // allocation in a constant binding proves that a dictionary write cannot
  // replace a class method without relying on its declared shape.
  // A reference to the binding that is not a member access hands the object
  // to code the census cannot see, and a helper that receives it can install a
  // member under any key (`any` types a parameter loosely enough), so a
  // binding that escaped proves nothing.
  const escapesBinding = (name: ts.Identifier): boolean => {
    const symbol = lowerer.checker.getSymbolAtLocation(name);
    if (symbol === undefined) return true;
    const candidates = referencesByName.get(name.text);
    if (candidates === undefined) return true;
    for (const reference of candidates) {
      if (reference === name) continue;
      if (lowerer.checker.getSymbolAtLocation(reference) !== symbol) continue;
      if (!memberOrTypeofUse(reference)) return true;
    }
    return false;
  };
  const freshReceiver = (value: ts.Expression): boolean => {
    value = withoutParenthesesAssertionsNonNull(value);
    let escaped = false;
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
      escaped = escapesBinding(decl.name);
      value = withoutParenthesesAssertionsNonNull(decl.initializer);
    }
    if (escaped) return false;
    if (ts.isObjectLiteralExpression(value) || ts.isArrayLiteralExpression(value)) return true;
    return (
      ts.isCallExpression(value) &&
      ts.isPropertyAccessExpression(value.expression) &&
      lowerer.stdlibGlobalMember(value.expression, "Object") === "create"
    );
  };
  // An untyped package's slot (`this.tokens.links`) is `any`, yet the program
  // writes it once, from `Object.create(null)`: every value the slot holds is
  // a fresh dictionary, so no class instance can flow to a write through it.
  // The proof is keyed by the bindings a receiver reads through (the variable
  // or property members the checker resolves), never by the property path's
  // text: an alias of the owner resolves to the same member, and a path the
  // checker cannot name gets no exemption. A slot stays fresh only while
  // every write to it stores a fresh allocation (or reads another fresh
  // binding); a non-fresh write drops it, and aliasing a binding in the
  // chain drops it, because an alias can rebind the member through a second
  // view whose symbol the census does not see.
  type SlotBinding = ts.Symbol | ts.Node;
  const slotWrites: {
    chain: SlotBinding[];
    value: ts.Expression;
    plain: boolean;
    /** A declaration's initializer, which creates the binding rather than
     * rebinding an existing one. */
    declaration: boolean;
  }[] = [];
  /** Chains an assignment rebinds; a slot read through a longer chain stops
   * being fresh when a shorter prefix is reassigned. */
  const slotRebindings: SlotBinding[][] = [];
  /** Bases of computed-key assignments (`owner[key] = …`): the key can name
   * any member of the base, so every slot under it stops being fresh. */
  const unknownSlotWrites: SlotBinding[][] = [];
  /** A binding a write reads its value from: an alias of that binding. */
  const aliasedBindings = new Set<SlotBinding>();
  /** Values the program hands to a call or `new`. The callee can keep one and
   * install a member under a key the census cannot name, so a chain passed
   * this way stops being fresh (freshSlotReceiver). Resolved on first use:
   * most programs never need the freshness proof. */
  const escapeArguments: ts.Expression[] = [];
  let escapeArgumentsApplied = false;
  /** Whether the program hands an escape position a value the census cannot
   * type, which keeps every class a candidate (see the escape walk below). */
  let escapeUnjudged = false;
  /** A checker query the escape analysis needs. An upstream checker panic
   * (the empty-tuple generic call SC0004 names) leaves the site unjudgeable,
   * and an unjudgeable escape keeps every class a candidate for package
   * writes — the conservative answer, never a missing mark. It is declared
   * before its first use (the slot chains read symbols through the checker),
   * which is what lets the compiler read its generic signature. */
  const escapeQuery = <T>(query: () => T): T | undefined => {
    try {
      return query();
    } catch (error) {
      if (!isCheckerPanic(error)) throw error;
      escapeUnjudged = true;
      return undefined;
    }
  };
  const enclosingClassOfThis = (value: ts.Expression): ts.Node | null => {
    let member: ts.Node = value;
    while (
      member.parent &&
      !ts.isClassDeclaration(member.parent) &&
      !ts.isClassExpression(member.parent)
    ) {
      if (ts.isFunctionDeclaration(member) || ts.isFunctionExpression(member)) return null;
      member = member.parent;
    }
    const cls = member.parent;
    return cls && (ts.isClassDeclaration(cls) || ts.isClassExpression(cls)) ? cls : null;
  };
  const slotBindingOf = (value: ts.Expression): SlotBinding | null => {
    value = withoutParenthesesAssertionsNonNull(value);
    if (ts.isIdentifier(value))
      return escapeQuery(() => lowerer.checker.getSymbolAtLocation(value)) ?? null;
    if (ts.isPropertyAccessExpression(value))
      return escapeQuery(() => lowerer.checker.getSymbolAtLocation(value.name)) ?? null;
    if (ts.isElementAccessExpression(value)) {
      const key = withoutParenthesesAssertionsNonNull(value.argumentExpression);
      if (!ts.isStringLiteralLike(key) && !ts.isNumericLiteral(key)) return null;
      const name = ts.isNumericLiteral(key) ? String(Number(key.text)) : key.text;
      return (
        escapeQuery(() =>
          lowerer.checker.getPropertyOfType(
            lowerer.checker.getTypeAtLocation(value.expression),
            name,
          ),
        ) ?? null
      );
    }
    return null;
  };
  const slotChainOf = (value: ts.Expression): SlotBinding[] | null => {
    value = withoutParenthesesAssertionsNonNull(value);
    if (value.kind === ts.SyntaxKind.ThisKeyword) {
      const cls = enclosingClassOfThis(value);
      return cls === null ? null : [cls];
    }
    if (ts.isIdentifier(value)) {
      const binding = slotBindingOf(value);
      return binding === null ? null : [binding];
    }
    if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
      const base = slotChainOf(value.expression);
      if (base === null) return null;
      const own = slotBindingOf(value);
      return own === null ? null : [...base, own];
    }
    return null;
  };
  const noteSlotWrite = (
    target: ts.Expression,
    value: ts.Expression,
    plain: boolean,
    declaration = false,
  ): void => {
    const chain = slotChainOf(target);
    if (chain === null) {
      // A computed key on a named base can name any of its members. Every
      // slot read through that base stops being fresh: the key may rebind one
      // of them to a class instance.
      const unwrapped = withoutParenthesesAssertionsNonNull(target);
      if (!declaration && ts.isElementAccessExpression(unwrapped)) {
        const key = withoutParenthesesAssertionsNonNull(unwrapped.argumentExpression);
        if (!ts.isStringLiteralLike(key) && !ts.isNumericLiteral(key)) {
          const base = slotChainOf(unwrapped.expression);
          if (base !== null) unknownSlotWrites.push(base);
        }
      }
      // A destructuring assignment writes every target it names (`[x] = [inst]`,
      // `({ v: x } = obj)`, nested), and the census cannot attribute which
      // element each target receives: every one of them is recorded as a
      // non-fresh write, so a binding that started as a fresh literal and is
      // rebound to a class instance this way is not treated as always fresh and
      // the wrapper installed through it survives.
      if (
        !declaration &&
        (ts.isArrayLiteralExpression(unwrapped) || ts.isObjectLiteralExpression(unwrapped))
      ) {
        const targets: ts.Expression[] = [];
        const collect = (expr: ts.Expression): void => {
          const inner = withoutParenthesesAssertionsNonNull(expr);
          if (ts.isArrayLiteralExpression(inner)) {
            for (const element of inner.elements.nodes) {
              if (ts.isOmittedExpression(element)) continue;
              collect(ts.isSpreadElement(element) ? element.expression : element);
            }
            return;
          }
          if (ts.isObjectLiteralExpression(inner)) {
            for (const property of inner.properties.nodes) {
              if (ts.isShorthandPropertyAssignment(property))
                targets.push(property.name as unknown as ts.Expression);
              else if (ts.isPropertyAssignment(property)) collect(property.initializer);
              else if (ts.isSpreadAssignment(property)) collect(property.expression);
            }
            return;
          }
          targets.push(inner);
        };
        collect(unwrapped);
        for (const destructured of targets) {
          const destructuredChain = slotChainOf(destructured);
          if (destructuredChain === null) continue;
          slotWrites.push({ chain: destructuredChain, value, plain: false, declaration: false });
          slotRebindings.push(destructuredChain);
        }
      }
      return;
    }
    slotWrites.push({ chain, value, plain, declaration });
    if (!declaration) slotRebindings.push(chain);
    // The value's binding is an alias of this slot; the alias can rebind the
    // member through a view whose symbol the member symbol does not share.
    const source = slotChainOf(value);
    if (source !== null) aliasedBindings.add(source[source.length - 1]!);
  };
  /** A value the census can see is a fresh allocation without reading it from
   * another binding; that part is the fixed point below. */
  const freshAllocation = (value: ts.Expression | undefined): boolean => {
    if (value === undefined) return false;
    const expr = withoutParenthesesAssertionsNonNull(value);
    if (ts.isObjectLiteralExpression(expr) || ts.isArrayLiteralExpression(expr)) return true;
    return (
      ts.isCallExpression(expr) &&
      ts.isPropertyAccessExpression(expr.expression) &&
      lowerer.stdlibGlobalMember(expr.expression, "Object") === "create"
    );
  };
  /** Every binding's writes, and whether all of them store fresh values. A
   * write that reads another binding is fresh while that source is, so the
   * verdict is a fixed point over the writes. */
  let slotFreshness: Map<SlotBinding, boolean> | undefined;
  const freshSlotBindings = (): Map<SlotBinding, boolean> => {
    const verdict = new Map<SlotBinding, boolean>();
    const writesOf = new Map<SlotBinding, typeof slotWrites>();
    for (const write of slotWrites) {
      const leaf = write.chain[write.chain.length - 1]!;
      const list = writesOf.get(leaf);
      if (list === undefined) writesOf.set(leaf, [write]);
      else list.push(write);
    }
    // A parameter arrives with a value the census never saw: the caller's
    // argument. One fresh assignment in the body says nothing about that
    // initial value, so a parameter is never always fresh.
    const isParameter = (binding: SlotBinding): boolean => {
      // A symbol answers the declarations that bind it; a class node is the
      // binding itself. The symbol arm is read through a cast, since only it
      // declares `declarations` and the compiler does not narrow a union by a
      // property one arm alone declares (SC1090).
      const symbol = binding as ts.Symbol;
      const declarations: readonly ts.Node[] = Array.isArray(symbol.declarations)
        ? symbol.declarations
        : [binding as ts.Node];
      return declarations.some(
        (decl: ts.Node) => ts.isParameter(decl) || ts.isBindingElement(decl.parent),
      );
    };
    for (const leaf of writesOf.keys()) verdict.set(leaf, !isParameter(leaf));
    for (let round = 0; round <= writesOf.size; round++) {
      let changed = false;
      for (const [leaf, writes] of writesOf) {
        // A parameter is never proved fresh, at any round: its FIRST value is
        // the caller's argument, which the census never saw, so one fresh
        // assignment in the body says nothing about it. The seed below is not
        // enough on its own — the fixed point would upgrade it again from its
        // writes alone.
        const fresh =
          !isParameter(leaf) &&
          writes.every((write) => {
            if (!write.plain) return false;
            if (freshAllocation(write.value)) return true;
            const source = slotChainOf(write.value);
            return source !== null && verdict.get(source[source.length - 1]!) === true;
          });
        if (fresh !== verdict.get(leaf)) {
          verdict.set(leaf, fresh);
          changed = true;
        }
      }
      if (!changed) break;
    }
    return verdict;
  };
  /** Records every value a call received as a non-fresh write of the chain it
   * names, once. A helper that receives a holder can replace one of its
   * members with a class instance under a key the census cannot name, so the
   * holder proves nothing about the objects it holds. */
  const applyEscapeArguments = (): void => {
    if (escapeArgumentsApplied) return;
    escapeArgumentsApplied = true;
    for (const value of escapeArguments) {
      const chain = slotChainOf(value);
      if (chain === null) continue;
      slotWrites.push({ chain, value, plain: false, declaration: false });
      slotRebindings.push(chain);
    }
  };
  const freshSlotReceiver = (value: ts.Expression): boolean => {
    applyEscapeArguments();
    const chain = slotChainOf(value);
    if (chain === null) return false;
    if (chain.some((binding) => aliasedBindings.has(binding))) return false;
    // A reassignment of a container or a computed-key write to it can replace
    // a slot the receiver reads through.
    const reboundUnder = (prefix: SlotBinding[]): boolean =>
      prefix.length < chain.length && prefix.every((binding, at) => binding === chain[at]);
    if (slotRebindings.some(reboundUnder) || unknownSlotWrites.some(reboundUnder)) return false;
    slotFreshness ??= freshSlotBindings();
    return slotFreshness.get(chain[chain.length - 1]!) === true;
  };
  // A class whose instance the program hands to an any/unknown-typed position
  // (a call parameter, a return, a binding or property) can reach a
  // package's untyped code, whose any-typed writes can replace its methods:
  // such a class keeps its marks. The types come from the checker, not the
  // lowerer's typeOf: the lowerer's table records the inference made at
  // census time, which changes a checked JavaScript program's later lowering
  // (a class-value slot stops completing through its base signature).
  const escapeTypes: ts.Type[] = [];
  const isAnyOrUnknown = (type: ts.Type | undefined): boolean =>
    type !== undefined &&
    (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)) !== 0;
  const couldHoldInstance = (type: ts.Type): boolean =>
    (type.flags &
      (ts.TypeFlags.Object |
        ts.TypeFlags.Any |
        ts.TypeFlags.Unknown |
        ts.TypeFlags.TypeParameter |
        ts.TypeFlags.Union |
        ts.TypeFlags.Intersection)) !==
    0;
  /** The types a value can carry into untyped code: everything reachable
   * from it. A generic container (an array, a tuple, a Set, a Map, a record)
   * carries its type arguments, an object carries its property and index
   * types, and a union any of its arms. The type itself stays a candidate too
   * — a generic class instance is a reference — and a type the checker cannot
   * open keeps every class a candidate. Function-typed values are not walked
   * into (a callback's returns are the separate route the call scan covers),
   * and the walk is a bounded graph traversal: a type visited once is not
   * revisited, and a value nested deeper than the cap keeps every class. */
  /** Types already walked in each mode. A returns walk covers the plain
   * walk's children and more, so a type seen by a returns walk is done; a
   * type seen only as a plain escape is walked again when a spread later
   * hands it to untyped code, or the callback's returns stay untracked. */
  const visitedPlainTypes = new Set<ts.Type>();
  const visitedReturnTypes = new Set<ts.Type>();
  /** The candidates already collected, so a type reached from many fields is
   * listed once. */
  const escapeTypeSet = new Set<ts.Type>();
  /** How many distinct types the escape walk may collect. A type the checker
   * answers is a live object that keeps the instantiations the query made, so
   * the walk holds every type it visits and each class tests assignability to
   * every candidate. A program that hands more distinct types than this to
   * untyped code keeps every class a candidate, the answer a site the checker
   * cannot judge already gives, and the walk stops there instead of growing:
   * the compiler's own source is one such program, and walking it filled 8 GB
   * of heap and was killed. */
  const ESCAPE_TYPE_BUDGET = 1024;
  /** `returns`: the value is a spread element handed to untyped code, which
   * can call a function among the elements and keep what it answers, so a
   * callable type's return types escape too. Ordinary escapes leave it off:
   * a callback reached as a direct argument's return is the expression route
   * noteFunctionReturns covers. */
  const noteEscapeType = (type: ts.Type | undefined, depth = 0, returns = false): void => {
    // One unjudgeable site already decides the census, so the walk stops
    // there: every class is a candidate whatever the rest of the program hands
    // to untyped code, and walking on would hold types for a verdict that
    // cannot change.
    if (escapeUnjudged) return;
    if (type === undefined || isAnyOrUnknown(type)) {
      escapeUnjudged = true;
      return;
    }
    if (type.isUnionType()) {
      for (const part of ts.constituentTypes(type)) noteEscapeType(part, depth, returns);
      return;
    }
    // Dedupe by identity first: the census collects candidate types, and the
    // same type reached from many fields must appear once. Then the visited
    // guards and the depth cap run BEFORE any descent, so a wide intersection
    // shared by N fields is expanded once, not once per field, and a type at
    // the cap is not walked at all.
    if (!escapeTypeSet.has(type)) {
      if (escapeTypes.length >= ESCAPE_TYPE_BUDGET) {
        escapeUnjudged = true;
        return;
      }
      escapeTypeSet.add(type);
      escapeTypes.push(type);
    }
    if (visitedReturnTypes.has(type)) return;
    if (!returns && visitedPlainTypes.has(type)) return;
    visitedPlainTypes.add(type);
    if (returns) visitedReturnTypes.add(type);
    if (depth > 6) {
      escapeUnjudged = true;
      return;
    }
    /* The arms come before the object test: an intersection of an interface
     * with a record or a callable is not itself an object type, and returning
     * there would leave the Service arm -- and the class it names -- outside
     * the census. The guards above still run first, so each arm is walked
     * once per mode. */
    if (type.isIntersectionType()) {
      // An intersection's arms escape with it. The merged view's properties
      // and indexes are walked below, but the merged type would never match a
      // class: an `Options & Service` value carries the Service arm (and a
      // callable arm's returns), so each constituent is a candidate too. The
      // descent sits after the guards so the arms are visited once per type,
      // and the plain and return-aware visits keep their own memo.
      for (const part of ts.constituentTypes(type)) noteEscapeType(part, depth + 1, returns);
    }
    if ((type.flags & ts.TypeFlags.Object) === 0) return;
    const signatures = escapeQuery(() => [
      ...lowerer.checker.getSignaturesOfType(type, ts.SignatureKind.Call),
      ...lowerer.checker.getSignaturesOfType(type, ts.SignatureKind.Construct),
    ]);
    const callable = signatures === undefined ? undefined : signatures.length > 0;
    if (callable !== false) {
      if (returns && signatures !== undefined) {
        for (const signature of signatures) {
          const answer = escapeQuery(() => lowerer.checker.getReturnTypeOfSignature(signature));
          if (answer !== undefined) noteEscapeType(answer, depth + 1, returns);
        }
      }
      // A function value carries properties of its own (an expando holding a
      // service, a merged namespace's members, an intersection's callable
      // arm), and they escape with it: walk them under the same visited-set
      // and depth guards as any object type below.
    }
    if (((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0) {
      const elements = escapeQuery(() =>
        lowerer.checker.getTypeArguments(type as ts.TypeReference),
      );
      if (elements === undefined) return;
      for (const element of elements) noteEscapeType(element, depth + 1, returns);
    }
    const properties = escapeQuery(() => lowerer.checker.getPropertiesOfType(type)) ?? [];
    for (const property of properties) {
      const propertyType = escapeQuery(() => lowerer.checker.getTypeOfSymbol(property));
      if (propertyType !== undefined) noteEscapeType(propertyType, depth + 1, returns);
    }
    const indexes = escapeQuery(() => lowerer.checker.getIndexInfosOfType(type)) ?? [];
    for (const index of indexes) noteEscapeType(index.type, depth + 1, returns);
  };
  /** The values a spread argument hands to the call: an array literal's
   * elements, a container's type arguments, or every class when the checker
   * cannot say what the spread holds. */
  const noteSpread = (value: ts.Expression): void => {
    let expr = value;
    while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
    if (ts.isArrayLiteralExpression(expr)) {
      for (const element of expr.elements.nodes) {
        if (ts.isOmittedExpression(element)) continue;
        if (ts.isSpreadElement(element)) {
          noteSpread(element.expression);
          continue;
        }
        // The elements escape to untyped code, which can call a callback
        // among them and keep the instance it answers.
        noteEscape(element, true);
      }
      return;
    }
    noteEscapeType(
      escapeQuery(() => lowerer.checker.getTypeAtLocation(expr)),
      0,
      true,
    );
  };
  /** The values a function value can answer: code that receives a callback
   * can call it and keep what it returns. A function value the scan cannot
   * open may answer any value. */
  const noteBodyReturns = (body: ts.ConciseBody | undefined): void => {
    if (body === undefined) {
      escapeUnjudged = true;
      return;
    }
    // One batched query for the body's types: the scan runs inside the
    // census' batched collection, whose counted queries must stay batched.
    lowerer.checker.prefetchRoots([body]);
    if (!ts.isBlock(body)) {
      noteEscape(body);
      return;
    }
    const walk = (node: ts.Node): void => {
      if (ts.isReturnStatement(node) && node.expression !== undefined) noteEscape(node.expression);
      ts.forEachChild(node, (child) => {
        if (ts.isFunctionLike(child)) return;
        walk(child);
      });
    };
    walk(body);
  };
  const noteFunctionReturns = (value: ts.Expression): void => {
    let expr = value;
    while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
    let body: ts.ConciseBody | undefined;
    if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) body = expr.body;
    else if (ts.isIdentifier(expr)) {
      const symbol = escapeQuery(() => lowerer.checker.getSymbolAtLocation(expr));
      const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
      if (declaration !== undefined) {
        if (
          ts.isFunctionDeclaration(declaration) ||
          ts.isFunctionExpression(declaration) ||
          ts.isArrowFunction(declaration)
        )
          body = declaration.body;
      }
    }
    noteBodyReturns(body);
  };
  /** The values `value` can hand to untyped code: a spread's elements, an
   * array or object literal's contents, or the value's own type. */
  const noteEscape = (value: ts.Expression | undefined, returns = false): void => {
    if (value === undefined) return;
    let expr = value;
    while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
    if (ts.isSpreadElement(expr)) {
      noteSpread(expr.expression);
      return;
    }
    if (ts.isArrayLiteralExpression(expr)) {
      for (const element of expr.elements.nodes) {
        if (ts.isOmittedExpression(element)) continue;
        if (ts.isSpreadElement(element)) {
          noteSpread(element.expression);
          continue;
        }
        noteEscape(element, returns);
      }
      return;
    }
    if (ts.isObjectLiteralExpression(expr)) {
      for (const property of expr.properties.nodes) {
        if (ts.isPropertyAssignment(property)) {
          // A function-valued property is a method to the code the literal
          // escapes to: a caller can invoke it and keep what it answers.
          const initializer = withoutParenthesesAssertionsNonNull(property.initializer);
          if (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))
            noteBodyReturns(initializer.body);
          else noteEscape(property.initializer, returns);
        } else if (ts.isMethodDeclaration(property) || ts.isGetAccessorDeclaration(property))
          // An inline method or getter the literal hands to untyped code is
          // an escape site: the callee can invoke it and keep its return.
          noteBodyReturns(property.body);
        else if (ts.isShorthandPropertyAssignment(property) && ts.isIdentifier(property.name))
          noteEscape(property.name, returns);
        else if (ts.isSpreadAssignment(property))
          noteEscapeType(
            escapeQuery(() => lowerer.checker.getTypeAtLocation(property.expression)),
            0,
            returns,
          );
      }
      return;
    }
    noteEscapeType(
      escapeQuery(() => lowerer.checker.getTypeAtLocation(expr)),
      0,
      returns,
    );
  };
  /** Whether a parameter type carries an untyped value (an `any[]`, an
   * `ArrayLike<any>`), so the argument's whole contents reach the callee. */
  const holdsUntyped = (type: ts.Type, depth = 0): boolean => {
    if (depth > 4) return true;
    if (isAnyOrUnknown(type)) return true;
    if (type.isUnionType())
      return ts.constituentTypes(type).some((part) => holdsUntyped(part, depth + 1));
    if (
      (type.flags & ts.TypeFlags.Object) !== 0 &&
      ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
    ) {
      const elements =
        escapeQuery(() => lowerer.checker.getTypeArguments(type as ts.TypeReference)) ?? [];
      return elements.some((element) => holdsUntyped(element, depth + 1));
    }
    return false;
  };
  /** The class whose `this` a member runs on: the nearest one above `site`. */
  const enclosingClassNode = (
    site: ts.Node,
  ): ts.ClassDeclaration | ts.ClassExpression | undefined => {
    let enclosing: ts.Node | undefined = site.parent;
    while (
      enclosing !== undefined &&
      !ts.isClassDeclaration(enclosing) &&
      !ts.isClassExpression(enclosing)
    )
      enclosing = enclosing.parent;
    return enclosing;
  };
  /** The declaration a destructuring pattern's binding takes its value from:
   * the property of the pattern's own initializer (`const { Base } = pkg`
   * binds `pkg.Base`). An array pattern, a pattern without an initializer, or
   * a property the checker cannot name has no declaration to follow, and the
   * caller keeps the conservative answer. */
  const destructuredPropertyDeclaration = (binding: ts.BindingElement): ts.Node | undefined => {
    const pattern = binding.parent;
    if (pattern === undefined || ts.isArrayBindingPattern(pattern)) return undefined;
    const owner = pattern.parent;
    if (owner === undefined || !ts.isVariableDeclaration(owner)) return undefined;
    const initializer = owner.initializer;
    if (initializer === undefined) return undefined;
    const property = binding.propertyName ?? binding.name;
    if (!ts.isIdentifier(property) && !ts.isStringLiteral(property)) return undefined;
    const type = escapeQuery(() => lowerer.checker.getTypeAtLocation(initializer));
    if (type === undefined) return undefined;
    const symbol = escapeQuery(() => lowerer.checker.getPropertyOfType(type, property.text));
    return symbol?.declarations?.[0];
  };
  /** Whether a class of this program extends a class a package declares: that
   * package's code runs on the subclass's `this` and can replace its methods
   * through a key only the runtime knows, so the instance reaches untyped code
   * outside this program. A local value can stand for the base (`const Base =
   * AuthBase` names the same constructor), so the heritage is followed through
   * a `const` binding's initializer. A base the checker cannot judge keeps the
   * conservative answer. */
  const inheritsFromPackage = (cls: ts.ClassDeclaration | ts.ClassExpression): boolean => {
    const base = cls.heritageClauses?.nodes.find(
      (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
    )?.types.nodes[0];
    if (base === undefined) return false;
    let expression = base.expression;
    if (expression === undefined) return true;
    // A heritage the program computes at run time (`extends make()`) names no
    // declaration to read, so it is not a class of this program either.
    for (let hop = 0; hop < 8; hop++) {
      while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
      const site: ts.Node = expression;
      if (!ts.isIdentifier(site) && !ts.isPropertyAccessExpression(site)) return true;
      const symbol = escapeQuery(() => lowerer.checker.getSymbolAtLocation(site));
      if (symbol === undefined) return true;
      const resolved =
        escapeQuery(() =>
          (symbol.flags & ts.SymbolFlags.Alias) !== 0
            ? lowerer.checker.getAliasedSymbol(symbol)
            : symbol,
        ) ?? symbol;
      let declaration: ts.Node | undefined = resolved.declarations?.[0];
      // A destructured binding reads its value out of the pattern's
      // initializer (`const { Base } = pkg` names the constructor
      // `pkg.Base` does), so the walk continues at that property's
      // declaration. A pattern the checker cannot open keeps the
      // conservative answer rather than passing for this program's code.
      for (let unwrap = 0; unwrap < 8 && declaration !== undefined; unwrap++) {
        if (!ts.isBindingElement(declaration)) break;
        declaration = destructuredPropertyDeclaration(declaration);
      }
      if (declaration === undefined) return true;
      if (npmPackageNameOf(ts.getSourceFileOfNode(declaration).fileName) !== null) return true;
      // A class or function this program declares is this program's code, not
      // a package's. Anything else is a binding, and only a `const` names its
      // initializer's class for good: a `let` the program may reassign can
      // still hold a package class at the heritage, so those keep the
      // conservative answer.
      if (!ts.isVariableDeclaration(declaration)) return false;
      const list = declaration.parent;
      if (
        declaration.initializer === undefined ||
        !ts.isVariableDeclarationList(list) ||
        (list.flags & ts.NodeFlags.Const) === 0
      )
        return true;
      expression = declaration.initializer;
    }
    return true;
  };
  /** A base-constructor call runs the base class's constructor on the derived
   * `this`, so a subclass of a package's class hands its instance to that
   * package: the package's constructor can install a replacement of the
   * subclass's methods through a computed key, and the subclass (with its own
   * subclasses, by assignability) escapes even though no argument carries it.
   * `super(...)` says so explicitly, and a derived class with no constructor
   * of its own makes the same call implicitly, so both reach here. */
  const noteBaseConstruction = (cls: ts.ClassDeclaration | ts.ClassExpression): void => {
    if (!inheritsFromPackage(cls)) return;
    const instance = escapeQuery(() => lowerer.checker.getTypeAtLocation(cls));
    if (instance !== undefined) noteEscapeType(instance);
  };
  /** The implicit receiver of a method call is `this` inside the callee.
   * Code in another package (an inherited method) or an untyped callee runs
   * with that receiver, so the receiver's instance reaches it and its writes
   * can replace the receiver's methods. */
  const noteImplicitReceiver = (call: ts.CallExpression | ts.NewExpression): void => {
    const callee = withoutParenthesesAssertionsNonNull(call.expression);
    if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return;
    const receiver = withoutParenthesesAssertionsNonNull(callee.expression);
    // `super.m()` runs with the derived `this`: when the method it names is a
    // package's own, that code receives the subclass instance and can wrap the
    // subclass's methods through a computed key, so the subclass (and its own
    // subclasses, by assignability) escapes into the package even though no
    // argument carries it.
    if (receiver.kind === ts.SyntaxKind.SuperKeyword) {
      const derived = enclosingClassNode(call);
      if (derived !== undefined) {
        const instance = escapeQuery(() => lowerer.checker.getTypeAtLocation(derived));
        if (instance !== undefined) noteEscapeType(instance);
      }
      return;
    }
    lowerer.checker.prefetchRoots([receiver]);
    noteEscape(receiver);
  };
  const noteEscapeArgument = (call: ts.CallExpression | ts.NewExpression): void => {
    // A base-constructor call hands the derived `this` to the base class's
    // constructor, and a base from a package is that package's code.
    if (
      ts.isCallExpression(call) &&
      withoutParenthesesAssertionsNonNull(call.expression).kind === ts.SyntaxKind.SuperKeyword
    ) {
      const derived = enclosingClassNode(call);
      if (derived !== undefined) noteBaseConstruction(derived);
    }
    const args = call.arguments?.nodes ?? [];
    const values: ts.Expression[] = [];
    let spread = false;
    let couldHold = false;
    for (const arg of args) {
      if (ts.isSpreadElement(arg)) {
        spread = true;
        const type = escapeQuery(() => lowerer.checker.getTypeAtLocation(arg.expression));
        if (type === undefined || isAnyOrUnknown(type)) {
          couldHold = true;
          continue;
        }
        if (
          (type.flags & ts.TypeFlags.Object) !== 0 &&
          ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
        ) {
          const elements =
            escapeQuery(() => lowerer.checker.getTypeArguments(type as ts.TypeReference)) ?? [];
          // An empty argument list is a container the checker could not open.
          if (elements.length === 0 || elements.some((element) => couldHoldInstance(element)))
            couldHold = true;
        } else if (couldHoldInstance(type)) couldHold = true;
        continue;
      }
      if (ts.isOmittedExpression(arg)) continue;
      values.push(arg);
      const type = escapeQuery(() => lowerer.checker.getTypeAtLocation(arg));
      if (type !== undefined && couldHoldInstance(type)) couldHold = true;
    }
    const noteAll = (): void => {
      for (const arg of args) {
        if (ts.isSpreadElement(arg)) noteSpread(arg.expression);
        else if (!ts.isOmittedExpression(arg)) noteEscape(arg, true);
      }
    };
    const noteCallbackReturns = (): void => {
      for (const arg of values) {
        const type = escapeQuery(() => lowerer.checker.getTypeAtLocation(arg));
        if (type === undefined) continue;
        const callable = escapeQuery(
          () => lowerer.checker.getSignaturesOfType(type, ts.SignatureKind.Call).length > 0,
        );
        if (callable === true) noteFunctionReturns(arg);
      }
    };
    // A value handed to a package's own function or constructor can reach
    // that package's untyped code, whatever the declaration says.
    // An imported name is an alias symbol whose declaration is the import,
    // not the function: resolve it first, so a package's exported function is
    // attributed to the package that declares it.
    const calleeSymbolRaw = lowerer.checker.getSymbolAtLocation(call.expression);
    const calleeSymbol =
      calleeSymbolRaw !== undefined && (calleeSymbolRaw.flags & ts.SymbolFlags.Alias) !== 0
        ? (escapeQuery(() => lowerer.checker.getAliasedSymbol(calleeSymbolRaw)) ?? calleeSymbolRaw)
        : calleeSymbolRaw;
    if (calleeSymbol !== undefined && calleeSymbol.flags & ts.SymbolFlags.Alias)
      escapeUnjudged = true;
    const calleeDeclaration = calleeSymbol?.declarations[0];
    const calleeFile =
      calleeDeclaration === undefined ? undefined : ts.getSourceFileOfNode(calleeDeclaration);
    // The receiver reaches the callee whether or not an argument carries an
    // instance: an inherited package method writes through `this` alone, so a
    // call with no instance-bearing argument still marks the receiver's class.
    // The argument scan decides only what the arguments themselves hand over.
    const noteReceiver = (): void => noteImplicitReceiver(call);
    if (calleeFile !== undefined && npmPackageNameOf(calleeFile.fileName) !== null) {
      noteReceiver();
      if (!couldHold) return;
      noteAll();
      noteCallbackReturns();
      return;
    }
    const calleeType = escapeQuery(() => lowerer.checker.getTypeAtLocation(call.expression));
    if (calleeType === undefined || isAnyOrUnknown(calleeType)) {
      noteReceiver();
      if (!couldHold) return;
      noteAll();
      noteCallbackReturns();
      return;
    }
    // From here the callee is typed and outside a package: only an argument
    // can carry an instance into untyped code.
    if (!couldHold) return;
    // A spread makes the argument positions unreliable: any argument can land
    // in any remaining parameter, and the spread's own elements escape.
    if (spread) {
      noteAll();
      noteCallbackReturns();
      return;
    }
    // A constructor's declaration names its parameters under the construct
    // signatures; a call's under the call signatures.
    const signatureKind = ts.isNewExpression(call)
      ? ts.SignatureKind.Construct
      : ts.SignatureKind.Call;
    const signature = escapeQuery(
      () =>
        lowerer.checker.getSignaturesOfType(calleeType, signatureKind)[0] ??
        lowerer.checker.getResolvedSignature(call),
    );
    if (signature === undefined) {
      noteAll();
      noteCallbackReturns();
      return;
    }
    const parameters = signature.getParameters();
    if (parameters.length === 0) {
      noteAll();
      noteCallbackReturns();
      return;
    }
    for (let index = 0; index < values.length; index++) {
      const arg = values[index]!;
      const rest = signature.hasRestParameter && index >= parameters.length - 1;
      const parameter = parameters[Math.min(index, parameters.length - 1)]!;
      const parameterType = escapeQuery(() =>
        lowerer.checker.getTypeOfSymbolAtLocation(parameter, call),
      );
      if (
        rest ||
        parameterType === undefined ||
        isAnyOrUnknown(parameterType) ||
        holdsUntyped(parameterType)
      ) {
        noteEscape(arg, true);
        noteCallbackReturns();
      }
    }
  };
  const enclosingReturnType = (node: ts.Node): ts.Type | undefined => {
    let current: ts.Node | undefined = node.parent;
    while (current !== undefined) {
      if (
        ts.isFunctionDeclaration(current) ||
        ts.isFunctionExpression(current) ||
        ts.isArrowFunction(current) ||
        ts.isMethodDeclaration(current) ||
        ts.isConstructorDeclaration(current) ||
        ts.isGetAccessorDeclaration(current) ||
        ts.isSetAccessorDeclaration(current)
      ) {
        const enclosing = current;
        return escapeQuery(() => {
          const type = lowerer.checker.getTypeAtLocation(enclosing);
          const signature = lowerer.checker.getSignaturesOfType(type, ts.SignatureKind.Call)[0];
          return signature === undefined
            ? undefined
            : lowerer.checker.getReturnTypeOfSignature(signature);
        });
      }
      current = current.parent;
    }
    return undefined;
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
    // A type with no string index holds no method name, so the protocol
    // answer cannot change this one. Ask the index first: reading a type's
    // members for the protocol query costs far more than its index infos,
    // and most receivers of a computed write have no string index.
    const stringIndexes = lowerer.checker
      .getIndexInfosOfType(type)
      .filter((index) => (index.keyType.flags & ts.TypeFlags.StringLike) !== 0);
    if (stringIndexes.length === 0) return false;
    if (lowerer.classImplementedProtocol(type)) return false;
    return stringIndexes.some((index) => functionFree(index.type));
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
    if (receiver && target && methods.has(name) && name !== "prototype" && name !== "__proto__") {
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
      if (methods.has(name) && name !== "prototype" && name !== "__proto__") {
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
        // A derived class with no constructor of its own makes the implicit
        // base-constructor call, so its instance reaches the base's package
        // even though the census sees no call site.
        if (!node.members.nodes.some((member) => ts.isConstructorDeclaration(member)))
          noteBaseConstruction(node);
      }
      // A method of an unchecked JavaScript class is a method Node can call
      // and a write can replace, so its name joins the census even though the
      // native-call proof does not cover the file.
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
        methods.add(node.name.text);

      // A declaration's initializer is a write like an assignment. Only the
      // fresh and read-through forms are recorded: a binding with no fresh
      // write is simply never exempt, which is the conservative answer.
      if (
        (ts.isVariableDeclaration(node) ||
          ts.isPropertyDeclaration(node) ||
          ts.isPropertyAssignment(node)) &&
        node.initializer !== undefined &&
        (ts.isIdentifier(node.name) ||
          ts.isStringLiteralLike(node.name) ||
          ts.isNumericLiteral(node.name))
      ) {
        // Every initializer is a write. freshAllocation decides whether it
        // stores a fresh value, so an initializer the census cannot judge (a
        // constructor call, an ordinary call, an element read) leaves the
        // slot's initial state unknown and the slot is not always fresh.
        noteSlotWrite(node.name as ts.Expression, node.initializer, true, true);
      }
      if (ts.isBinaryExpression(node) && ASSIGNMENT_OPERATORS.has(node.operatorToken.kind))
        noteSlotWrite(node.left, node.right, node.operatorToken.kind === ts.SyntaxKind.EqualsToken);
      // A value crossing a package boundary escapes from whichever compiled
      // file hands it over: a package's own factory can build a service that
      // another package wraps, so escape collection runs in every file.
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        lowerer.checker.prefetchRoots(node.arguments?.nodes ?? []);
        noteEscapeArgument(node);
        // The callee receives these values whatever their types say: a helper
        // can install a member under a key the census cannot name, so the
        // bindings that name them stop being fresh.
        for (const arg of node.arguments?.nodes ?? []) {
          if (ts.isOmittedExpression(arg)) continue;
          escapeArguments.push(ts.isSpreadElement(arg) ? arg.expression : arg);
        }
      } else if (ts.isReturnStatement(node) && node.expression !== undefined) {
        if (isAnyOrUnknown(enclosingReturnType(node))) {
          lowerer.checker.prefetchRoots([node.expression]);
          noteEscape(node.expression);
        }
      } else if (
        (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) &&
        node.initializer !== undefined &&
        node.type !== undefined &&
        isAnyOrUnknown(lowerer.checker.getTypeAtLocation(node.type))
      ) {
        lowerer.checker.prefetchRoots([node.initializer]);
        noteEscape(node.initializer);
      } else if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        (ts.isIdentifier(node.left) ||
          ts.isPropertyAccessExpression(node.left) ||
          ts.isElementAccessExpression(node.left)) &&
        isAnyOrUnknown(lowerer.checker.getTypeAtLocation(node.left))
      ) {
        lowerer.checker.prefetchRoots([node.right]);
        noteEscape(node.right);
      }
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
  for (const node of globals)
    if (
      (lowerer.isStdlibGlobal(node, "Object") || lowerer.isStdlibGlobal(node, "Reflect")) &&
      (!ts.isPropertyAccessExpression(node.parent) || node.parent.expression !== node)
    )
      markUnknownKey(node);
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
    // A key a definition installs on an instance answers later reads and
    // writes before the class's prototype accessor of that name, as Node's
    // [[Get]] and [[Set]] do when the instance has an own descriptor. A key
    // whose value the compiler cannot name may be any name, so it marks the
    // wildcard.
    const noteDefinedInstanceKey = (keyNode: ts.Expression): void => {
      const key = withoutParenthesesAssertionsNonNull(keyNode);
      if (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) {
        definedInstanceKeys.push({
          name: ts.isNumericLiteral(key) ? String(Number(key.text)) : key.text,
          receiver: receiverNode,
        });
        return;
      }
      const type = lowerer.typeOf(key);
      if (type.flags & ts.TypeFlags.ESSymbolLike) return;
      const names = literalValues(type);
      if (names === null || names.length === 0) {
        definedInstanceKeys.push({ name: "*", receiver: null });
        return;
      }
      for (const name of names)
        definedInstanceKeys.push({ name: String(name), receiver: receiverNode });
    };
    const isDefine = objectMethod === "defineProperty" || reflectMethod === "defineProperty";
    if (isDefine && call.arguments.nodes[1]) noteDefinedInstanceKey(call.arguments.nodes[1]);
    if (objectMethod === "defineProperties" && call.arguments.nodes[1]) {
      const map = withoutParenthesesAssertionsNonNull(call.arguments.nodes[1]);
      if (ts.isObjectLiteralExpression(map))
        for (const field of map.properties.nodes) {
          if (ts.isSpreadAssignment(field) || !field.name) {
            definedInstanceKeys.push({ name: "*", receiver: null });
            continue;
          }
          const name = field.name;
          if (ts.isComputedPropertyName(name)) noteDefinedInstanceKey(name.expression);
          else if (
            ts.isIdentifier(name) ||
            ts.isStringLiteralLike(name) ||
            ts.isNumericLiteral(name)
          )
            definedInstanceKeys.push({
              name: ts.isNumericLiteral(name) ? String(Number(name.text)) : name.text,
              receiver: receiverNode,
            });
        }
      else definedInstanceKeys.push({ name: "*", receiver: null });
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
   * resolves to. */
  const classOfBase = (cls: ClassNode): ClassNode | undefined => {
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
    }
    return undefined;
  };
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
      if (ts.isIdentifier(member.name) || ts.isStringLiteralLike(member.name))
        names.push(member.name.text);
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
      const symbol = cls.name ? lowerer.checker.getSymbolAtLocation(cls.name) : undefined;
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
        const symbol = cls.name ? lowerer.checker.getSymbolAtLocation(cls.name) : undefined;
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
      if (!cls || !(ts.isClassDeclaration(cls) || ts.isClassExpression(cls)) || !cls.name)
        return null;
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
      const symbol = lowerer.checker.getSymbolAtLocation(cls.name);
      return symbol ? lowerer.checker.getDeclaredTypeOfSymbol(symbol) : null;
    }
    const type = lowerer.typeOf(receiver);
    if (type.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Any | ts.TypeFlags.Unknown))
      return null;
    return type;
  };
  // The accessor names those definitions shadow: a defined own property of
  // an accessor's name answers reads and writes on the instance before the
  // class's getter or setter (Node's [[Get]]/[[Set]]). A definition whose
  // receiver type bounds nothing may reach any class, so it names the key
  // for every class.
  lowerer.checker.prefetchClassCollection(
    definedInstanceKeys.flatMap((defined) => (defined.receiver ? [defined.receiver] : [])),
    [],
  );
  for (const defined of definedInstanceKeys) {
    const type = defined.receiver ? receiverType(defined.receiver) : null;
    if (type === null) {
      lowerer.instanceDefinedAccessors.add(defined.name);
      continue;
    }
    const property = lowerer.checker.getPropertyOfType(type, defined.name);
    if (
      property?.declarations?.some(
        (declaration) =>
          ts.isGetAccessorDeclaration(declaration) || ts.isSetAccessorDeclaration(declaration),
      )
    )
      lowerer.instanceDefinedAccessors.add(defined.name);
  }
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
      const symbol = cls.name ? lowerer.checker.getSymbolAtLocation(cls.name) : undefined;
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
    if (
      receiver &&
      (freshReceiver(receiver) || freshSlotReceiver(receiver) || functionFreeDictionary(receiver))
    )
      continue;
    const flags = type?.flags ?? ts.TypeFlags.Unknown;
    if (flags & ts.TypeFlags.NumberLike) {
      // Numeric writes can replace numeric names but not ordinary names.
      numericKey = site;
    } else if (!(flags & ts.TypeFlags.ESSymbolLike)) {
      markUnknownKey(site, receiver);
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
  // A wildcard write installs keys it cannot name, but it can only replace a
  // method of a class whose instance can inhabit the receiver's type. Judge
  // that the way the named writes are judged, once per receiver type and
  // write package. A receiver outside a package that the compiler cannot
  // judge may hold any class instance; a generic class outside a package may
  // fit where its declaration does not — both keep the conservative answer.
  // The classes whose instances can flow into untyped code: besides the
  // package's own classes, the candidates a package's any-typed write can
  // reach. Null when an escape position holds a value the compiler cannot
  // type, which keeps every class a candidate.
  let escapingNodes: Set<ts.Node> | null | undefined;
  const escapingClassNodes = (): Set<ts.Node> | null => {
    if (escapingNodes !== undefined) return escapingNodes;
    if (escapeUnjudged) {
      escapingNodes = null;
      return null;
    }
    const nodes = new Set<ts.Node>();
    for (const cls of allClasses) {
      // A generic class's declaration type is `Service<T>`, which no escaped
      // `Service<string>` is assignable to, so the assignability test would
      // drop it. Its specializations can all reach the same untyped code, so
      // a generic class keeps its marks.
      if ((cls.typeParameters?.nodes.length ?? 0) > 0) {
        nodes.add(cls);
        continue;
      }
      const instance = escapeQuery(() => lowerer.checker.getTypeAtLocation(cls));
      if (instance === undefined) {
        nodes.add(cls);
        continue;
      }
      if (escapeTypes.some((type) => lowerer.checker.isTypeAssignableTo(instance, type)))
        nodes.add(cls);
    }
    escapingNodes = nodes;
    return nodes;
  };
  /** The method names a class declares that a wildcard write can replace,
   * filtered to the census' names. Each class is asked once: the loop below
   * runs over every class per receiver type, and asking the checker for the
   * same class's properties at every one of them was the census' other large
   * cost on a big program. */
  const declaredMethodsByClass = new Map<ts.Node, { names: Set<string>; symbols: Set<string> }>();
  const declaredReplacementMethods = (
    cls: ts.Node,
    instance: ts.Type,
  ): { names: Set<string>; symbols: Set<string> } => {
    const cached = declaredMethodsByClass.get(cls);
    if (cached !== undefined) return cached;
    const declared = { names: new Set<string>(), symbols: new Set<string>() };
    for (const property of lowerer.checker.getPropertiesOfType(instance)) {
      if (!property.declarations.some(ts.isMethodDeclaration)) continue;
      const name = ts.symbolName(property);
      if (methods.has(name)) {
        declared.names.add(name);
      } else if (name.startsWith("__@")) {
        // A well-known symbol method (its checker name is `__@iterator`):
        // only the names the class census registered are replacements.
        const symbolName = `sym:${name.slice(3)}`;
        if (symbolMethods.has(symbolName)) declared.symbols.add(symbolName);
      }
    }
    declaredMethodsByClass.set(cls, declared);
    return declared;
  };
  const unknownKeyTargetsByPackage = new Map<
    string | null,
    Map<ts.Type | null, { names: Set<string>; symbols: Set<string> } | null>
  >();
  const unknownKeyTargets = (
    receiver: ts.Expression | undefined,
    site: ts.Node,
  ): { names: Set<string>; symbols: Set<string> } | null => {
    if (receiver === undefined) return null;
    const type = receiverType(receiver);
    const writeFile = ts.getSourceFileOfNode(site);
    const writePackage = writeFile === undefined ? null : npmPackageNameOf(writeFile.fileName);
    // A receiver outside a package that the compiler cannot judge may hold
    // any class instance.
    if (type === null && writePackage === null) return null;
    // A string-keyed dictionary may be a live view of a class instance (a
    // cast of the instance to the dictionary type), which the dictionary type
    // cannot name. Outside a package the class census cannot bound it; inside
    // one it cannot either, because the cast is written in the package and can
    // name an instance of any class the program handed it -- the class's own
    // missing index signature is exactly what the cast papers over. The
    // conservative answer is the same on both sides of the package boundary.
    if (
      type !== null &&
      lowerer.checker
        .getIndexInfosOfType(type)
        .some((index) => (index.keyType.flags & ts.TypeFlags.StringLike) !== 0)
    )
      return null;
    let scoped = unknownKeyTargetsByPackage.get(writePackage);
    if (scoped === undefined) {
      scoped = new Map();
      unknownKeyTargetsByPackage.set(writePackage, scoped);
    }
    const cached = scoped.get(type);
    if (cached !== undefined) return cached;
    const names = new Set<string>();
    const symbols = new Set<string>();
    let targets: { names: Set<string>; symbols: Set<string> } | null = { names, symbols };
    for (const cls of allClasses) {
      // A write inside an npm package's own code reaches the values that
      // package holds: its own classes. The package cannot name the
      // application's classes, and an untyped package's `any` receiver
      // admits every class by type, so the package boundary is what keeps
      // the application's classes out of this write.
      if (writePackage !== null) {
        const clsFile = ts.getSourceFileOfNode(cls);
        const inPackage =
          clsFile !== undefined && npmPackageNameOf(clsFile.fileName) === writePackage;
        // A class from outside the package still counts when the program
        // hands its instances to untyped code: the package's any-typed write
        // can replace that class's methods.
        const escaping = inPackage ? undefined : escapingClassNodes();
        if (escaping !== undefined && escaping !== null && !escaping.has(cls)) continue;
      }
      if (
        writePackage === null &&
        cls.typeParameters !== undefined &&
        cls.typeParameters.nodes.length > 0
      ) {
        // Outside a package, an instantiation of a generic class may fit
        // where the declaration does not.
        targets = null;
        break;
      }
      // A class expression's name may not resolve to a symbol (an untyped
      // package's `class u`); its own type is still the instance type.
      const instance = lowerer.checker.getTypeAtLocation(cls);
      if (type !== null && !lowerer.checker.isTypeAssignableTo(instance, type)) continue;
      const declared = declaredReplacementMethods(cls, instance);
      for (const name of declared.names) names.add(name);
      for (const symbol of declared.symbols) symbols.add(symbol);
    }
    scoped.set(type, targets);
    return targets;
  };
  if (numericKey) {
    for (const name of [...methods, ...arrowFields]) {
      if (String(Number(name)) === name) markName(name, numericKey);
    }
  }
  for (const { site, receiver } of unknownKeySites) {
    const targets = unknownKeyTargets(receiver, site);
    for (const method of targets === null ? methods : targets.names) {
      lowerer.prototypeMethodAccesses.set(method, site);
      lowerer.noteMethodSite(method, site);
    }
    for (const method of targets === null ? symbolMethods : targets.symbols)
      lowerer.replacedSymbolMethods.add(method);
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
