import { existsSync } from "node:fs";
import * as ts from "./ts7/adapter.js";
import { bodyReadsArguments } from "./arguments-usage.js";
import { isNodeModulesPath } from "./resolve.js";

/** Compiler options adopted from the project during preflight. */
export const ADOPTED_OPTIONS = [
  "strict",
  "noImplicitAny",
  "strictNullChecks",
  "strictFunctionTypes",
  "strictBindCallApply",
  "strictPropertyInitialization",
  "strictBuiltinIteratorReturn",
  "noImplicitThis",
  "alwaysStrict",
  "useUnknownInCatchVariables",
  "noUncheckedIndexedAccess",
  "exactOptionalPropertyTypes",
  "noImplicitOverride",
  "noPropertyAccessFromIndexSignature",
  "noImplicitReturns",
  "noFallthroughCasesInSwitch",
  "noUnusedLocals",
  "noUnusedParameters",
  "allowUnusedLabels",
  "allowUnreachableCode",
  "skipLibCheck",
  "customConditions",
  // Import-form interop knobs: they only change which import FORMS
  // typecheck (default imports of CJS-shaped types) — the import fence
  // rejects unsupported forms with SC-diagnostics either way, and a
  // SC1012 "not supported yet" beats a raw TS1259 at the same site.
  "esModuleInterop",
  "allowSyntheticDefaultImports",
  // JSX: the checker types JSX as the project's tsc does, and the JSX
  // lowering (jsx-source.ts) emits the calls that setting selects.
  "jsx",
  "jsxFactory",
  "jsxFragmentFactory",
  "jsxImportSource",
  "reactNamespace",
  // Decorator semantics: the checker must grade a legacy decorator against
  // the legacy signature (`(target, key, descriptor)`), not the standard
  // context call; `emitDecoratorMetadata` also changes the declared design
  // types the checker admits. Programs with the latter setting are refused
  // until the metadata lowering lands, but the checker still answers as the
  // project's tsc would.
  "experimentalDecorators",
  "emitDecoratorMetadata",
] as const;

/* ── The early-error boundary (read this before relaxing a code) ────────
 *
 * Some of the codes below do double duty: TypeScript reports them for a
 * JavaScript construct that ECMAScript ALSO makes a SyntaxError (a
 * redeclared block binding, a declaration in a statement-only position).
 * Relaxing such a code removes that construct's only rejection, so a
 * parse-negative program would start compiling and running.
 *
 * frontend/early-errors.ts owns those rejections now, under their own
 * preflight codes — SC0005 (duplicate lexical declaration in a block or
 * switch statement list), SC0006 (lexical declaration colliding with a
 * `var` in the same block), SC0007 (declaration in a single-statement
 * position), SC0008 (an ImportCall argument list the grammar does not
 * allow), SC0009 (a private name with no declaring enclosing class),
 * SC0010 (an assignment target that is not a variable or property access),
 * SC0011 (`await` where the grammar makes it an operator), SC0012
 * (`arguments` in a class field initializer or static block), SC0013 (a
 * script-top-level `using` declaration), SC0014 (assignment to `eval` or
 * `arguments` in strict code), and SC0015 (a catch parameter the block
 * redeclares). A relaxation that needs one of those rules to keep firing
 * must land with the matching rule in that pass, not rely on this table. */

/* ── The JavaScript opinion table (read this before admitting a code) ───
 *
 * TypeScript's checker reports many diagnostics about constructs that are
 * legal JavaScript with a defined runtime meaning. For a JavaScript source,
 * scriptc treats such a diagnostic as an OPINION: a row in JS_OPINIONS says
 * what the lowering sees once the diagnostic is gone, and preflight drops
 * the diagnostic at every site where the row applies. Admission is keyed on
 * the SITE: preflight records (file, span, code) only where no other filter
 * already suppressed the diagnostic (program.ts, keptErrors), so a program
 * that admits nothing takes no path of its own.
 *
 * The views:
 *
 *   checker  the checker's type is still a truthful bound on every runtime
 *            value at and after the site; the ordinary lowering applies.
 *   widen    the checker's type would lie: the binding or member the
 *            diagnostic names holds values outside it, so its storage and
 *            its reads are checked-dynamic.
 *   throw    Node throws at the construct; the construct's own lowering
 *            emits that exception, with Node's class, message and
 *            evaluation order.
 *   island   sloppy-mode-only semantics: the module belongs in a Node
 *            island. Never admitted in strict code (isStrictCode, never
 *            tsc's module opinion: tsc treats every .cjs as strict).
 *
 * `site` guards where a code is broader than the construct the row covers
 * (7032 fires on public and private setters; 2348 on Buffer and on every
 * other class called without `new`). Such a code keeps its TRIAGE_ROWS row
 * as the decision for the sites the guard excludes; a code the row admits
 * everywhere appears in exactly one table, which tsc-codes.test.ts enforces.
 *
 * Scope: JavaScript sources only (isJsSourceFileName), checker diagnostics
 * only (a syntactic diagnostic leaves a recovered AST), and — D3 — unchecked
 * JavaScript only. A checked file (`// @ts-check`, `checkJs`) keeps what the
 * project asked tsc to see; codes a checked project has always seen carry
 * `checkedJs: "enforce"`.
 *
 * `corpus` names the differential programs that pin the row against Node.
 * The rows migrated from the earlier mechanisms (the relaxed sets and the
 * triage `relax` rows) name a program where one exists; a row without one is
 * admitted on its existing evidence and is the first thing a new slice
 * should pin.
 */
export type OpinionView = "checker" | "widen" | "throw" | "island";

export interface Opinion {
  readonly view: OpinionView;
  /** The row admits only the constructs this guard accepts at the
   * diagnostic's node. The program is the one the diagnostic came from, for
   * a guard that asks the checker about the node's types, and
   * `projectCheckJs` says whether the project asked tsc to check JavaScript,
   * for a guard that has to tell a checked file from an unchecked one. */
  readonly site?: (
    node: ts.Node,
    diagnostic: ts.Diagnostic,
    program: ts.Program,
    projectCheckJs?: boolean,
  ) => boolean;
  /** Keep the diagnostic in checked JavaScript: the project asked tsc for
   * this opinion. */
  readonly checkedJs?: "enforce";
  /** Differential corpus programs that pin the admitted construct against
   * Node. */
  readonly corpus: readonly string[];
  readonly why: string;
}

/** One admitted site: a JavaScript checker diagnostic preflight dropped
 * under an opinion row. A view's lowering path is reached only through such
 * a record (lowerer.opinionAt), never by a syntactic pattern, so a program
 * that compiles today without one keeps its IR byte for byte. */
export interface AdmittedOpinion {
  readonly file: string;
  readonly pos: number;
  readonly end: number;
  readonly code: number;
  readonly view: OpinionView;
}

const CHECKER = (why: string, corpus?: readonly string[]): Opinion => ({
  view: "checker",
  why,
  corpus: corpus ?? [],
});

/** `widen`: the diagnostic names a binding or member whose storage and reads
 * become checked-dynamic (jsWidenedBindings / runtimeOptionalBindingTypes). */
const WIDEN = (why: string, corpus?: readonly string[]): Opinion => ({
  view: "widen",
  why,
  corpus: corpus ?? [],
});

/** `throw`: the site lowers to Node's exception. */
const THROW = (why: string, corpus?: readonly string[]): Opinion => ({
  view: "throw",
  why,
  corpus: corpus ?? [],
});

/** The row applies only where its guard holds; the code's TRIAGE_ROWS row
 * stays for every other site. */
const at = (site: NonNullable<Opinion["site"]>, row: Opinion): Opinion => ({ ...row, site });

/** A checked JavaScript file keeps this diagnostic. */
const inCheckedJs = (row: Opinion): Opinion => ({ ...row, checkedJs: "enforce" });

/* ---- the site guards ---- */

/** TS7032 on a PRIVATE setter stays reported: the private-element lowering
 * does not implement the shadowing and brand-check rules those programs
 * exercise, so the program keeps refusing until that lowering exists. */
const notPrivateName = (node: ts.Node, d: ts.Diagnostic): boolean =>
  !ts.isPrivateIdentifier(node) && !ts.getSourceFileOfNode(node).text.startsWith("#", d.pos ?? -1);

/** TS1533/TS1534 report a decimal escape (`\1`, `\8`) that names no
 * capture group, and TS1536 one inside a character class (`[\1]`). Without
 * the `u` or `v` flag, JavaScript reads such an escape as a legacy octal or
 * identity escape (Annex B), so `/\1/` matches "\x01" and its source can
 * be reused in a pattern that has the group. With either flag the escape
 * is a SyntaxError, and the grammar row stays. */
const nonUnicodeRegexLiteral = (node: ts.Node): boolean => {
  if (!ts.isRegularExpressionLiteral(node)) return false;
  const flags = node.text.slice(node.text.lastIndexOf("/") + 1);
  return !flags.includes("u") && !flags.includes("v");
};

/** TS2362/2363/2365 fire on an operator whose other operand is bigint-ish;
 * plain JavaScript admits the `any` operand, a primitive wrapper operand
 * (`new Number(1) * 2`) converts with ToPrimitive like any object, and a
 * BigInt operand (`5n % 2n`, `0n | 1`, `{} >> 1n`, `1n < 1`) names the
 * operator's own BigInt form — or the TypeError a mixed, Symbol or `>>>`
 * operand throws. Both operands undergo ToNumeric (or ToPrimitive for a
 * comparison) first, which is the order the checked-dynamic arithmetic,
 * bitwise and comparison lowering applies, so each shape is answerable —
 * including an operand that answers through Symbol.toPrimitive, which the
 * runtime applies ahead of valueOf/toString whichever way the key is
 * spelled (`{[Symbol.toPrimitive]: () => 9n} % 5n` answers `4n`, as Node
 * does).
 *
 * A compound assignment on a BigInt target is the exception. Node reads the
 * target, applies the operator and stores whatever came back, so a partner
 * that answers a string turns the binding into a string (`1n + {}` is
 * "1[object Object]", so `x += {}` leaves a string in `x`), and any other
 * partner reaches the mixed-type TypeError. The lowering's BigInt arms take
 * two BigInts, so the assignment would either check a string result against
 * BigInt storage or raise the compiler's own refusal at run time; tsc's
 * refusal stays for every compound assignment on a BigInt target. */
const coercibleOperatorOperand = (
  node: ts.Node,
  d: ts.Diagnostic,
  program: ts.Program,
): boolean => {
  const text = ts.flattenDiagnosticMessageText(d, "\n");
  const coercible =
    text.includes("'any'") ||
    /'(Number|String|Boolean)'/.test(text) ||
    /\bbigint\b/.test(text) ||
    /\d+n\b/.test(text);
  return coercible && !bigintCompoundTarget(node, program);
};

/** The operand expressions an arithmetic, bitwise, comparison or compound
 * assignment operator reads: both sides of a binary expression (TS2365), or
 * the operand of `++`/`--` (TS2356). The diagnostic spans the operator
 * expression itself. */
export function operatorOperandNodes(node: ts.Node): readonly ts.Node[] {
  if (ts.isBinaryExpression(node)) return [node.left, node.right];
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) return [node.operand];
  return [node];
}

/** Whether `decl` declares a JavaScript binding whose storage follows the
 * values the program writes to it: a `let`/`var` of a JavaScript source. A
 * `const` keeps the type its initializer gave it, and a catch binding's
 * snapshot is read-only in the lowering, so neither admits a retyped
 * operator or a hoisted read. */
export function jsWritableBindingDeclaration(decl: ts.Node | undefined): boolean {
  return (
    decl !== undefined &&
    ts.isVariableDeclaration(decl) &&
    ts.isIdentifier(decl.name) &&
    decl.parent !== undefined &&
    ts.isVariableDeclarationList(decl.parent) &&
    (decl.parent.flags & ts.NodeFlags.Const) === 0 &&
    (decl.parent.parent === undefined || !ts.isCatchClause(decl.parent.parent)) &&
    isJsSourceFileName(ts.getSourceFileOfNode(decl).fileName)
  );
}

/** The identifier an operand reads, when it names a JavaScript binding whose
 * storage follows the values the program writes to it
 * (jsWritableBindingDeclaration). */
export function jsWritableBindingRead(node: ts.Node, program: ts.Program): ts.Identifier | null {
  let expression: ts.Node = node;
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  if (!ts.isIdentifier(expression)) return null;
  const decl = program.getTypeChecker().getSymbolAtLocation(expression)?.valueDeclaration;
  return jsWritableBindingDeclaration(decl) ? expression : null;
}

/** Whether an operand's type is one the ordinary lowering already converts:
 * the operator's own numeric, string, BigInt or boolean form, or a value the
 * checker cannot bound (`any`/`unknown`), which the checked-dynamic path
 * takes as it is. A record, class instance or other object type is not —
 * converting it needs ToPrimitive, which the lowering applies only to a
 * checked-dynamic value. */
const operatorConvertsType = (type: ts.Type): boolean =>
  (type.flags & ts.TypeFlags.Union) !== 0
    ? ts.constituentTypes(type).every(operatorConvertsType)
    : (type.flags &
        (ts.TypeFlags.Any |
          ts.TypeFlags.Unknown |
          ts.TypeFlags.NumberLike |
          ts.TypeFlags.StringLike |
          ts.TypeFlags.BigIntLike |
          ts.TypeFlags.BooleanLike)) !==
      0;

/** Whether `type` is a union mixing the operator's string and numeric arms
 * (`const lastDot = nodeName && nodeName.lastIndexOf(".")` types `"" |
 * number`, three.js's parseTrackName): no single static form of `+` applies,
 * while Node chooses the sum or the concatenation from the value the operand
 * holds, converting it exactly as the checked-dynamic arithmetic lowering
 * does. Every arm must be one the lowering converts (operatorConvertsType);
 * an object arm has no static ToPrimitive and keeps the refusal. A union of
 * one form (`1 | 2`, `"a" | "b"`) is a form tsc already accepts, so no
 * diagnostic reaches this guard for it. */
const mixedFormOperandType = (type: ts.Type): boolean =>
  (type.flags & ts.TypeFlags.Union) !== 0 &&
  operatorConvertsType(type) &&
  ts.constituentTypes(type).some((arm) => (arm.flags & ts.TypeFlags.StringLike) !== 0) &&
  ts
    .constituentTypes(type)
    .some((arm) => (arm.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike)) !== 0);

/** Whether the operator's diagnostic comes from an operand typed as a union
 * that mixes the operator's string and numeric arms (`const lastDot = name &&
 * name.indexOf(".")` types `"" | number`): the operand holds whichever arm
 * the source produced, Node picks the sum or the concatenation from it, and
 * the checked-dynamic lowering's conversion does the same. The other operand
 * must be one the lowering already converts (or a JavaScript binding whose
 * storage the widening prepass follows). */
const jsMixedFormOperand = (node: ts.Node, _d: ts.Diagnostic, program: ts.Program): boolean => {
  if (bigintCompoundTarget(node, program)) return false;
  const checker = program.getTypeChecker();
  const operands = operatorOperandNodes(node);
  return (
    operands.some((operand) => mixedFormOperandType(checker.getTypeAtLocation(operand))) &&
    operands.every(
      (operand) =>
        operatorConvertsType(checker.getTypeAtLocation(operand)) ||
        jsWritableBindingRead(operand, program) !== null,
    )
  );
};

/** The operands TS2362/2363/2365 admit for arithmetic in plain JavaScript:
 * an `any`, wrapper or BigInt operand the operator converts
 * (coercibleOperatorOperand), and a mixed-form union operand
 * (jsMixedFormOperand). */
const convertibleOperatorOperand = (
  node: ts.Node,
  d: ts.Diagnostic,
  program: ts.Program,
): boolean => coercibleOperatorOperand(node, d, program) || jsMixedFormOperand(node, d, program);

/** Whether the operator's diagnostic comes from a JavaScript binding whose
 * checker type is the shape one assignment stored, not the value the
 * operator converts at run time: shipped JavaScript reuses a `var` for a
 * property descriptor and then for a number (`var namePropDescriptor =
 * Object.getOwnPropertyDescriptor(...); ...; 1 <= namePropDescriptor`), and
 * both React bundles do that all through their stack-frame walks. Node
 * converts whatever the binding holds — ToNumeric for `++`, ToPrimitive for
 * a comparison — and the widening prepass (widenRetypedOperatorBindings)
 * gives the binding checked-dynamic storage, so the ordinary arithmetic and
 * comparison lowering applies that conversion. Every operand of the operator
 * must be one such binding or one the lowering already converts; a static
 * record operand keeps tsc's refusal, because its conversion has no native
 * form. A checked JavaScript file keeps the diagnostic.
 */

const jsRetypedOperatorOperand = (
  node: ts.Node,
  _d: ts.Diagnostic,
  program: ts.Program,
  projectCheckJs?: boolean,
): boolean => {
  // A compound assignment on a BigInt target keeps the triage's refusal, as
  // it does for the conclusive-operand row: the lowering's BigInt arms take
  // two BigInts, and a BigInt binding's storage is not one the program
  // retyped.
  if (bigintCompoundTarget(node, program)) return false;
  const checker = program.getTypeChecker();
  let retyped = false;
  for (const operand of operatorOperandNodes(node)) {
    const binding = jsWritableBindingRead(operand, program);
    if (binding !== null) {
      if (isCheckedJsSourceFile(ts.getSourceFileOfNode(binding), projectCheckJs ?? false))
        return false;
      retyped = true;
      continue;
    }
    const type = checker.getTypeAtLocation(operand);
    if (!operatorConvertsType(type)) return false;
  }
  return retyped;
};

/** Whether the read is of a `var` the program has not assigned yet.
 * JavaScript hoists `var` and answers `undefined` for a read before the
 * first assignment (`getTargetInstFunc && …` where the function is installed
 * in a branch); the widening prepass (widenRetypedOperatorBindings) gives the
 * binding checked-dynamic storage, so the read answers the `undefined` Node
 * stored. A `let`/`const` read above its declaration is the temporal dead
 * zone (TS2448), not this code, and keeps its refusal. */
const jsHoistedVarRead = (node: ts.Node, _d: ts.Diagnostic, program: ts.Program): boolean => {
  let expression: ts.Node = node;
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  if (!ts.isIdentifier(expression)) return false;
  const decl = program.getTypeChecker().getSymbolAtLocation(expression)?.valueDeclaration;
  const list = decl?.parent;
  return (
    jsWritableBindingDeclaration(decl) &&
    list !== undefined &&
    ts.isVariableDeclarationList(list) &&
    (list.flags & ts.NodeFlags.BlockScoped) === 0
  );
};

/** Whether `node` sits in a compound assignment (`+=`, `-=`, ...) whose
 * target is a BigInt binding. */
const bigintCompoundTarget = (node: ts.Node, program: ts.Program): boolean => {
  let current: ts.Node | undefined = node;
  while (current !== undefined && !ts.isBinaryExpression(current)) current = current.parent;
  if (current === undefined) return false;
  const operator = current.operatorToken.kind;
  if (operator <= ts.SyntaxKind.FirstAssignment || operator > ts.SyntaxKind.LastAssignment)
    return false;
  const checker = program.getTypeChecker();
  return (checker.getTypeAtLocation(current.left).flags & ts.TypeFlags.BigIntLike) !== 0;
};

/** TS2469 names the operator. `'' + sym` and `sym += ''` perform ToString,
 * which the lowering sends through the runtime conversion that throws Node's
 * TypeError; `~sym` and `-sym` keep the triage's refusal because their
 * lowered form would raise a different message. */
const symbolStringOperator = (_node: ts.Node, d: ts.Diagnostic): boolean => {
  const text = ts.flattenDiagnosticMessageText(d, "\n");
  return (
    (text.includes("The '+' operator") || text.includes("The '+=' operator")) &&
    text.includes("'symbol'")
  );
};

/** An index write on a String wrapper (`new String("ab")[5] = "q"`): Node
 * adds the property past the end and ignores writes to the read-only index
 * properties (sloppy) or throws (strict), as the object does. A write
 * through any other readonly index signature keeps tsc's refusal. */
const stringWrapperReceiver = (_node: ts.Node, d: ts.Diagnostic): boolean =>
  ts.flattenDiagnosticMessageText(d, "\n").includes("type 'String'");

/** TS2632, an assignment tsgo reports because it models the target as an
 * import: a JavaScript `var`/`let` a CommonJS file initialized from a
 * `require()` call is an ordinary mutable binding, and the assignment
 * replaces the module's value (rebindable-requires.ts gives it
 * checked-dynamic storage). A real ES import binding and a `const` require
 * binding are immutable in Node too, and keep the diagnostic. */
const reboundRequireBinding = (node: ts.Node, _d: ts.Diagnostic, program: ts.Program): boolean => {
  let target: ts.Node = node;
  while (ts.isParenthesizedExpression(target)) target = target.expression;
  if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    target = target.left;
  while (ts.isParenthesizedExpression(target)) target = target.expression;
  if (!ts.isIdentifier(target)) return false;
  // tsgo gives a `var` holding require()'s result the ALIAS symbol of an
  // import: its declaration is the variable, but it carries no
  // valueDeclaration.
  const symbol = program.getTypeChecker().getSymbolAtLocation(target);
  const declaration = symbol?.declarations.find((d) => ts.isVariableDeclaration(d));
  if (declaration === undefined || !ts.isVariableDeclaration(declaration)) return false;
  const list = declaration.parent;
  if (list === undefined || !ts.isVariableDeclarationList(list)) return false;
  if ((list.flags & ts.NodeFlags.Const) !== 0) return false;
  if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined) return false;
  const init = declaration.initializer;
  if (!ts.isCallExpression(init) || !ts.isIdentifier(init.expression)) return false;
  if (init.expression.text !== "require" || init.arguments.nodes.length !== 1) return false;
  return ts.isStringLiteralLike(init.arguments.nodes[0]!);
};

/** TS2630 in a JavaScript source whose target is a function DECLARATION the
 * program reassigns: the declaration lowers to a mutable binding holding the
 * function as a checked-dynamic value (rebindable-functions.ts), which the
 * assignment replaces as Node does. A named function expression's own inner
 * binding is immutable, and its assignment keeps the diagnostic: strict code
 * throws Node's TypeError there and sloppy code ignores the write. */
const rebindableFunctionAssignment = (
  node: ts.Node,
  _d: ts.Diagnostic,
  program: ts.Program,
): boolean => {
  let target: ts.Node = node;
  while (ts.isParenthesizedExpression(target)) target = target.expression;
  if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    target = target.left;
  while (ts.isParenthesizedExpression(target)) target = target.expression;
  if (!ts.isIdentifier(target)) return false;
  const symbol = program.getTypeChecker().getSymbolAtLocation(target);
  const declaration = symbol?.valueDeclaration;
  return declaration !== undefined && ts.isFunctionDeclaration(declaration);
};

/** The deprecated `Buffer(...)` call without `new`, which Node's Buffer
 * function accepts (containers/bytes.ts lowers it), `fs.ReadStream(...)` /
 * `fs.WriteStream(...)`, which construct their stream
 * (builtins/fs-streams.ts), and `Iterator()` (2348), which throws Node's
 * TypeError at the call (iterator-prototype.ts). Every other class called
 * without `new` keeps the triage's SC1090. */
const deprecatedBufferCall = (_node: ts.Node, d: ts.Diagnostic): boolean => {
  const text = ts.flattenDiagnosticMessageText(d, "\n");
  return (
    text.includes("'BufferConstructor'") ||
    text.includes("'typeof ReadStream'") ||
    text.includes("'typeof WriteStream'") ||
    text.includes("'IteratorConstructor'")
  );
};

/** TS2684 names a call whose supplied receiver the checker's `this` type
 * rejects. Checker builds anchor the diagnostic on different nodes of the
 * same call — the callee (`base.get` in `base.get.call(el)`), the `.call`
 * access, or the whole call — so the site is asked for whichever of those
 * the marked node is. JavaScript makes the call anyway: `.call` and `.apply`
 * hand the callee whatever receiver the expression produced, and a function
 * that never reads its receiver ignores it. Admitting the call is Node-exact
 * when the callee's type declares no `this` parameter at all, or a receiver
 * it leaves as `any`/`unknown`: such a callee never reads its receiver, and
 * a value whose runtime form is checked-dynamic — a property descriptor's
 * `get`/`set`, an extracted method value — takes the receiver from the
 * ambient slot the dynamic call binds. A callee whose type declares a real
 * `this` keeps the refusal: its static call checks the receiver against that
 * type, while Node reads whatever fields the object happens to have. */
export const untypedReceiverCall = (
  node: ts.Node,
  _d: ts.Diagnostic,
  program: ts.Program,
): boolean => {
  const callee = receiverCallCallee(node);
  if (callee === null) return false;
  const checker = program.getTypeChecker();
  const target = checker.getNonNullableType(checker.getTypeAtLocation(callee));
  const signatures = checker.getCallSignatures(target);
  return (
    signatures.length > 0 &&
    signatures.every((signature) => {
      const receiver = signature.getThisParameter();
      if (receiver === undefined) return true;
      // A `this: any`/`this: unknown` parameter constrains no receiver.
      const flags = checker.getTypeOfSymbolAtLocation(receiver, callee).flags;
      return (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
    })
  );
};

/** The callee expression of the `.call`/`.apply` call that `node` marks, or
 * null when the marked node is not part of one. */
function receiverCallCallee(node: ts.Node): ts.Expression | null {
  const isCallOrApply = (access: ts.PropertyAccessExpression): boolean =>
    access.name.text === "call" || access.name.text === "apply";
  const callsThrough = (access: ts.PropertyAccessExpression): boolean => {
    const call = access.parent;
    return call !== undefined && ts.isCallExpression(call) && call.expression === access;
  };
  let context: ts.Node = node;
  while (
    context.parent !== undefined &&
    (ts.isParenthesizedExpression(context.parent) ||
      ts.isNonNullExpression(context.parent) ||
      ts.isAsExpression(context.parent) ||
      ts.isTypeAssertion(context.parent) ||
      ts.isSatisfiesExpression(context.parent))
  )
    context = context.parent;
  // The whole call.
  if (
    ts.isCallExpression(context) &&
    ts.isPropertyAccessExpression(context.expression) &&
    isCallOrApply(context.expression) &&
    callsThrough(context.expression)
  )
    return context.expression.expression;
  // The `.call`/`.apply` access itself.
  if (ts.isPropertyAccessExpression(context) && isCallOrApply(context) && callsThrough(context))
    return context.expression;
  // The callee the access names.
  const access = context.parent;
  if (
    access !== undefined &&
    ts.isPropertyAccessExpression(access) &&
    access.expression === context &&
    isCallOrApply(access) &&
    callsThrough(access)
  )
    return context as ts.Expression;
  return null;
}

/** TS17013 inside a method or accessor body (including an arrow nested in
 * one): `new.target` is legal there and always undefined, because a method is
 * not constructable. The path must enter the member through its body or a
 * parameter, which run in the method's function scope; a computed member name
 * is evaluated outside it. Global code and class field initializers keep the
 * early SyntaxError the specification makes them. */
const newTargetInMethod = (node: ts.Node, _d: ts.Diagnostic): boolean => {
  let child: ts.Node = node;
  for (let p: ts.Node | undefined = node.parent; p !== undefined; child = p, p = p.parent) {
    if (ts.isArrowFunction(p)) continue;
    if (
      ts.isMethodDeclaration(p) ||
      ts.isGetAccessorDeclaration(p) ||
      ts.isSetAccessorDeclaration(p)
    )
      return (
        p.body === child || p.parameters?.nodes.includes(child as ts.ParameterDeclaration) === true
      );
    if (ts.isFunctionLike(p) || ts.isSourceFile(p)) return false;
  }
  return false;
};

/** TS1345 at a PREFIX `!` whose boolean is discarded (`!register();`,
 * `!function () { … }();`, `!!callback();`, `!!!(callback());`): the operand
 * still evaluates once for its effects and any exception, while the value
 * the negation chain would read is never consumed. */
const discardedVoidNegation = (node: ts.Node): boolean => {
  // The diagnostic's span is the void-typed OPERAND (the call), so climb
  // to the `!` that tests it, then out of any parentheses.
  let operand: ts.Node = node;
  while (operand.parent !== undefined && ts.isParenthesizedExpression(operand.parent))
    operand = operand.parent;
  const negation = operand.parent;
  if (
    negation === undefined ||
    !ts.isPrefixUnaryExpression(negation) ||
    negation.operator !== ts.SyntaxKind.ExclamationToken
  )
    return false;
  // Every enclosing `!` and parenthesis shares the innermost negation's
  // discarded fate: the chain answers one boolean and nothing reads it.
  // A consumed chain (`const b = !!callback()`) keeps the refusal.
  let outer: ts.Node = negation;
  for (;;) {
    const parent = outer.parent;
    if (parent !== undefined && ts.isParenthesizedExpression(parent)) {
      outer = parent;
      continue;
    }
    if (
      parent !== undefined &&
      ts.isPrefixUnaryExpression(parent) &&
      parent.operator === ts.SyntaxKind.ExclamationToken
    ) {
      outer = parent;
      continue;
    }
    break;
  }
  return outer.parent !== undefined && ts.isExpressionStatement(outer.parent);
};

/** Whether the function `decl` always completes with `undefined`: a plain
 * function or method with a block body and no `return` of a value. An
 * async function answers a promise, a generator an iterator, and an arrow
 * with an expression body answers that expression, so none qualifies. */
const answersUndefined = (decl: ts.Node): boolean => {
  if (
    !(
      ts.isFunctionDeclaration(decl) ||
      ts.isFunctionExpression(decl) ||
      ts.isArrowFunction(decl) ||
      ts.isMethodDeclaration(decl)
    ) ||
    decl.asteriskToken ||
    decl.modifiers?.nodes.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)
  )
    return false;
  const body = decl.body as ts.Node | undefined;
  if (body === undefined || !ts.isBlock(body)) return false;
  let value = false;
  ts.walkPreorder(body, (node) => {
    if (value || (node !== body && ts.isFunctionLike(node))) return "skip";
    if (ts.isReturnStatement(node) && node.expression && !ts.isVoidExpression(node.expression))
      value = true;
    return undefined;
  });
  return !value;
};

/** A `const` declarator whose initializer is `node`. */
const constInitializerOf = (node: ts.Node): boolean => {
  const decl = node.parent;
  return (
    decl !== undefined &&
    ts.isVariableDeclaration(decl) &&
    decl.initializer === node &&
    decl.parent !== undefined &&
    (decl.parent.flags & ts.NodeFlags.Const) !== 0
  );
};

/** The symbol a callee names: the binding of an identifier, or the member
 * a property access or a string-keyed element access reads, through import
 * aliases. */
const calleeSymbolOf = (callee: ts.Node, checker: ts.TypeChecker): ts.Symbol | undefined => {
  let site: ts.Node | undefined = callee;
  if (ts.isPropertyAccessExpression(callee)) site = callee.name;
  else if (ts.isElementAccessExpression(callee))
    site = ts.isStringLiteralLike(callee.argumentExpression)
      ? callee.argumentExpression
      : undefined;
  else if (!ts.isIdentifier(callee)) site = undefined;
  let symbol = site === undefined ? undefined : checker.getSymbolAtLocation(site);
  if (symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias)
    symbol = checker.getAliasedSymbol(symbol);
  return symbol;
};

/** Whether a JavaScript declaration's leading documentation carries the
 * `@type` tag: the annotation a JavaScript file uses in place of a type
 * annotation. */
export const jsTypeTagIn = (decl: ts.Node, from: number): boolean =>
  ts.sourceTextRangeMatches(
    ts.getSourceFileOfNode(decl),
    from,
    ts.tokenStartOfNode(decl),
    /@type\b/,
    ts.LEADING_SPAN,
  );

/** Whether a JavaScript class field states its type with a JSDoc tag: on
 * the field itself (`item;` with the tag above it) or on the constructor
 * assignment that declares the field (`this.item = undefined;`). A field
 * declared in a TypeScript source keeps its declared type. */
export const jsFieldDeclaresTypeTag = (decl: ts.Node): boolean => {
  const sf = ts.getSourceFileOfNode(decl);
  if (!isJsSourceFileName(sf.fileName) || sf.isDeclarationFile) return false;
  if (ts.isPropertyDeclaration(decl))
    return (
      decl.parent !== undefined &&
      ts.isClassLikeDeclaration(decl.parent) &&
      // The checker reads a JavaScript field's JSDoc type into the
      // declaration's type node; the tag itself is the fallback.
      (decl.type !== undefined || jsTypeTagIn(decl, decl.pos))
    );
  const access = ts.isPropertyAccessExpression(decl)
    ? decl
    : ts.isBinaryExpression(decl) &&
        decl.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(decl.left)
      ? decl.left
      : undefined;
  if (
    access === undefined ||
    access.expression.kind !== ts.SyntaxKind.ThisKeyword ||
    !ts.isIdentifier(access.name)
  )
    return false;
  const stmt =
    access.parent !== undefined && ts.isExpressionStatement(access.parent)
      ? access.parent
      : access.parent !== undefined &&
          ts.isBinaryExpression(access.parent) &&
          access.parent.parent !== undefined &&
          ts.isExpressionStatement(access.parent.parent)
        ? access.parent.parent
        : undefined;
  return stmt !== undefined && jsTypeTagIn(access, stmt.pos);
};

/** Whether an assignment operator stores its right side in the target: `=`,
 * `||=`, `&&=` and `??=`. A JSDoc-typed binding or field these write a value
 * outside the annotation to takes checked-dynamic storage, exactly like a
 * plain assignment. */
export function jsStoresWrittenValue(kind: ts.SyntaxKind): boolean {
  return (
    kind === ts.SyntaxKind.EqualsToken ||
    kind === ts.SyntaxKind.BarBarEqualsToken ||
    kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
    kind === ts.SyntaxKind.QuestionQuestionEqualsToken
  );
}

/** Whether `node` is a write target the JavaScript widening scans
 * (analyzeJsWidenedBindings and analyzeJsWidenedFields) take into account:
 * the left side of an assignment that stores its value, or a variable
 * declaration's initializer. A destructuring target and a `for`-of binding
 * are writes those scans do not reach, so their storage would keep the
 * declared type and the write would fail in the lowering. */
const jsWideningWriteTarget = (node: ts.Node): boolean => {
  const parent: ts.Node | undefined = node.parent;
  if (parent === undefined) return false;
  if (ts.isBinaryExpression(parent))
    return parent.left === node && jsStoresWrittenValue(parent.operatorToken.kind);
  return (
    ts.isVariableDeclaration(parent) && parent.name === node && parent.initializer !== undefined
  );
};

/** The class whose layout holds a field: the class of the field's JSDoc
 * declaration in a JavaScript source (the field itself, or the constructor
 * assignment that declares it). A field the checker also declares in a
 * TypeScript source keeps that class's layout. */
export function jsFieldDeclaringClass(field: ts.Symbol): ts.ClassLikeDeclaration | undefined {
  for (const decl of field.declarations ?? []) {
    if (!jsFieldDeclaresTypeTag(decl)) continue;
    let node: ts.Node | undefined = decl;
    while (node !== undefined && !ts.isClassLikeDeclaration(node)) node = node.parent;
    if (node !== undefined && ts.isClassLikeDeclaration(node)) return node;
  }
  return undefined;
}

/** The JSDoc-typed JavaScript array field a `push` or `unshift` call appends
 * to (`this.uniforms.push(value)` over `@type {Array<Uniform>}`): the class
 * that declares the field and its name. */
export function jsArrayFieldAppendOwner(
  checker: ts.TypeChecker,
  call: ts.CallExpression,
): { decl: ts.ClassLikeDeclaration; name: string } | undefined {
  const callee = call.expression;
  if (
    !ts.isPropertyAccessExpression(callee) ||
    !ts.isIdentifier(callee.name) ||
    (callee.name.text !== "push" && callee.name.text !== "unshift")
  )
    return undefined;
  let target: ts.Expression = callee.expression;
  while (ts.isParenthesizedExpression(target)) target = target.expression;
  if (!ts.isPropertyAccessExpression(target) || !ts.isIdentifier(target.name)) return undefined;
  const field = checker.getSymbolAtLocation(target.name);
  if (field === undefined || !checker.isArrayType(checker.getTypeOfSymbol(field))) return undefined;
  const decl = jsFieldDeclaringClass(field);
  return decl === undefined ? undefined : { decl, name: target.name.text };
}

/** TS2739 on a value a JavaScript program appends to a JSDoc-typed array
 * field (jsArrayFieldAppendOwner): the array holds what is appended, so the
 * field takes checked-dynamic storage (analyzeJsWidenedFields). */
const jsArrayFieldAppend = (node: ts.Node, _d: ts.Diagnostic, program: ts.Program): boolean => {
  const call = node.parent;
  return (
    call !== undefined &&
    ts.isCallExpression(call) &&
    call.arguments.nodes.includes(node as ts.Expression) &&
    jsArrayFieldAppendOwner(program.getTypeChecker(), call) !== undefined
  );
};

/** The runtime file Node loads for a declaration file, or null when the
 * file is not a declaration file. */
function runtimeSiblingOfDeclaration(fileName: string): string | null {
  const siblings: readonly (readonly [string, string])[] = [
    [".d.ts", ".js"],
    [".d.mts", ".mjs"],
    [".d.cts", ".cjs"],
  ];
  for (const [declaration, runtime] of siblings)
    if (fileName.endsWith(declaration)) return fileName.slice(0, -declaration.length) + runtime;
  return null;
}

/** Whether the declaration carries the `static` modifier. */
function hasStaticModifier(node: ts.Node): boolean {
  return (
    node.modifiers !== undefined &&
    node.modifiers.nodes.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword)
  );
}

/** The function a value node implements when it is a function declaration,
 * an arrow or function expression, or a class expression. A binding
 * initialized by a call that returns a function (`const open = factory()`)
 * implements the returned closure, whose declaration the call's type names. */
function functionImplementationOf(
  node: ts.Node | undefined,
  checker?: ts.TypeChecker,
): ts.SignatureDeclaration | null {
  if (node === undefined) return null;
  if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && node.body !== undefined)
    return node;
  if (ts.isFunctionDeclaration(node) && node.body !== undefined) return node;
  if (checker !== undefined && (ts.isCallExpression(node) || ts.isNewExpression(node))) {
    const returned = checker.getTypeAtLocation(node);
    for (const signature of checker.getCallSignatures(returned)) {
      const declaration = signature.declaration;
      if (
        declaration !== undefined &&
        (ts.isArrowFunction(declaration) || ts.isFunctionExpression(declaration)) &&
        declaration.body !== undefined
      )
        return declaration;
    }
  }
  return null;
}

/** A runtime module's top-level implementations by local name: a function
 * declaration, a variable's initializer, or a class declaration. The FIRST
 * declaration of a name in statement order wins, the order the per-name scan
 * this replaces read them in. */
function localDeclarations(sf: ts.SourceFile): Map<string, ts.Node> {
  const locals = new Map<string, ts.Node>();
  const add = (name: string, node: ts.Node): void => {
    if (!locals.has(name)) locals.set(name, node);
  };
  for (const statement of sf.statements.nodes) {
    if (ts.isFunctionDeclaration(statement) && statement.body !== undefined) {
      if (statement.name !== undefined) add(statement.name.text, statement);
    } else if (ts.isClassDeclaration(statement)) {
      if (statement.name !== undefined) add(statement.name.text, statement);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations.nodes)
        if (ts.isIdentifier(declaration.name) && declaration.initializer !== undefined)
          add(declaration.name.text, declaration.initializer);
    }
  }
  return locals;
}

/** The export name a CommonJS assignment target writes: `module.exports`
 * answers the default export, and `exports.name` or `module.exports.name`
 * answers `name`. Null for any other target. */
function commonJsExportName(left: ts.Expression): string | null {
  const isExports = (expression: ts.Expression): boolean =>
    ts.isIdentifier(expression) && expression.text === "exports";
  const isModuleExports = (expression: ts.Expression): boolean =>
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.name) &&
    expression.name.text === "exports" &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === "module";
  if (isModuleExports(left)) return "default";
  if (
    ts.isPropertyAccessExpression(left) &&
    ts.isIdentifier(left.name) &&
    (isExports(left.expression) || isModuleExports(left.expression))
  )
    return left.name.text;
  return null;
}

/** What a runtime module exports, by exported name: a top-level declaration,
 * an export list entry (renamed exports and `as default` included), a default
 * export, or a CommonJS assignment. A re-export from another module names no
 * implementation here and is left for the module that holds it. */
const runtimeExportTables = new WeakMap<ts.SourceFile, Map<string, ts.Node>>();

function runtimeExportTable(sf: ts.SourceFile): Map<string, ts.Node> {
  // The table is read from the file's syntax, which is fixed once parsing
  // completes; a call site per argument must not rescan the module and every
  // export list's local-declaration walks. Keyed by the SourceFile object,
  // so a re-parsed copy gets its own entry. The returned map is read-only to
  // its callers.
  const cached = runtimeExportTables.get(sf);
  if (cached !== undefined) return cached;
  const exported = new Map<string, ts.Node>();
  const add = (name: string, value: ts.Node | undefined): void => {
    if (value !== undefined) exported.set(name, value);
  };
  const hasDefaultModifier = (node: ts.Node): boolean =>
    node.modifiers !== undefined &&
    node.modifiers.nodes.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
  const locals = localDeclarations(sf);
  for (const statement of sf.statements.nodes) {
    if (ts.isFunctionDeclaration(statement)) {
      if (statement.name !== undefined) add(statement.name.text, statement);
      if (hasDefaultModifier(statement)) add("default", statement);
    } else if (ts.isClassDeclaration(statement)) {
      if (statement.name !== undefined) add(statement.name.text, statement);
      if (hasDefaultModifier(statement)) add("default", statement);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations.nodes)
        if (ts.isIdentifier(declaration.name) && declaration.initializer !== undefined)
          add(declaration.name.text, declaration.initializer);
    } else if (ts.isExportDeclaration(statement)) {
      if (
        statement.exportClause === undefined ||
        !ts.isNamedExports(statement.exportClause) ||
        statement.moduleSpecifier !== undefined
      )
        continue;
      for (const specifier of statement.exportClause.elements.nodes)
        add(specifier.name.text, locals.get(specifier.propertyName?.text ?? specifier.name.text));
    } else if (ts.isExportAssignment(statement)) {
      const value = statement.expression;
      add("default", ts.isIdentifier(value) ? locals.get(value.text) : value);
    } else if (
      ts.isExpressionStatement(statement) &&
      ts.isBinaryExpression(statement.expression) &&
      statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const name = commonJsExportName(statement.expression.left);
      if (name !== null) add(name, statement.expression.right);
    }
  }
  runtimeExportTables.set(sf, exported);
  return exported;
}

/** The function a runtime value implements for a declaration's target: a
 * class constructor, a class member with the same static-ness, or a plain
 * function value. */
function implementationForExport(
  value: ts.Node | undefined,
  member: string | null,
  memberStatic: boolean,
  checker?: ts.TypeChecker,
): ts.SignatureDeclaration | null {
  if (value === undefined) return null;
  if (ts.isClassDeclaration(value) || ts.isClassExpression(value)) {
    if (member === null) {
      for (const classMember of value.members.nodes)
        if (ts.isConstructorDeclaration(classMember) && classMember.body !== undefined)
          return classMember;
      return null;
    }
    for (const classMember of value.members.nodes) {
      const name =
        classMember.name !== undefined &&
        (ts.isIdentifier(classMember.name) || ts.isStringLiteral(classMember.name))
          ? classMember.name.text
          : null;
      if (name !== member || hasStaticModifier(classMember) !== memberStatic) continue;
      if (
        (ts.isMethodDeclaration(classMember) ||
          ts.isGetAccessorDeclaration(classMember) ||
          ts.isSetAccessorDeclaration(classMember)) &&
        classMember.body !== undefined
      )
        return classMember;
      if (ts.isPropertyDeclaration(classMember))
        return functionImplementationOf(
          classMember.initializer as ts.Expression | undefined,
          checker,
        );
    }
    return null;
  }
  return member === null ? functionImplementationOf(value, checker) : null;
}

/** The exported names a runtime module may implement a declaration under, in
 * lookup order: `default` when the declaration is default-exported, its local
 * name, and every alias an export list renames it to. */
function declarationExportNames(exporting: ts.Node, localName: string): readonly string[] {
  const names: string[] = [];
  const add = (name: string): void => {
    if (!names.includes(name)) names.push(name);
  };
  if (
    exporting.modifiers !== undefined &&
    exporting.modifiers.nodes.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)
  )
    add("default");
  add(localName);
  const sf = ts.getSourceFileOfNode(exporting);
  for (const statement of sf.statements.nodes) {
    if (
      ts.isExportAssignment(statement) &&
      ts.isIdentifier(statement.expression) &&
      statement.expression.text === localName
    )
      add("default");
    if (
      ts.isExportDeclaration(statement) &&
      statement.exportClause !== undefined &&
      ts.isNamedExports(statement.exportClause)
    )
      for (const specifier of statement.exportClause.elements.nodes)
        if ((specifier.propertyName?.text ?? specifier.name.text) === localName)
          add(specifier.name.text);
  }
  return names;
}

/** The runtime module's implementation a declaration-file signature
 * describes: the exported names it may answer to, the class member a
 * signature names, and whether that member is static. */
interface RuntimeImplementationTarget {
  readonly exports: readonly string[];
  readonly member: string | null;
  readonly memberStatic: boolean;
}

/** The class or binding a declaration-file signature describes in its
 * runtime module: a function's exported names, a constructor's class, or a
 * method signature's class and member (with its static-ness). */
function runtimeImplementationTarget(
  declaration: ts.SignatureDeclaration,
): RuntimeImplementationTarget | null {
  const identifierName = (node: ts.Node): string | null =>
    node.name !== undefined && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
      ? node.name.text
      : null;
  const ownerOfClassLike = (node: ts.Node | undefined): { owner: ts.Node; name: string } | null =>
    node !== undefined &&
    (ts.isClassLikeDeclaration(node) || ts.isInterfaceDeclaration(node)) &&
    node.name !== undefined &&
    ts.isIdentifier(node.name)
      ? { owner: node, name: node.name.text }
      : null;
  if (ts.isConstructorDeclaration(declaration)) {
    const owner = ownerOfClassLike(declaration.parent);
    return owner === null
      ? null
      : {
          exports: declarationExportNames(owner.owner, owner.name),
          member: null,
          memberStatic: false,
        };
  }
  // A function type is the declaration of a `declare const f: (…) => …`
  // whose runtime module implements `f` as a function value, or of a
  // function-valued class member.
  if (ts.isFunctionTypeNode(declaration) || ts.isConstructorTypeNode(declaration)) {
    const owner = declaration.parent;
    if (
      owner === undefined ||
      !(
        ts.isVariableDeclaration(owner) ||
        ts.isPropertyDeclaration(owner) ||
        ts.isPropertySignatureDeclaration(owner)
      ) ||
      owner.name === undefined ||
      !ts.isIdentifier(owner.name)
    )
      return null;
    if (ts.isPropertyDeclaration(owner) || ts.isPropertySignatureDeclaration(owner)) {
      const holder = ownerOfClassLike(owner.parent);
      if (holder !== null)
        return {
          exports: declarationExportNames(holder.owner, holder.name),
          member: owner.name.text,
          memberStatic: hasStaticModifier(owner),
        };
    }
    return {
      exports: declarationExportNames(owner, owner.name.text),
      member: null,
      memberStatic: false,
    };
  }
  if (
    ts.isMethodDeclaration(declaration) ||
    ts.isMethodSignatureDeclaration(declaration) ||
    ts.isGetAccessorDeclaration(declaration) ||
    ts.isSetAccessorDeclaration(declaration) ||
    ts.isPropertyDeclaration(declaration) ||
    ts.isPropertySignatureDeclaration(declaration)
  ) {
    const member = identifierName(declaration);
    const holder = ownerOfClassLike(declaration.parent);
    return member === null || holder === null
      ? null
      : {
          exports: declarationExportNames(holder.owner, holder.name),
          member,
          memberStatic: hasStaticModifier(declaration),
        };
  }
  const name = identifierName(declaration);
  return name === null
    ? null
    : { exports: declarationExportNames(declaration, name), member: null, memberStatic: false };
}

/** The JavaScript implementation a resolved signature declaration names:
 * the declaration itself in a JavaScript source, or the runtime sibling of
 * a declaration file, found by the name the declaration exports. `files`
 * names the runtime modules the lowering compiles when the checking
 * program does not hold the sibling. */
function jsImplementationOf(
  declaration: ts.SignatureDeclaration,
  program: ts.Program,
  files?: readonly ts.SourceFile[],
): ts.SignatureDeclaration | undefined {
  const sf = ts.getSourceFileOfNode(declaration);
  if (isJsSourceFileName(sf.fileName))
    return declaration.body !== undefined ? declaration : undefined;
  if (!sf.isDeclarationFile) return undefined;
  const target = runtimeImplementationTarget(declaration);
  if (target === null) return undefined;
  const siblingPath = runtimeSiblingOfDeclaration(sf.fileName);
  if (siblingPath === null) return undefined;
  const runtime =
    program.getSourceFile(siblingPath) ?? files?.find((file) => file.fileName === siblingPath);
  if (runtime === undefined || runtime.isDeclarationFile) return undefined;
  const exported = runtimeExportTable(runtime);
  const checker = program.getTypeChecker();
  for (const name of target.exports) {
    const implementation = implementationForExport(
      exported.get(name),
      target.member,
      target.memberStatic,
      checker,
    );
    if (implementation !== null) return implementation;
  }
  return undefined;
}

/** Where a call or `new` argument lands: the resolved signature
 * declaration and the argument's index in its parameter list. */
function callArgumentSite(
  node: ts.Node,
  program: ts.Program,
): { declaration: ts.SignatureDeclaration; index: number } | null {
  const call = node.parent;
  if (call === undefined) return null;
  if (!ts.isCallExpression(call) && !ts.isNewExpression(call)) return null;
  const args = call.arguments;
  if (args === undefined) return null;
  const index = args.nodes.indexOf(node as ts.Expression);
  if (index < 0) return null;
  const signature = program.getTypeChecker().getResolvedSignature(call);
  const declaration = signature?.declaration;
  if (declaration === undefined || !ts.isSignatureDeclaration(declaration)) return null;
  return { declaration, index };
}

/** The JavaScript parameter a call or `new` argument reaches, when the
 * callee's runtime implementation is JavaScript in the program: the
 * parameter whose declared type the checker says the argument lacks
 * properties of. A value missing declared properties is legal JavaScript,
 * and a JavaScript function's parameter storage follows what its callers
 * pass, so preflight admits the diagnostic and the lowering widens that
 * parameter to checked-dynamic storage (analyzeJsCallArgumentParameters).
 * `files`, the lowering's modules, finds a declaration file's runtime
 * sibling when the checking program does not hold it. Null for a callee
 * declared only in TypeScript, a generic implementation, a rest or
 * destructuring parameter, and a declaration file whose runtime sibling is
 * not found. */
export function jsCallArgumentImplementationParameter(
  node: ts.Node,
  program: ts.Program,
  files?: readonly ts.SourceFile[],
): ts.ParameterDeclaration | null {
  const site = callArgumentSite(node, program);
  if (site === null) return null;
  const implementation = jsImplementationOf(site.declaration, program, files);
  if (implementation === undefined) return null;
  if (implementation.typeParameters !== undefined && implementation.typeParameters.nodes.length > 0)
    return null;
  const parameters = implementation.parameters.nodes;
  const parameter =
    parameters[site.index] ??
    (parameters[parameters.length - 1]?.dotDotDotToken !== undefined
      ? parameters[parameters.length - 1]
      : undefined);
  return parameter !== undefined && ts.isIdentifier(parameter.name) ? parameter : null;
}

/** Whether a call or `new` argument reaches a JavaScript implementation
 * the program lowers: the implementation's parameter when the program
 * holds it (jsCallArgumentImplementationParameter), or a declaration
 * file's runtime sibling Node loads when that file is not part of the
 * checking program yet. The parameter of an unannotated JavaScript
 * implementation is already checked-dynamic; one the program holds is
 * widened (analyzeJsCallArgumentParameters). Null for a callee declared
 * only in TypeScript. */
export function jsCallArgumentReachesJavaScript(node: ts.Node, program: ts.Program): boolean {
  if (jsCallArgumentImplementationParameter(node, program) !== null) return true;
  const site = callArgumentSite(node, program);
  if (site === null) return false;
  const sf = ts.getSourceFileOfNode(site.declaration);
  if (!sf.isDeclarationFile) return false;
  const sibling = runtimeSiblingOfDeclaration(sf.fileName);
  return sibling !== null && existsSync(sibling);
}

/** Whether `node` writes a JavaScript accessor property whose setter is
 * declared in a JavaScript class (`this.depthTexture = texture` over a
 * `set depthTexture(value)` documented `@type {?DepthTexture}`): the value
 * reaches the setter as Node passes it, and the pair takes and answers
 * checked-dynamic values (analyzeJsWidenedFields, jsWidenedAccessors). */
const jsAccessorWriteTarget = (node: ts.Node, program: ts.Program): boolean => {
  if (!jsWideningWriteTarget(node) || !ts.isPropertyAccessExpression(node)) return false;
  if (!ts.isIdentifier(node.name)) return false;
  const symbol = program.getTypeChecker().getSymbolAtLocation(node.name);
  return (
    symbol !== undefined &&
    symbol.declarations.some(
      (decl) =>
        ts.isSetAccessorDeclaration(decl) &&
        isJsSourceFileName(ts.getSourceFileOfNode(decl).fileName),
    )
  );
};

/** Whether `node` is the target of a write into a JavaScript binding or
 * field whose storage follows the values the program writes: a JSDoc-typed
 * target, or an unannotated `let`/`var`. TS2739 is the elaborated form of
 * the assignability diagnostics for a class or record target; in JavaScript
 * the value is legal and the storage follows what the program writes
 * (analyzeJsWidenedBindings and analyzeJsWidenedFields). The same holds
 * for a write through a JavaScript accessor (jsAccessorWriteTarget) and a
 * value appended to a JSDoc-typed array field (jsArrayFieldAppend). A
 * `const` keeps its inferred type, and a write the scans do not reach keeps
 * the code's triage decision, which refuses it instead of failing in the
 * lowering. */
const jsStorageWriteTarget = (node: ts.Node, d: ts.Diagnostic, program: ts.Program): boolean => {
  if (jsAccessorWriteTarget(node, program) || jsArrayFieldAppend(node, d, program)) return true;
  if (!jsWideningWriteTarget(node)) return false;
  const checker = program.getTypeChecker();
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)) {
    const symbol = checker.getSymbolAtLocation(node.name);
    return symbol !== undefined && jsFieldDeclaringClass(symbol) !== undefined;
  }
  if (!ts.isIdentifier(node)) return false;
  const decl = checker.getSymbolAtLocation(node)?.valueDeclaration;
  if (
    decl === undefined ||
    !ts.isVariableDeclaration(decl) ||
    !ts.isIdentifier(decl.name) ||
    !isJsSourceFileName(ts.getSourceFileOfNode(decl).fileName) ||
    decl.parent === undefined
  )
    return false;
  if (decl.parent.parent !== undefined && jsTypeTagIn(decl, decl.parent.parent.pos)) return true;
  // An unannotated `let`/`var` takes the storage the program writes to it;
  // a `const` keeps its inferred type, so its write stays refused.
  return (decl.parent.flags & ts.NodeFlags.Const) === 0;
};

/** TS2739 at a site whose storage follows the value: a write into a
 * JavaScript binding or field (jsStorageWriteTarget), or a call argument
 * reaching a JavaScript implementation's parameter, which holds whatever
 * its callers pass (jsCallArgumentImplementationParameter, widened by
 * analyzeJsCallArgumentParameters before signatures are collected). */
const jsWidenedValueSite = (node: ts.Node, d: ts.Diagnostic, program: ts.Program): boolean =>
  jsStorageWriteTarget(node, d, program) || jsCallArgumentReachesJavaScript(node, program);

/** Whether a JavaScript method joins its override family's checked-dynamic
 * slot: an ordinary method with a body, no type parameters, rest parameter
 * or `arguments` read, and neither a generator nor async. These are the
 * members whose slot the class lowering widens to the family's largest
 * arity with checked-dynamic parameters and results (virtualJsMethodArity
 * and checkedVirtualJsMethods in lowering/lower-classes.ts), so a call through any member of the family
 * passes every argument the call supplies, and each body binds the ones it
 * declares, as Node does. */
function jsFamilyMethod(decl: ts.Node): decl is ts.MethodDeclaration {
  return (
    ts.isMethodDeclaration(decl) &&
    ts.isIdentifier(decl.name) &&
    decl.body !== undefined &&
    isJsSourceFileName(ts.getSourceFileOfNode(decl).fileName) &&
    decl.asteriskToken === undefined &&
    !decl.typeParameters?.nodes.length &&
    !decl.modifiers?.nodes.some(
      (m) => m.kind === ts.SyntaxKind.AsyncKeyword || m.kind === ts.SyntaxKind.StaticKeyword,
    ) &&
    decl.parameters.nodes.every((p) => p.dotDotDotToken === undefined) &&
    !bodyReadsArguments(decl)
  );
}

/** TS2416 on a JavaScript method that overrides only JavaScript methods,
 * every one of them a family member (jsFamilyMethod). JSDoc narrows a
 * parameter per subclass (`@param {Mesh} source` over `@param {Object3D}
 * source`), and a base often declares fewer parameters than its overrides
 * (a `raycast()` that names its parameters only in a comment); the checker
 * then also rejects every `copy()` that returns `this`, because the subclass
 * no longer matches its base. Node reads none of it: a call dispatches on the
 * receiver's class and binds the arguments the call supplies. The class
 * lowering gives such a family one slot of the largest arity any member
 * declares, with checked-dynamic parameters and results, so the native call
 * is Node's. Every ancestor that declares the method must be a family member
 * too: the lowering walks the whole base chain, so one ancestor it cannot
 * give a checked-dynamic slot (a rest parameter, an `arguments` read, a
 * generator) leaves the family on the class lowering's ordinary dispatch and
 * a call that supplies extra arguments is not Node's. An override of a
 * TypeScript, built-in or accessor member keeps the refusal. */
/** TS2416 on a JavaScript method of a class declared `extends Map`: the
 * method overrides a Map.prototype member from the standard library, whose
 * TS signature (a fixed parameter list, a MapIterator result) the untyped
 * JavaScript body need not match. Node dispatches on the instance's own
 * class, and the class lowering gives the JavaScript member its own body
 * and signature; Map.prototype itself calls no overridable member except
 * `set` from the constructor's seed, which the Map-subclass lowering
 * refuses for a class that declares one. */
const jsMemberOfBuiltinMapSubclass = (
  node: ts.Node,
  _d: ts.Diagnostic,
  program: ts.Program,
): boolean => {
  const member = node.parent;
  if (member === undefined || !ts.isMethodDeclaration(member)) return false;
  // The diagnostic names the member: an identifier, or the expression of a
  // computed key (`[Symbol.iterator]`).
  if (
    member.name !== node &&
    !(ts.isComputedPropertyName(member.name) && member.name.expression === node)
  )
    return false;
  if (!ts.isIdentifier(member.name) && !ts.isComputedPropertyName(member.name)) return false;
  const owner = member.parent;
  if (owner === undefined || !ts.isClassLikeDeclaration(owner)) return false;
  if (!isJsSourceFileName(ts.getSourceFileOfNode(member).fileName)) return false;
  const checker = program.getTypeChecker();
  const symbol = owner.name === undefined ? undefined : checker.getSymbolAtLocation(owner.name);
  if (symbol === undefined) return false;
  const seen = new Set<ts.Type>();
  const reachesBuiltinMap = (type: ts.Type): boolean => {
    const target = type.isTypeReference() ? type.getTarget() : type;
    if (target === undefined || !target.isClassOrInterface() || seen.has(target)) return false;
    seen.add(target);
    const baseSymbol = target.getSymbol();
    const name = baseSymbol === undefined ? undefined : String(baseSymbol.escapedName);
    const declarations = baseSymbol?.declarations ?? [];
    if (
      (name === "Map" || name === "ReadonlyMap") &&
      declarations.some((d) => program.isSourceFileDefaultLibrary(ts.getSourceFileOfNode(d)))
    )
      return true;
    return checker.getBaseTypes(target).some(reachesBuiltinMap);
  };
  return checker.getBaseTypes(checker.getDeclaredTypeOfSymbol(symbol)).some(reachesBuiltinMap);
};

const jsMethodOverridesJsFamily = (
  node: ts.Node,
  _d: ts.Diagnostic,
  program: ts.Program,
): boolean => {
  const member = node.parent;
  if (member === undefined || !jsFamilyMethod(member) || member.name !== node) return false;
  if (!ts.isIdentifier(member.name)) return false;
  const owner = member.parent;
  if (owner === undefined || !ts.isClassLikeDeclaration(owner)) return false;
  const checker = program.getTypeChecker();
  const symbol = owner.name === undefined ? undefined : checker.getSymbolAtLocation(owner.name);
  if (symbol === undefined) return false;
  const name = member.name.text;
  // The class lowering marks the declaration it finds in each ancestor
  // (collectVirtualJsMethods walks every base), so every ancestor that
  // declares the method has to be a family member for the family to share
  // one checked-dynamic slot.
  let overridden = 0;
  const seen = new Set<ts.Type>();
  const overridesFamily = (type: ts.Type): boolean => {
    const target = type.isTypeReference() ? type.getTarget() : type;
    if (target === undefined || !target.isClassOrInterface() || seen.has(target)) return true;
    seen.add(target);
    for (const base of checker.getBaseTypes(target)) {
      const property = checker.getPropertyOfType(base, name);
      if (property !== undefined) {
        const declarations = property.declarations ?? [];
        if (declarations.length === 0 || !declarations.every(jsFamilyMethod)) return false;
        overridden++;
      }
      if (!overridesFamily(base)) return false;
    }
    return true;
  };
  return overridesFamily(checker.getDeclaredTypeOfSymbol(symbol)) && overridden > 0;
};

/** Whether `node` is the binding a `for...in` head writes each key into.
 * The key is always a string, whatever the binding was declared to hold
 * (TS2405), and analyzeJsWidenedBindings gives such a binding
 * checked-dynamic storage. A member target is not admitted here: the
 * lowering writes the key through the binding it resolves, which a member
 * access is not. */
const jsForInKeyBinding = (node: ts.Node, _d: ts.Diagnostic, program: ts.Program): boolean => {
  if (!ts.isIdentifier(node)) return false;
  const decl = program.getTypeChecker().getSymbolAtLocation(node)?.valueDeclaration;
  if (decl === undefined || !isJsSourceFileName(ts.getSourceFileOfNode(decl).fileName))
    return false;
  if (ts.isParameter(decl)) return true;
  return (
    ts.isVariableDeclaration(decl) &&
    ts.isIdentifier(decl.name) &&
    decl.parent !== undefined &&
    // A catch binding's snapshot is read-only in the lowering, which
    // refuses the write with its own diagnostic.
    !ts.isCatchClause(decl.parent) &&
    (decl.parent.flags & ts.NodeFlags.Const) === 0
  );
};

/** Whether `node`, a member access, is written: an assignment or compound
 * assignment target (directly or inside a destructuring pattern), a
 * `++`/`--` operand, a for-in/of head, or a `delete` operand. */
const memberWriteTarget = (node: ts.Node): boolean => {
  let current = node;
  for (;;) {
    const parent: ts.Node | undefined = current.parent;
    if (parent === undefined) return false;
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      ts.isSpreadElement(parent) ||
      ts.isSpreadAssignment(parent) ||
      (ts.isPropertyAssignment(parent) && parent.initializer === current)
    ) {
      current = parent;
      continue;
    }
    if (ts.isBinaryExpression(parent))
      return (
        parent.left === current &&
        parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      );
    if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
      return (
        parent.operator === ts.SyntaxKind.PlusPlusToken ||
        parent.operator === ts.SyntaxKind.MinusMinusToken
      );
    if (ts.isForInStatement(parent) || ts.isForOfStatement(parent))
      return parent.initializer === current;
    return ts.isDeleteExpression(parent);
  }
};

/** Whether some implementation file can replace the member named `name`
 * on any receiver: a write or `delete` of a property access or a
 * string-keyed element access of that name, a call argument naming it (a
 * reflective definition such as `Object.defineProperty(o, name, …)` or
 * `Reflect.set(o, name, v)`), or an object literal argument with a member
 * of that name (`Object.assign(C.prototype, { name() {} })`). A write
 * through a computed key the source does not spell is not seen. */
const methodNameWritten = (program: ts.Program, name: string): boolean => {
  const names = program.analysis.methodNameWrites;
  const known = names.get(name);
  if (known !== undefined) return known;
  let written = false;
  for (const sf of program.getImplementationSourceFiles()) {
    if (written) break;
    if (!ts.sourceTextIncludes(sf, name)) continue;
    ts.walkPreorder(sf, (node) => {
      if (written) return "skip";
      if (
        (ts.isPropertyAccessExpression(node) && node.name.text === name) ||
        (ts.isElementAccessExpression(node) &&
          ts.isStringLiteralLike(node.argumentExpression) &&
          node.argumentExpression.text === name)
      )
        written = memberWriteTarget(node);
      else if (ts.isCallExpression(node))
        written = node.arguments.nodes.some(
          (argument) =>
            (ts.isStringLiteralLike(argument) && argument.text === name) ||
            (ts.isObjectLiteralExpression(argument) &&
              argument.properties.nodes.some(
                (member) =>
                  member.name !== undefined &&
                  (ts.isIdentifier(member.name) || ts.isStringLiteralLike(member.name)) &&
                  member.name.text === name,
              )),
        );
      return undefined;
    });
  }
  names.set(name, written);
  return written;
};

/** Whether the void-typed `node` is `undefined` whenever it runs: a call
 * whose callee is a JavaScript function that answers undefined
 * (answersUndefined) and that names that function in a way no write can
 * replace while the type stays `void`, or a `const` holding such a call.
 * The callee qualifies when it is the function itself (called where it is
 * written), a function declaration's own name or an import of it (SC1090
 * refuses reassigning it), a `const` the function initializes, or a member
 * access that reads a class method whose name no code writes
 * (methodNameWritten; an override answers through the class's dispatch).
 * A function typed `() => void` by an annotation or a declaration file can
 * answer any value, and so can a reassignable binding, a property holding
 * the function, or a class method the program writes, so their calls are
 * not. */
const undefinedAtRunTime = (node: ts.Node, program: ts.Program, depth = 0): boolean => {
  if (depth > 8) return false;
  const checker = program.getTypeChecker();
  let expr = node;
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (ts.isIdentifier(expr)) {
    const decl = checker.getSymbolAtLocation(expr)?.valueDeclaration;
    return (
      decl !== undefined &&
      ts.isVariableDeclaration(decl) &&
      decl.initializer !== undefined &&
      constInitializerOf(decl.initializer) &&
      undefinedAtRunTime(decl.initializer, program, depth + 1)
    );
  }
  if (!ts.isCallExpression(expr) || expr.questionDotToken) return false;
  const decl = checker.getResolvedSignature(expr)?.declaration;
  if (
    decl === undefined ||
    !isJsSourceFileName(ts.getSourceFileOfNode(decl).fileName) ||
    !answersUndefined(decl)
  )
    return false;
  let callee: ts.Node = expr.expression;
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
  if (callee === decl) return true;
  const named = calleeSymbolOf(callee, checker)?.valueDeclaration;
  if (named === undefined) return false;
  if (ts.isFunctionDeclaration(decl)) return named === decl && ts.isIdentifier(callee);
  if (ts.isMethodDeclaration(decl)) {
    if (named !== decl || ts.isIdentifier(callee)) return false;
    if (decl.parent === undefined || !ts.isClassLikeDeclaration(decl.parent)) return false;
    const name = decl.name;
    return (
      (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isPrivateIdentifier(name)) &&
      !methodNameWritten(program, name.text)
    );
  }
  if (!ts.isIdentifier(callee) || !ts.isVariableDeclaration(named)) return false;
  let held: ts.Node = decl;
  while (held.parent !== undefined && ts.isParenthesizedExpression(held.parent)) held = held.parent;
  return named.initializer === held && constInitializerOf(held);
};

/** Whether the node carries a JSDoc `@type` tag. */
const jsDocTypeTagged = (node: ts.Node): boolean =>
  ((node as { jsDoc?: readonly { tags?: { nodes?: readonly ts.Node[] } }[] }).jsDoc ?? []).some(
    (doc) => (doc.tags?.nodes ?? []).some((tag) => tag.kind === ts.SyntaxKind.JSDocTypeTag),
  );

/** Whether a function literal written into a void slot drops its answer: its
 * own signature answers a value type while the slot types the call void, so
 * the slot's annotation, cast or contextual type gives it a void return. A
 * literal whose own body answers only void keeps the value the lowering
 * infers, and one that provably completes with `undefined` answers what the
 * erased call carries. */
function literalDropsAnswer(
  checker: ts.TypeChecker,
  impl: ts.FunctionExpression | ts.ArrowFunction,
  annotated: boolean,
): boolean {
  if (!annotated && impl.type !== undefined) annotated = true;
  if (!annotated) {
    const own = checker.getSignatureFromDeclaration(impl);
    const ownReturn = own === undefined ? undefined : checker.getReturnTypeOfSignature(own);
    if (ownReturn !== undefined && (ownReturn.flags & ts.TypeFlags.Void) === 0) annotated = true;
  }
  return annotated && !answersUndefined(impl);
}

/** Whether a call through a member drops a void-typed answer. A METHOD
 * declaration compiles the value its own body answers, so it keeps it; a
 * property or class field holding a function value written into a void-typed
 * slot adapts that value to the slot's void return and drops the answer, the
 * same as a literal. A host member answers `undefined` by its contract, and
 * a member whose declaration is not in the program cannot be judged, so
 * neither is refused. */
/** Whether a destructured binding (`const { cb } = o`) reads a member whose
 * void slot drops the answer: the property member decision of the object the
 * pattern destructures, resolved through the checker's property symbol. A
 * host module or namespace answers `undefined` by its contract, and a source
 * the analysis cannot name keeps the binding unproven. */
function destructuredDropsAnswer(
  program: ts.Program,
  checker: ts.TypeChecker,
  decl: ts.BindingElement,
  strict: boolean,
): boolean {
  const pattern = decl.parent;
  if (pattern === undefined || !ts.isObjectBindingPattern(pattern)) return true;
  const holder = pattern.parent;
  if (holder === undefined || !ts.isVariableDeclaration(holder) || holder.initializer === undefined)
    return true;
  const nameNode = decl.propertyName ?? decl.name;
  const name =
    ts.isIdentifier(nameNode) || ts.isStringLiteralLike(nameNode) ? nameNode.text : undefined;
  if (name === undefined) return true;
  const property = checker.getPropertyOfType(checker.getTypeAtLocation(holder.initializer), name);
  if (property === undefined) return true;
  const member = property.valueDeclaration ?? property.declarations?.[0];
  if (member === undefined || ts.getSourceFileOfNode(member).isDeclarationFile) return false;
  return memberDeclarationDropsAnswer(program, checker, member, strict);
}

/** Whether the program writes the member `name` anywhere: an initializer
 * that answers undefined proves the call's answer only while nothing can
 * replace the function it wrote. */
function memberNameWritten(program: ts.Program, name: ts.Node | undefined): boolean {
  if (name === undefined) return true;
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name))
    return methodNameWritten(program, name.text);
  return true;
}

/** Whether a program member declaration drops a void-typed answer written
 * into its slot. A method compiles the value its own body answers, so it
 * keeps it. Every other program member stores whatever was written into its
 * void-typed slot, and the lowering reads that stored value only where the
 * consumer keeps it; the literal written there decides whether the answer is
 * provably `undefined`. A member whose declaration is not in the program, or
 * whose stored value provably completes with `undefined`, keeps the value
 * the erased call carries. */
function memberDeclarationDropsAnswer(
  program: ts.Program,
  checker: ts.TypeChecker,
  decl: ts.Node,
  strict: boolean,
): boolean {
  if (ts.isMethodDeclaration(decl)) return false;
  if (
    (ts.isPropertyAssignment(decl) ||
      ts.isPropertyDeclaration(decl) ||
      ts.isPropertySignature(decl)) &&
    decl.initializer !== undefined
  ) {
    let init: ts.Node = decl.initializer;
    while (
      ts.isParenthesizedExpression(init) ||
      ts.isAsExpression(init) ||
      ts.isTypeAssertion(init) ||
      ts.isNonNullExpression(init) ||
      ts.isSatisfiesExpression(init)
    )
      init = init.expression;
    if (ts.isFunctionExpression(init) || ts.isArrowFunction(init)) {
      // A writable member can be replaced by a computed-key write, an aliased
      // Object.assign patch or a reflective set, which the name scan does not
      // see; a boolean coercion cannot rely on its initializer.
      if (strict) return true;
      return !(answersUndefined(init) && !memberNameWritten(program, decl.name));
    }
    // A value written elsewhere; the member machinery keeps it in the
    // consumers the corpora measure, and a boolean coercion keeps the
    // refusal.
    return strict;
  }
  return strict;
}

function memberDropsAnswer(
  program: ts.Program,
  checker: ts.TypeChecker,
  call: ts.CallExpression,
  strict: boolean,
): boolean {
  let callee: ts.Node = call.expression;
  while (
    ts.isParenthesizedExpression(callee) ||
    ts.isAsExpression(callee) ||
    ts.isTypeAssertion(callee) ||
    ts.isNonNullExpression(callee) ||
    ts.isSatisfiesExpression(callee)
  )
    callee = callee.expression;
  if (ts.isElementAccessExpression(callee) && !ts.isStringLiteralLike(callee.argumentExpression)) {
    // A key the program computes reaches a member the analysis cannot name.
    // The call's own resolution still names the host declaration it reaches
    // (`bound[Symbol.dispose]()`), whose answer is undefined by contract.
    const resolved = checker.getResolvedSignature(call)?.declaration;
    return !(resolved !== undefined && ts.getSourceFileOfNode(resolved).isDeclarationFile);
  }
  const site = ts.isPropertyAccessExpression(callee)
    ? callee.name
    : ts.isElementAccessExpression(callee)
      ? callee.argumentExpression
      : undefined;
  if (site === undefined) return false;
  let symbol = checker.getSymbolAtLocation(site);
  if (symbol === undefined) return false;
  if ((symbol.flags & ts.SymbolFlags.Alias) !== 0) symbol = checker.getAliasedSymbol(symbol);
  const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
  if (decl === undefined || ts.getSourceFileOfNode(decl).isDeclarationFile) return false;
  return memberDeclarationDropsAnswer(program, checker, decl, strict);
}

/** Whether the void-typed call `node`'s callee answers through an ABI that
 * drops its value. The lowered return ABI decides, not the callee's spelling:
 *
 * - a function literal written into a void slot compiles a void return and
 *   drops the answer (literalDropsAnswer);
 * - a callback PARAMETER answers through the declared void signature, so the
 *   adapter drops whatever the passed function returns;
 * - a MUTABLE binding or an alias lets any function flow in, so its answer is
 *   unproven;
 * - a function declaration compiles the value its body answers;
 * - a host callee (a declaration file's function, a builtin global) answers
 *   `undefined` by its contract.
 *
 * A callee whose body provably completes with `undefined` answers what the
 * erased call carries, so its read is admitted. */
export function voidCalleeDropsItsAnswer(
  node: ts.Node,
  program: ts.Program,
  /** The read coerces to a boolean (an argument to `Boolean(...)`): a
   * member the program wrote elsewhere answers through the member machinery
   * and is unproven then, so it keeps the refusal. */
  strict = false,
): boolean {
  if (!ts.isCallExpression(node)) return false;
  const checker = program.getTypeChecker();
  let callee: ts.Node = node.expression;
  // Parentheses and type-only wrappers leave the callee value alone: a
  // non-null assertion, a cast or a `satisfies` clause still names the same
  // function.
  while (
    ts.isParenthesizedExpression(callee) ||
    ts.isAsExpression(callee) ||
    ts.isTypeAssertion(callee) ||
    ts.isNonNullExpression(callee) ||
    ts.isSatisfiesExpression(callee)
  )
    callee = callee.expression;
  if (ts.isFunctionExpression(callee) || ts.isArrowFunction(callee))
    return literalDropsAnswer(checker, callee, callee.type !== undefined);
  if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))
    return memberDropsAnswer(program, checker, node, strict);
  // A function value obtained from a call (`handlers.get(key)(...)`, a
  // factory's answer) is not proven to keep its answer through the void
  // return it is called with.
  if (ts.isCallExpression(callee)) return true;
  if (!ts.isIdentifier(callee)) return false;
  let symbol = checker.getSymbolAtLocation(callee);
  if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0)
    symbol = checker.getAliasedSymbol(symbol);
  const decl = symbol?.valueDeclaration;
  if (decl === undefined || ts.getSourceFileOfNode(decl).isDeclarationFile) return false;
  if (ts.isParameter(decl)) return true;
  // A destructured binding: the same member decision for the property it
  // reads, or unproven when the pattern's source is not an object read.
  if (ts.isBindingElement(decl)) return destructuredDropsAnswer(program, checker, decl, strict);
  if (ts.isFunctionDeclaration(decl)) return false;
  if (!ts.isVariableDeclaration(decl) || decl.initializer === undefined) return false;
  // A `let`/`var` binding can hold any function by the time it is called.
  if (decl.parent === undefined || (decl.parent.flags & ts.NodeFlags.Const) === 0) return true;
  // A `@type` tag on the expression is a cast: it types the literal it wraps.
  let annotated = decl.type !== undefined || jsDocTypeTagged(decl.initializer);
  let init: ts.Node = decl.initializer;
  while (
    ts.isParenthesizedExpression(init) ||
    ts.isAsExpression(init) ||
    ts.isTypeAssertion(init) ||
    ts.isNonNullExpression(init) ||
    ts.isSatisfiesExpression(init)
  ) {
    if (jsDocTypeTagged(init)) annotated = true;
    init = init.expression;
  }
  if (ts.isFunctionExpression(init) || ts.isArrowFunction(init))
    return literalDropsAnswer(checker, init, annotated);
  // An alias of anything else keeps the refusal: the value it answers is not
  // proven.
  return true;
}

/** A void-typed truthiness operand whose value Node reads at run time: a
 * call the checker types `void` that the analysis cannot prove answers
 * undefined. The lowering performs the call through the checked-dynamic
 * invocation so the test reads the value Node's call answers
 * (lower-calls.ts). */
export function voidTruthinessNeedsRuntimeValue(node: ts.Node, program: ts.Program): boolean {
  if (!ts.isCallExpression(node)) return false;
  // The callee is a MEMBER of a plain object the program builds
  // (`Internals.d.f()`), so the lowering can give that object
  // checked-dynamic storage and read back the function the program stored
  // there, value included. A callee that is a binding, a parameter, a class
  // instance's method or a class value keeps the refusal: their storage
  // cannot follow the value a `void` signature discards.
  let callee: ts.Node = node.expression;
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
  if (
    (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) ||
    callee.questionDotToken !== undefined
  )
    return false;
  let root: ts.Node = callee.expression;
  while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root))
    root = root.expression;
  while (ts.isParenthesizedExpression(root)) root = root.expression;
  if (!ts.isIdentifier(root)) return false;
  const checker = program.getTypeChecker();
  const rootType = checker.getNonNullableType(checker.getTypeAtLocation(root));
  if ((rootType.flags & ts.TypeFlags.Object) === 0) return false;
  const objectType = rootType as ts.ObjectType;
  if ((objectType.objectFlags & ts.ObjectFlags.ClassOrInterface) !== 0) return false;
  if (checker.getSignaturesOfType(rootType, ts.SignatureKind.Call).length > 0) return false;
  if (checker.getSignaturesOfType(rootType, ts.SignatureKind.Construct).length > 0) return false;
  return !undefinedAtRunTime(node, program);
}

/** The call a void-typed truthiness operand held in a VARIABLE was
 * initialized from (`var v = Internals.d.f(); if (v)`, `return v || w`):
 * the same member call voidTruthinessNeedsRuntimeValue admits when it is
 * tested directly. Node's binding holds the value the call answered, so the
 * lowering stores that value checked-dynamically and the test reads it; a
 * later write to the binding writes the new value, as Node's assignment
 * does. Null for every other operand and every call the analysis can prove
 * answers undefined. */
export function voidTruthinessHeldCall(
  node: ts.Node,
  program: ts.Program,
): ts.CallExpression | null {
  if (!ts.isIdentifier(node)) return null;
  const decl = program.getTypeChecker().getSymbolAtLocation(node)?.valueDeclaration;
  if (decl === undefined || !ts.isVariableDeclaration(decl) || decl.initializer === undefined)
    return null;
  let call: ts.Expression = decl.initializer;
  while (ts.isParenthesizedExpression(call)) call = call.expression;
  return ts.isCallExpression(call) && voidTruthinessNeedsRuntimeValue(call, program) ? call : null;
}

export function voidTruthinessAwaitedCall(node: ts.Node, program: ts.Program): boolean {
  // The diagnostic can be reported on an enclosing parenthesized expression.
  let awaited: ts.Node = node;
  while (ts.isParenthesizedExpression(awaited)) awaited = awaited.expression;
  if (!ts.isAwaitExpression(awaited)) return false;
  let inner: ts.Expression = awaited.expression;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  return (
    ts.isCallExpression(inner) &&
    !undefinedAtRunTime(awaited, program) &&
    voidTruthinessNeedsRuntimeValue(inner, program) &&
    memberKeepsValue(program, inner) &&
    // A member that answers a promise fulfills with the value its async body
    // returns, and a void signature drops that fulfillment where the
    // function is defined. The dynamic awaited call reads undefined there,
    // so the test keeps the named refusal instead of admitting it.
    !promiseReturning(program.getTypeChecker(), inner)
  );
}

/** Whether the call answers a promise (or another thenable): its awaited
 * type differs from its own type. */
function promiseReturning(checker: ts.TypeChecker, call: ts.CallExpression): boolean {
  const type = checker.getTypeAtLocation(call);
  const awaited = checker.getAwaitedType(type);
  return awaited !== undefined && awaited !== type;
}

/** Whether the member an awaited call reads keeps the value its callee
 * answers. An object-literal METHOD declaration compiles with a
 * value-carrying return, so its answer survives; a property holding a
 * function literal written into a void-typed slot keeps the slot's void ABI
 * and drops the value, so a waited call through it answers undefined where
 * Node answers the callee's value. Only proof of the first shape admits the
 * awaited call. */
function memberKeepsValue(program: ts.Program, call: ts.CallExpression): boolean {
  const checker = program.getTypeChecker();
  let callee: ts.Node = call.expression;
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
  const site = ts.isPropertyAccessExpression(callee)
    ? callee.name
    : ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)
      ? callee.argumentExpression
      : null;
  if (site === null) return false;
  let symbol = checker.getSymbolAtLocation(site);
  if (symbol === undefined) return false;
  if ((symbol.flags & ts.SymbolFlags.Alias) !== 0) symbol = checker.getAliasedSymbol(symbol);
  const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
  if (decl === undefined) return false;
  if (ts.isMethodDeclaration(decl)) return methodReturnsOwnValue(checker, decl);
  if (ts.isPropertyAssignment(decl) && decl.initializer !== undefined) {
    const type = checker.getTypeAtLocation(decl.initializer);
    const signatures = checker.getSignaturesOfType(type, ts.SignatureKind.Call);
    return (
      signatures.length > 0 &&
      signatures.every(
        (signature) =>
          (checker.getReturnTypeOfSignature(signature).flags & ts.TypeFlags.Void) === 0,
      )
    );
  }
  return false;
}

/** Whether a method's own returns carry values it produces: at least one
 * return with a non-void expression, and none typed void or containing a
 * void-typed call. A nested function's returns answer that function. */
function methodReturnsOwnValue(checker: ts.TypeChecker, decl: ts.MethodDeclaration): boolean {
  const body = decl.body;
  if (body === undefined) return false;
  const containsVoidCall = (node: ts.Node): boolean => {
    if (
      ts.isCallExpression(node) &&
      (checker.getTypeAtLocation(node).flags & ts.TypeFlags.Void) !== 0
    )
      return true;
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isClassDeclaration(node)
    )
      return false;
    let hit = false;
    ts.forEachChild(node, (child) => {
      if (!hit && containsVoidCall(child)) hit = true;
    });
    return hit;
  };
  let found = false;
  let bad = false;
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node) && node.expression !== undefined) {
      if (
        (checker.getTypeAtLocation(node.expression).flags & ts.TypeFlags.Void) !== 0 ||
        containsVoidCall(node.expression)
      )
        bad = true;
      else found = true;
      return;
    }
    if (
      node !== body &&
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isClassDeclaration(node))
    )
      return;
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return found && !bad;
}

/** TS1345 where Node's ToBoolean of the operand is known: the boolean of a
 * discarded negation is never read, an operand that is always `undefined`
 * tests false, a call through a plain object's member reads the value
 * its callee answers (voidTruthinessNeedsRuntimeValue), and a variable that
 * held such a call reads the value it stored (voidTruthinessHeldCall). Any
 * other void-typed operand keeps the triage
 * row, because the lowering has no runtime value for it. */
const voidTruthinessKnown = (node: ts.Node, _d: ts.Diagnostic, program: ts.Program): boolean =>
  discardedVoidNegation(node) ||
  undefinedAtRunTime(node, program) ||
  voidTruthinessNeedsRuntimeValue(node, program) ||
  voidTruthinessHeldCall(node, program) !== null ||
  voidTruthinessAwaitedCall(node, program);

/* ---- family reasons ---- */

const IMPLICIT_ANY =
  "a JavaScript value with no annotation is whatever the caller passes: Node has no types to check, and the lowering maps the value dynamically";
const NULLISH_DEMAND =
  "strict-null's demand is an inference, not a rule: Node reads whatever the value is, and the use site re-checks or throws as Node does";
const NULLISH_REACHABILITY =
  "the checker's nullish reachability claim is dead-code analysis, not a rule: Node evaluates the chain left to right, and the ?? lowering tests every operand at run time";
const DYNAMIC_SHAPE =
  "assignability, arity and callability of an inferred shape are checker opinions: Node calls the value, and the lowering re-checks every lowered form per site";
const JSDOC_CLAIM =
  "a JSDoc type-space claim is documentation Node never reads: the values keep their runtime behavior and every use meets the per-site fences";

const LEGACY_REGEX_ESCAPE = at(
  nonUnicodeRegexLiteral,
  CHECKER(
    "a decimal escape without a matching group, or inside a character class, is a legacy octal or identity escape in a regex literal without the u or v flag",
    ["tests/corpus/regexp-legacy-decimal-escapes.mjs"],
  ),
);

const UNDECLARED_NAME_READ = THROW(
  "a read of an undeclared name throws Node's ReferenceError at the access (typeof answers 'undefined'); a sloppy write is SC1091",
  [
    "tests/corpus/8427-sloppy-with-island/main.js",
    "tests/corpus/8515-js-undeclared-read.js",
    "tests/corpus/8941-js-host-name-read.js",
    "tests/corpus/global-detection-typeof.cjs",
    "tests/corpus/js-type-package-global-read.js",
  ],
);

const OPINION_ROWS: readonly (readonly [number, Opinion])[] = [
  // 1320, `await` on a value with a callable `then` (JavaScript): Node
  // calls it. The lowering adopts the thenable through the checked-dynamic
  // path (the result is checked into the awaited type where it is used),
  // and refuses by name when the value has no checked-dynamic form. A
  // checked project keeps the diagnostic: it asked tsc to judge the await.
  [
    1320,
    inCheckedJs(
      CHECKER(
        "Node awaits a thenable by calling its 'then'; the lowering adopts it and checks what it hands over, and a thenable with no checked-dynamic form is refused by name",
        [
          "tests/corpus/js-await-class-thenable/main.mjs",
          "tests/corpus/js-await-function-thenable/main.mjs",
          "tests/corpus/js-await-object-thenable/main.mjs",
          "tests/corpus/js-await-thenable-errors/main.mjs",
        ],
      ),
    ),
  ],
  // legacy decimal escapes in non-Unicode regex literals
  [1533, LEGACY_REGEX_ESCAPE],
  [1534, LEGACY_REGEX_ESCAPE],
  [1536, LEGACY_REGEX_ESCAPE],
  // A bigint literal property name (`{ 0n: v }`). TypeScript's grammar
  // rejects it, but it is ordinary JavaScript: Node evaluates the key with
  // ToPropertyKey, so a BigInt names its decimal text (`{ 0x10n: v }` stores
  // "16"). The lowering spells that key (propertyKeyText in
  // expressions/object-literals.ts); a checked project keeps the diagnostic.
  [
    1539,
    inCheckedJs(
      CHECKER(
        "a bigint literal property name is legal JavaScript; Node stores the key's decimal text",
        ["tests/corpus/js-bigint-property-keys.js"],
      ),
    ),
  ],
  // implicit any (params, variables, elements, this, returns, rest,
  // construct signatures, index reads over shapes with no index signature —
  // typeof globalThis)
  [
    2683,
    CHECKER(IMPLICIT_ANY, [
      "tests/corpus/emitter-listener-this.cjs",
      "tests/corpus/timers-callback-this.cjs",
    ]),
  ],
  [
    7005,
    CHECKER(IMPLICIT_ANY, [
      "tests/corpus/8799-js-promise-statics-foreign-this.js",
      "tests/corpus/7058-pipeline-function-stages.mjs",
    ]),
  ],
  [
    7006,
    CHECKER(IMPLICIT_ANY, [
      "tests/corpus/7752-typed-array-dynamic-methods.js",
      "tests/corpus/5548-fs-callback-arguments.cjs",
    ]),
  ],
  [
    7008,
    CHECKER(IMPLICIT_ANY, [
      "tests/corpus/js-declared-fields.cjs",
      "tests/corpus/js-inherited-field-storage.js",
    ]),
  ],
  [
    7009,
    CHECKER(IMPLICIT_ANY, [
      "tests/corpus/6562-constructor-function-transform.cjs",
      "tests/corpus/es5-constructor-inspect-names.cjs",
    ]),
  ],
  [7010, CHECKER(IMPLICIT_ANY)],
  [
    7015,
    CHECKER(IMPLICIT_ANY, [
      "tests/corpus/buffer-computed-members.js",
      "tests/corpus/buffer-fs-member-reads.js",
    ]),
  ],
  [
    7017,
    CHECKER(IMPLICIT_ANY, [
      "tests/corpus/7485-global-object-own-properties.js",
      "tests/corpus/global-stored-probes.js",
    ]),
  ],
  [
    7019,
    CHECKER(IMPLICIT_ANY, [
      "tests/corpus/2567-rest-spread-forward.js",
      "tests/corpus/2568-rest-spread-forward-dynamic.js",
    ]),
  ],
  [
    7022,
    CHECKER(IMPLICIT_ANY, [
      "tests/corpus/5114-var-hoisting-js.js",
      "tests/corpus/1760-surplus-args-drop.cjs",
    ]),
  ],
  [
    7023,
    CHECKER(IMPLICIT_ANY, [
      "tests/corpus/error-prototype-tostring.js",
      "tests/corpus/function-custom-prototype.js",
    ]),
  ],
  [
    7024,
    CHECKER(IMPLICIT_ANY, [
      "tests/corpus/7450-crypto-x25519.mjs",
      "tests/corpus/7449-crypto-raw-keys.mjs",
    ]),
  ],
  [
    7031,
    CHECKER(IMPLICIT_ANY, [
      "tests/corpus/inferred-partial-destructuring.mjs",
      "tests/corpus/7437-duplex-from-signal.mjs",
    ]),
  ],
  [
    7034,
    CHECKER(IMPLICIT_ANY, [
      "tests/corpus/8799-js-promise-statics-foreign-this.js",
      "tests/corpus/5547-fs-write-stream.cjs",
    ]),
  ],
  [
    7053,
    CHECKER(IMPLICIT_ANY, [
      "tests/corpus/1731-symbol-field-shapes.cjs",
      "tests/corpus/global-symbol-cache/main.js",
    ]),
  ],
  // strict-null narrowing demands (possibly null/undefined receivers) and
  // the possibly-undefined values iterated or invoked
  [
    2531,
    CHECKER(NULLISH_DEMAND, [
      "tests/corpus/8702-js-primitive-object-coercion.js",
      "tests/corpus/js-module-function-values.js",
    ]),
  ],
  [
    2532,
    CHECKER(NULLISH_DEMAND, [
      "tests/corpus/8905-groupby-dynamic-sources.js",
      "tests/corpus/5923-matchall-groups-js.js",
    ]),
  ],
  [2533, CHECKER(NULLISH_DEMAND)],
  [
    18047,
    CHECKER(NULLISH_DEMAND, [
      "tests/corpus/fetch-body-web-stream-linked.mjs",
      "tests/corpus/8799-js-promise-statics-foreign-this.js",
    ]),
  ],
  [
    18048,
    CHECKER(NULLISH_DEMAND, [
      "tests/corpus/5923-matchall-groups-js.js",
      "tests/corpus/8079-descriptor-object-shapes.cjs",
    ]),
  ],
  [18049, CHECKER(NULLISH_DEMAND, ["tests/corpus/5303-stream-finished-callback-opts.cjs"])],
  [
    2488,
    CHECKER(NULLISH_DEMAND, [
      "tests/corpus/2602-dyn-array-destructure.js",
      "tests/corpus/8603-destructuring-catch-bindings.cjs",
    ]),
  ],
  [2721, CHECKER(NULLISH_DEMAND, ["tests/corpus/8702-js-primitive-object-coercion.js"])],
  [
    2722,
    CHECKER(NULLISH_DEMAND, [
      "tests/corpus/5909-iterator-helper-objects-js.js",
      "tests/corpus/6072-iterator-sources-js.js",
    ]),
  ],
  // assignability/arity/callability of dynamic call shapes (valid JS,
  // checked at runtime by Node; the lowerer re-checks every lowered form
  // per site) and member/existence probes over dynamic shapes (expando
  // properties, capability probes — the lowerer fences unknown members per
  // site with the SC2020 family). 2322/2345/2554/2555/2556/2559/2740/2741/
  // 2769 are CODE-checked JavaScript's: a checked file keeps them.
  [
    2322,
    inCheckedJs(
      CHECKER(DYNAMIC_SHAPE, [
        "tests/corpus/webassembly-jsapi.mjs",
        "tests/corpus/webassembly-wpt-jsapi.mjs",
      ]),
    ),
  ],
  // 2322's elaborated form when the target is a class or record: the value
  // lacks a required property. In JavaScript the assignment is legal, and
  // the storage follows the values the program writes to it
  // (analyzeJsWidenedBindings and analyzeJsWidenedFields), including a
  // JavaScript accessor pair's values and the elements a program appends to
  // a JSDoc-typed array field. A call argument reaches a JavaScript
  // implementation's parameter, which holds whatever its callers pass
  // (analyzeJsCallArgumentParameters widens it before signatures are
  // collected, and a declaration file's runtime sibling is the JavaScript
  // module the program lowers). Every other 2739 site keeps its triage row.
  [
    2739,
    at(
      jsWidenedValueSite,
      inCheckedJs(
        WIDEN(
          "the storage follows the values a JavaScript program writes to a typed target, or passes to a JavaScript function's parameter",
          [
            "tests/corpus/jsdoc-field-foreign-instance/main.js",
            "tests/corpus/js-frozen-object-reassignment.js",
            "tests/corpus/jsdoc-accessor-and-array-field-writes/main.ts",
            "tests/corpus/jsdoc-call-argument-missing-properties/main.js",
            "tests/corpus/jsdoc-call-argument-imported-parameter/main.js",
            "tests/corpus/jsdoc-call-argument-declaration-twin/main.js",
          ],
        ),
      ),
    ),
  ],
  // for-in's head, both sides. Node assigns the key string to the head's
  // binding whatever its declared type, and enumerates the right side's
  // value whatever the checker inferred there; a JavaScript program
  // retypes a head binding and reassigns a walked value all the time. A
  // binding written this way takes checked-dynamic storage
  // (analyzeJsWidenedBindings), and the lowering enumerates an admitted
  // right side dynamically.
  [
    2405,
    at(
      jsForInKeyBinding,
      inCheckedJs(
        WIDEN("the key a for-in walks is a string, so the binding it writes holds one", [
          "tests/corpus/js-retyped-for-in.js",
        ]),
      ),
    ),
  ],
  [
    2407,
    inCheckedJs(
      CHECKER(
        "for-in enumerates whatever value the right side holds; the checker's primitive type is not what the program stored",
        ["tests/corpus/js-retyped-for-in.js"],
      ),
    ),
  ],
  [
    2339,
    CHECKER(DYNAMIC_SHAPE, [
      "tests/corpus/5548-fs-callback-arguments.cjs",
      "tests/corpus/5549-fs-callback-option-checks.cjs",
    ]),
  ],
  [
    2345,
    inCheckedJs(
      CHECKER(DYNAMIC_SHAPE, [
        "tests/corpus/webassembly-wpt-jsapi.mjs",
        "tests/corpus/3035-string-positioned-search-value.js",
      ]),
    ),
  ],
  [
    2349,
    CHECKER(DYNAMIC_SHAPE, [
      "tests/corpus/webassembly-api.mjs",
      "tests/corpus/webassembly-jsapi.mjs",
    ]),
  ],
  [
    2351,
    CHECKER(DYNAMIC_SHAPE, [
      "tests/corpus/6915-dynamic-builtin-construct.mjs",
      "tests/corpus/typed-array-constructor-values.mjs",
    ]),
  ],
  [
    2367,
    CHECKER(DYNAMIC_SHAPE, [
      "tests/corpus/stdio-values.mjs",
      "tests/corpus/js-array-default-buffer.js",
    ]),
  ],
  [
    2554,
    inCheckedJs(
      CHECKER(DYNAMIC_SHAPE, [
        "tests/corpus/2571-searchparams-arg-validation.cjs",
        "tests/corpus/2597-dgram-send-ladders.cjs",
      ]),
    ),
  ],
  // TS2810 is the JavaScript spelling of TS2554 for the executor's resolve
  // parameter: a file Node runs may call resolve with no argument, which
  // settles the promise with undefined, and the lowering passes the missing
  // argument as undefined.
  [2810, inCheckedJs(CHECKER(DYNAMIC_SHAPE, ["tests/corpus/promise-resolve-without-value.js"]))],
  [
    2555,
    inCheckedJs(
      CHECKER(DYNAMIC_SHAPE, [
        "tests/corpus/js-array-proto-array-likes.js",
        "tests/corpus/3044-array-slice-splice-positions.js",
      ]),
    ),
  ],
  [
    2556,
    inCheckedJs(
      CHECKER(DYNAMIC_SHAPE, [
        "tests/corpus/5216-perf-spread-arguments.js",
        "tests/corpus/class-super-surplus-spread.mjs",
      ]),
    ),
  ],
  [
    2769,
    inCheckedJs(
      CHECKER(DYNAMIC_SHAPE, [
        "tests/corpus/7445-crypto-key-pair-options.mjs",
        "tests/corpus/5254-cipher-errors.js",
      ]),
    ),
  ],
  [
    2740,
    inCheckedJs(
      CHECKER(DYNAMIC_SHAPE, [
        "tests/corpus/6295-jose-hs256/main.mjs",
        "tests/corpus/js-array-default-buffer.js",
      ]),
    ),
  ], // 2322's elaborated form
  [
    2741,
    inCheckedJs(
      CHECKER(DYNAMIC_SHAPE, [
        "tests/corpus/webassembly-jsapi.mjs",
        "tests/corpus/5446-crypto-secret-key-errors.js",
      ]),
    ),
  ], // 2740's sibling elaboration
  [
    2559,
    inCheckedJs(
      CHECKER(DYNAMIC_SHAPE, [
        "tests/corpus/7154-crypto-cipher-info.cjs",
        "tests/corpus/5338-stream-operators-checks.cjs",
      ]),
    ),
  ],
  [
    2305,
    CHECKER(DYNAMIC_SHAPE, [
      "tests/corpus/6431-cjs-exports-rebinding/main.cjs",
      "tests/corpus/buffer-slowbuffer.cjs",
    ]),
  ],
  [
    2551,
    CHECKER(DYNAMIC_SHAPE, [
      "tests/corpus/2595-fs-arg-ladders.cjs",
      "tests/corpus/6704-ecdh-set-public-key.cjs",
    ]),
  ],
  [2724, CHECKER(DYNAMIC_SHAPE)],
  [2731, CHECKER(DYNAMIC_SHAPE, ["tests/corpus/native-proxy-env.js"])],
  // excess object-literal properties against a JSDoc-inferred contextual
  // type (and the did-you-mean variant): ordinary, working JS — the extra
  // key rides the object at runtime exactly as written (the formatter
  // idiom's expand-patterns passes an ignoreUnknown member its own JSDoc
  // type never declared)
  [
    2353,
    CHECKER(JSDOC_CLAIM, [
      "tests/corpus/5440-crypto-hash-encodings.js",
      "tests/corpus/5939-js-let-object-reassigned-wider.js",
    ]),
  ],
  [2561, CHECKER(JSDOC_CLAIM)],
  // JSDoc TYPE-SPACE claims that fail to check: a value name in a type
  // position (2749/2702), generic constraints and index types spelled in
  // typedefs (2344/2536/2538), an async @returns that is not Promise
  // (1064), and 2366's no-ending-return against a JSDoc-declared return
  // type.
  [2749, CHECKER(JSDOC_CLAIM)],
  [2702, CHECKER(JSDOC_CLAIM)],
  [2344, CHECKER(JSDOC_CLAIM)],
  [2536, CHECKER(JSDOC_CLAIM)],
  [
    2538,
    CHECKER(JSDOC_CLAIM, [
      "tests/corpus/8986-js-dynamic-key-element-read.js",
      "tests/corpus/process-env-computed-keys.js",
    ]),
  ],
  [1064, CHECKER(JSDOC_CLAIM)],
  [2366, CHECKER(JSDOC_CLAIM, ["tests/corpus/js-object-receiver-storage.js"])],
  // A subclass STATIC side that does not match its base's (2417): a static
  // method or field whose JSDoc signature differs from the inherited one
  // (`static isError(input)` on an `Error` subclass, whose base declares
  // `isError` as a type predicate). The assignment check is a type-space
  // claim about the constructor object; the member itself is an ordinary
  // static that installs on the constructor, and Node never reads the
  // signature. A checked file keeps the error: the project asked tsc for
  // it. Its instance-side sibling (2416) is admitted below only for a method
  // family the class lowering dispatches through one checked-dynamic slot.
  [2417, inCheckedJs(CHECKER(JSDOC_CLAIM, ["tests/corpus/js-subclass-static-side.js"]))],
  // A subclass METHOD whose JSDoc signature differs from the one it
  // overrides (2416): narrowed parameter types, more parameters than the
  // base declares, a different result, and the `return this` methods that
  // inherit the mismatch. The family's slot takes the largest arity with
  // checked-dynamic parameters and results (jsMethodOverridesJsFamily). Every
  // other 2416 site keeps its triage row, and a checked file keeps the
  // error: the project asked tsc for it.
  [
    2416,
    at(
      (node, diagnostic, program) =>
        jsMethodOverridesJsFamily(node, diagnostic, program) ||
        jsMemberOfBuiltinMapSubclass(node, diagnostic, program),
      inCheckedJs(
        WIDEN(
          "a JavaScript override family dispatches through one slot of the largest declared arity, with checked-dynamic parameters and results, so every call binds the arguments it supplies as Node does; a JavaScript method of a class declared `extends Map` keeps its own body and signature, as Node dispatches on the instance's class",
          [
            "tests/corpus/js-override-family-signatures/main.ts",
            "tests/corpus/js-map-subclass-method-signatures/main.js",
          ],
        ),
      ),
    ),
  ],
  // The async-iterator protocol demand (2504). Whether a value is
  // async-iterable is a runtime fact of untyped JS, exactly like the sync
  // demand: `for await` over a non-iterable value and `yield*` in an async
  // generator both lower through the runtime protocol openers, which read
  // the method, call it, and throw TypeError at the site when it is missing,
  // uncallable, or returns a non-object — the same protocol failure Node
  // reports. 2505 is the sync sibling on the typed lowering lanes and stays
  // enforced.
  [
    2504,
    CHECKER(
      "iteration membership is a runtime fact of untyped JS; the protocol openers read the method and throw Node's TypeError at the site",
    ),
  ],
  // An UNUSED @ts-expect-error: the directive annotated an error visible
  // under the project's OWN tsconfig world — scriptc's world deliberately
  // differs (adopted options, hidden declaration twins), and an unused
  // suppression changes nothing at runtime.
  [
    2578,
    CHECKER(
      "an unused @ts-expect-error annotated an error only the project's own world has; nothing changes at runtime",
    ),
  ],
  // A primitive on the left of instanceof (`"x" instanceof String`): Node
  // answers false, which the lowering folds.
  [
    2358,
    CHECKER("a primitive operand's instanceof answers false, which the lowering folds", [
      "tests/corpus/8868-class-static-has-instance-hook.js",
      "tests/corpus/js-primitive-wrappers.js",
    ]),
  ],
  // A lib-floor demand (es2024+ members under the es2023 lib): the member
  // types as the error-any and its use fences per site with the honest
  // no-lowering story instead of gating the whole program.
  [
    2550,
    CHECKER(
      "a lib-floor demand over a member the runtime may have: the member types as the error-any and its use fences per site",
    ),
  ],
  // `export *` ambiguity (2308): Node DEFINES this case — ambiguous names
  // are excluded from the star surface — where tsc asks for an explicit
  // re-export; and 2305's did-you-mean sibling 2614 joins 2305.
  [
    2308,
    CHECKER(
      "Node defines an ambiguous `export *`: the ambiguous names are excluded from the star surface",
    ),
  ],
  [
    2614,
    CHECKER("the did-you-mean spelling of a member the lowering resolves or fences at the site"),
  ],
  // A class field declared for its JSDoc type and never initialized (svelte
  // 4's `internal/dev.js` declares its `$$prop_def` family that way): Node
  // defines the field as `undefined` when the constructor runs, and the
  // class model already unions that in for an uninitialized field, so the
  // checker's strictPropertyInitialization demand has no runtime rule. A
  // project that asked tsc to check JavaScript keeps it (checkedJs).
  [
    2564,
    inCheckedJs(
      CHECKER(
        "an uninitialized class field holds `undefined` from the constructor on, and the class model unions it in",
        ["tests/corpus/jsdoc-class-field-uninitialized/main.ts"],
      ),
    ),
  ],
  // JavaScript subclasses may widen fields or add method parameters. Class
  // lowering checks native storage and override ABIs at each use.
  [
    2415,
    inCheckedJs(
      CHECKER(
        "a JavaScript subclass may widen a field or add parameters; class lowering checks storage and override ABIs at each use",
        [
          "tests/corpus/cjs-symbol-key-table/main.js",
          "tests/corpus/js-nullish-inherited-fields.mjs",
        ],
      ),
    ),
  ],
  // A private or protected constructor (`new readline.Interface(...)`, whose
  // declaration is protected): JavaScript has no constructor accessibility,
  // and Node constructs the class. Each `new` meets the lowerer's per-site
  // constructor fences.
  [
    2673,
    CHECKER(
      "JavaScript has no constructor accessibility: Node constructs the class, and each `new` meets the per-site constructor fences",
    ),
  ],
  [
    2674,
    CHECKER(
      "JavaScript has no constructor accessibility: Node constructs the class, and each `new` meets the per-site constructor fences",
      ["tests/corpus/8230-readline-interface-constructor.cjs"],
    ),
  ],
  // Unresolvable modules: Node throws WHEN the require executes — the
  // binding types as any and reached uses fence instead of passing
  // unchecked.
  [
    2307,
    CHECKER(
      "an unresolvable module fails when Node loads it: the binding types as any and reached uses fence",
      [
        "tests/corpus/dynamic-import-not-found.mjs",
        "tests/corpus/2195-require-missing-package/main.mjs",
      ],
    ),
  ],
  [
    2792,
    CHECKER(
      "an unresolvable module fails when Node loads it: the binding types as any and reached uses fence",
    ),
  ],
  // A write to a property declarations mark readonly (2540): `readonly` is a
  // type annotation that Node never sees (Next.js's types mark
  // process.env.NODE_ENV readonly; its server.js assigns it); the write
  // lowers like any other and keeps its runtime behavior.
  [
    2540,
    CHECKER(
      "`readonly` is an annotation Node never sees: the write lowers like any other and keeps its runtime behavior",
    ),
  ],
  // A resolved JavaScript module without declarations (7016): Node loads it
  // like any other module; deployment trees such as Next.js standalone
  // output ship runtime files only, so the binding types as any and its uses
  // take the dynamic paths, as for 2307.
  [
    7016,
    CHECKER(
      "a resolved JavaScript module without declarations loads like any other: the binding types as any and its uses take the dynamic paths",
      [
        "tests/corpus/6882-node-island-nested-require/main.js",
        "tests/corpus/6880-node-island-cjs-entry/main.js",
      ],
    ),
  ],
  // `delete` of a property the inference typed required (2790): JS deletes
  // any configurable property, and the lowering checks each delete's
  // receiver itself.
  [
    2790,
    CHECKER(
      "JS deletes any configurable property; the lowering checks each delete's receiver itself",
      ["tests/corpus/8066-object-hasown-delete.cjs", "tests/corpus/object-literal-members.mjs"],
    ),
  ],
  // useUnknownInCatchVariables' annotation demand ("'e' is of type
  // 'unknown'"): a JS catch clause CANNOT annotate its variable, so the
  // demand is unsatisfiable in source — exactly the implicit-any story. The
  // values stay 'unknown' and every use meets the lowerer's per-site unknown
  // fences.
  [
    18046,
    CHECKER(
      "a JS catch clause cannot annotate its variable: the demand is unsatisfiable in source, and every use meets the per-site unknown fences",
      [
        "tests/corpus/process-builtin-values.js",
        "tests/corpus/7545-string-regex-checked-arguments.js",
      ],
    ),
  ],
  [
    2571,
    CHECKER(
      "a JS catch clause cannot annotate its variable: the demand is unsatisfiable in source, and every use meets the per-site unknown fences",
      ["tests/corpus/3100-json-callback-holder.js", "tests/corpus/logical-assignment-dynamic.js"],
    ),
  ],
  // UNDECLARED NAMES in a JavaScript source: Node resolves them at run time,
  // never at compile time — a READ throws the catchable
  // `ReferenceError: <name> is not defined` at the access (`typeof` of one
  // answers "undefined"), and a sloppy-mode WRITE creates a global. The
  // lowerer turns the read into `scr_undef_global_read` (exact Node text and
  // behavior) and refuses the write with SC1091, which names the Node-island
  // route the sloppy semantics need. TypeScript input keeps the compile
  // error: an undeclared name there is a bug, not a runtime path, unless a
  // library the project's `lib` names declares it and Node defines no such
  // global (program.ts, projectLibraryName admits those sites). The checker
  // splits the one unresolved name across a family of codes that differ only
  // in the suggestion they print: 2552 is 2304's did-you-mean spelling, 2584
  // its spelling for a name another library declares (`document`, `window`:
  // Node defines neither), and 18004 the same unresolved name in SHORTHAND
  // position (`{ x }`), which the checker reports against the property
  // instead of the reference. The type-package suggestions are a code each
  // (`require` is 2580, `describe` 2582, `Bun` 2867 when the project's
  // tsconfig has no `types` field, and 2591/2593/2868 when it has one), and
  // every spelling names the same undeclared global: Node throws
  // `ReferenceError: Bun is not defined` for it whatever tsc suggests
  // installing. The unknown-name codes this list leaves out are the ones
  // that do not name an undeclared global: 2583 (a newer library's name,
  // which Node may define) and 2585/2586 (a `lib` setting).
  [2304, UNDECLARED_NAME_READ],
  [2552, UNDECLARED_NAME_READ],
  [2580, UNDECLARED_NAME_READ],
  [2581, UNDECLARED_NAME_READ],
  [2582, UNDECLARED_NAME_READ],
  [2584, UNDECLARED_NAME_READ],
  [2591, UNDECLARED_NAME_READ],
  [2592, UNDECLARED_NAME_READ],
  [2593, UNDECLARED_NAME_READ],
  [2867, UNDECLARED_NAME_READ],
  [2868, UNDECLARED_NAME_READ],
  [18004, UNDECLARED_NAME_READ],
  // ---- The checker's OPINIONS about legal JavaScript ----
  // Each diagnostic below reports that a construct is unusual for TypeScript,
  // never that it is illegal JavaScript: Node gives it a defined runtime
  // meaning and the lowerer already builds it. TypeScript input keeps every
  // one of them.
  //
  // 2869, the right operand of a `??` chain the checker calls unreachable:
  // the reachability answer is dead-code analysis, not a rule. `files.get(k)`
  // on an untyped Map answers `any`, and a middle arm spelled `void 0`
  // makes the checker report the LAST operand as unreachable; Node evaluates
  // the chain left to right and the `??` lowering tests each operand at run
  // time, so the fallback's side effects stay Node's.
  [2869, CHECKER(NULLISH_REACHABILITY, ["tests/corpus/js-nullish-coalesce-unreachable.js"])],
  //
  // 2695, an unused comma-operand left side (`(0, fn)`, `(0, [[x]] = [])`):
  // the operator evaluates the left operand for its effects and yields the
  // right one; the lowerer emits a sequence expression for it.
  [
    2695,
    CHECKER(
      "the comma operator evaluates its left operand for effects and yields the right one, which the lowerer emits as a sequence",
      ["tests/corpus/8700-js-comma-operands.js"],
    ),
  ],
  // 18050, `null`/`undefined` in an arithmetic or bitwise position
  // (`null + undefined`, `null * 3`): ToNumber gives them 0 and NaN, which
  // the numeric coercion implements for a unit literal; the demand comes
  // from strictNullChecks, not from JavaScript.
  [
    18050,
    CHECKER(
      "ToNumber gives null 0 and undefined NaN; the demand comes from strictNullChecks, not from JavaScript",
      ["tests/corpus/8702-js-nullish-arithmetic.js"],
    ),
  ],
  // 7057, a `yield` in a generator with no return-type annotation: the
  // generator protocol is untyped in JavaScript and the sent value is
  // whatever the caller passes. The generator lowering owns the channels.
  [
    7057,
    CHECKER(
      "an untyped generator's sent value is whatever the caller passes; the generator lowering owns the channels",
      ["tests/corpus/8703-js-untyped-generators.js"],
    ),
  ],
  // 7032, a set accessor whose parameter has no type annotation: a
  // JavaScript setter's parameter is whatever the caller passes. The
  // lowering gives the parameter checked-dynamic storage (`paramShape`), and
  // a read of it stays dynamic rather than checking the caller's value back
  // into the type the checker inferred from a twin getter
  // (jsWidenedBindings), so the stored value keeps its runtime identity. A
  // JSDoc `@param` type is an annotation like any other and keeps its
  // declared storage.
  [
    7032,
    at(
      notPrivateName,
      WIDEN(
        "a JavaScript setter's parameter is whatever the caller passes; its storage is checked-dynamic and a read keeps the stored value",
        ["tests/corpus/8701-js-setter-implicit-any.js"],
      ),
    ),
  ],
  // tsgo's strict CommonJS modeling fires these on JS shapes 5.9.3 accepted,
  // and the real hazards those shapes carry are fenced by scriptc's OWN
  // analysis, never by these codes — so for JS FILES ONLY they join the
  // opinions (TS sources keep the full gate; the order-parity harness holds
  // both lanes to identical verdicts, so a case where 5.9.3 itself raises one
  // of these on a JS file would fail there, not slip by):
  //  - TS2309 ("export assignment with other exported elements") on the
  //    table-then-member pattern — cjsExportDiscardReason names every export
  //    Node actually discards.
  //  - TS2323 ("cannot redeclare exported variable") on symbol-keyed expando
  //    assignments in CJS classes (`this[kSym] = v` under `module.exports =
  //    Class`) — 5.9.3 synthesized expando symbols, tsgo trips its
  //    redeclaration check instead (the corpus's countdown fixture).
  // Ordinary JavaScript functions are constructable even when the checker
  // retains only their call signature after a factory return. Heritage
  // lowering separately verifies the actual constructor implementation
  // (2507).
  [
    2309,
    CHECKER(
      "Node discards the export assignment's siblings by its own rules, which cjsExportDiscardReason names",
      [
        "tests/corpus/6151-cjs-export-chains/main.js",
        "tests/corpus/6431-cjs-exports-rebinding/main.cjs",
      ],
    ),
  ],
  [
    2323,
    CHECKER(
      "a symbol-keyed expando assignment under module.exports redeclares nothing at runtime",
      [
        "tests/corpus/cjs-symbol-key-table/main.js",
        "tests/corpus/cjs-symbol-key-collisions/main.js",
      ],
    ),
  ],
  [
    2507,
    CHECKER(
      "an ordinary JavaScript function is constructable; heritage lowering verifies the constructor implementation",
      [
        "tests/corpus/class-factory-inherited-statics.mjs",
        "tests/corpus/6020-class-extends-function-constructor.js",
      ],
    ),
  ],
  // The SC0001 triage's `relax` rows: legal JavaScript whose construct the
  // lowering already builds Node-exactly. One corpus program pins them all.
  [
    1313,
    CHECKER(
      "an empty statement as an 'if' body is legal JavaScript, and the lowering emits nothing for it",
      ["tests/corpus/8732-jsts-triage-relax/main.mjs"],
    ),
  ],
  [
    2378,
    CHECKER("a 'get' accessor with no return path is legal JavaScript and answers undefined", [
      "tests/corpus/8732-jsts-triage-relax/main.mjs",
    ]),
  ],
  [
    2447,
    CHECKER(
      "'&' on booleans is legal JavaScript: the operator converts both operands with ToInt32",
      ["tests/corpus/8732-jsts-triage-relax/main.mjs"],
    ),
  ],
  [
    2678,
    CHECKER("comparing two literal values of different types is legal JavaScript", [
      "tests/corpus/8732-jsts-triage-relax/main.mjs",
    ]),
  ],
  [
    2698,
    CHECKER(
      "object spread of null or undefined is legal JavaScript: the spread contributes no properties",
      ["tests/corpus/8732-jsts-triage-relax/main.mjs"],
    ),
  ],
  [
    2774,
    CHECKER(
      "a function reference in a condition is legal JavaScript and truthy; the condition evaluates as written",
      ["tests/corpus/8732-jsts-triage-relax/main.mjs"],
    ),
  ],
  [
    2783,
    CHECKER(
      "a later property or spread overwriting an earlier property is legal JavaScript, and the last write wins",
      ["tests/corpus/8732-jsts-triage-relax/main.mjs"],
    ),
  ],
  [
    2872,
    CHECKER("an always-truthy expression is legal JavaScript; the condition evaluates as written", [
      "tests/corpus/8732-jsts-triage-relax/main.mjs",
    ]),
  ],
  [
    2873,
    CHECKER("an always-falsy expression is legal JavaScript; the condition evaluates as written", [
      "tests/corpus/8732-jsts-triage-relax/main.mjs",
    ]),
  ],
  // Arithmetic whose other operand is bigint-ish: admitted only for an `any`
  // or a primitive wrapper operand (TS2362/2363/2365; the code's TRIAGE row,
  // where one exists, keeps the typed operand).
  [
    2362,
    at(
      convertibleOperatorOperand,
      CHECKER(
        "an 'any', wrapper or BigInt operand is plain JavaScript: the operator converts both with ToPrimitive/ToNumeric first",
        ["tests/corpus/js-primitive-wrappers.js", "tests/corpus/js-primitive-wrappers-zero-arg.js"],
      ),
    ),
  ],
  [
    2363,
    at(
      convertibleOperatorOperand,
      CHECKER(
        "an 'any', wrapper or BigInt operand is plain JavaScript: the operator converts both with ToPrimitive/ToNumeric first",
      ),
    ),
  ],
  // 2630, an assignment to a reassigned JavaScript function declaration:
  // the declaration is a mutable binding that holds the function as a
  // checked-dynamic value (rebindable-functions.ts), and the write replaces
  // it as Node does. A named function expression's inner binding keeps the
  // triage row (strict code throws there).
  [
    2630,
    at(
      rebindableFunctionAssignment,
      WIDEN(
        "a JavaScript function declaration's binding is mutable, and the declaration's value lives in checked-dynamic storage the write replaces",
        ["tests/corpus/js-function-declaration-reassigned.js"],
      ),
    ),
  ],
  [
    2365,
    at(
      (node, d, program, projectCheckJs) =>
        coercibleOperatorOperand(node, d, program) ||
        jsRetypedOperatorOperand(node, d, program, projectCheckJs) ||
        jsMixedFormOperand(node, d, program),
      CHECKER(
        "an 'any', wrapper, BigInt or retyped JavaScript binding operand is plain JavaScript: the operator converts both with ToPrimitive/ToNumeric first",
        [
          "tests/corpus/js-primitive-wrappers.js",
          "tests/corpus/1614-js-fence-dodges.cjs",
          "tests/corpus/js-retyped-operator.js",
        ],
      ),
    ),
  ],
  // TS2356 is the same conversion on an update expression: `x++` reads the
  // binding and stores ToNumeric of what it held. A binding the program
  // retyped takes checked-dynamic storage (widenRetypedOperatorBindings), so
  // the dynamic increment conversion applies; every other non-numeric
  // operand keeps the triage's refusal.
  [
    2356,
    at(
      jsRetypedOperatorOperand,
      inCheckedJs(
        WIDEN(
          "an increment or decrement converts whatever the JavaScript binding holds with ToNumeric; the binding takes checked-dynamic storage",
          ["tests/corpus/js-retyped-operator.js"],
        ),
      ),
    ),
  ],
  // A `var` read before its first assignment is `undefined` in JavaScript:
  // the declaration hoists without a value. The binding takes checked-dynamic
  // storage (widenRetypedOperatorBindings), so the read answers what Node
  // reads; the assignment later in the function stores its value as usual.
  [
    2454,
    at(
      jsHoistedVarRead,
      inCheckedJs(
        WIDEN(
          "a 'var' is undefined before its first assignment; the binding takes checked-dynamic storage so the read answers undefined",
          ["tests/corpus/js-var-read-before-assignment.js"],
        ),
      ),
    ),
  ],
  [
    2632,
    at(
      reboundRequireBinding,
      WIDEN(
        "a CommonJS 'var' holding require()'s result is an ordinary mutable binding; it takes checked-dynamic storage the write replaces",
        ["tests/corpus/cjs-reassigned-require-binding/main.cjs"],
      ),
    ),
  ],
  // `new Iterator()` (TS2511): Iterator is the one abstract class the lib
  // exposes, and Node throws its TypeError at the construction, which the
  // lowering reproduces (iterator-prototype.ts).
  [
    2511,
    THROW(
      "Node throws its TypeError when the abstract Iterator class is constructed, and the lowering reproduces it at the site",
      ["tests/corpus/js-iterator-prototype.js"],
    ),
  ],
  // A base constructor's type-argument count (TS2508): JavaScript writes no
  // type arguments, and `class X extends Iterator` names the lib's generic
  // abstract class. The heritage lowering checks the actual base.
  [
    2508,
    CHECKER(
      "JavaScript writes no type arguments, and the heritage lowering checks the actual base class",
      ["tests/corpus/js-iterator-subclass.js"],
    ),
  ],
  // A symbol operand of `+` or `+=` (TS2469): the operator's ToString throws
  // Node's TypeError, which the lowered conversion raises at the operator
  // (binary.ts and updates.ts lower it to the runtime's string and number
  // conversions). Every other operator keeps the triage's refusal.
  [
    2469,
    at(
      symbolStringOperator,
      THROW(
        "Node throws its TypeError from the ToString the operator performs, and the lowered conversion raises it at the operator",
        ["tests/corpus/9005-symbol-string-concat.js"],
      ),
    ),
  ],
  // A write through a String wrapper's index (TS2542; every other readonly
  // index signature keeps the triage's refusal).
  [
    2542,
    at(
      stringWrapperReceiver,
      CHECKER(
        "Node adds the property past the end and ignores the read-only index writes (sloppy) or throws (strict), as the object does",
        ["tests/corpus/js-primitive-wrappers.js", "tests/corpus/js-primitive-wrappers-zero-arg.js"],
      ),
    ),
  ],
  // The deprecated Buffer(...) call and fs.ReadStream/WriteStream (TS2348;
  // every other class called without `new` keeps the triage's SC1090).
  [
    2348,
    at(
      deprecatedBufferCall,
      CHECKER(
        "Node's Buffer function and the fs stream constructors accept the call without 'new', and the lowering builds them",
        [
          "tests/corpus/7529-buffer-constructor.cjs",
          "tests/corpus/8272-fs-stream-call-without-new.cjs",
        ],
      ),
    ),
  ],
  // 1345, a truthiness test of a void-typed operand: a discarded negation's
  // boolean is never read, a call of a function whose own body never
  // returns a value answers undefined, which tests false, and a call whose
  // callee the analysis cannot prove answers undefined reads the value the
  // call answered — the call runs through the checked-dynamic invocation
  // and the test reads its result, as Node's does (lower-calls.ts). The
  // operand still evaluates once for its effects and any exception. A class
  // method overridden to answer a value is dispatched by the class, which
  // carries that value. Every other void-typed operand keeps the triage row
  // below. A checked project keeps the diagnostic: it asked tsc to judge the
  // test.
  [
    1345,
    inCheckedJs(
      at(
        voidTruthinessKnown,
        CHECKER(
          "a discarded negation's boolean is never read, a call of a function whose body returns no value is undefined, and a call the analysis cannot prove answers a value is performed dynamically so the test reads that value; the operand evaluates once for its effects",
          [
            "tests/corpus/discarded-void-negation.mjs",
            "tests/corpus/js-void-call-truthiness.js",
            "tests/corpus/js-void-call-reassigned-function.js",
          ],
        ),
      ),
    ),
  ],
  // 2684, a `.call`/`.apply` whose receiver the checker's `this` type
  // rejects (an untyped JavaScript descriptor's `base.get.call(el)`). Every
  // other site — a direct call, and a callee whose type declares a `this` —
  // keeps the triage's refusal.
  [
    2684,
    at(
      untypedReceiverCall,
      CHECKER(
        "JavaScript passes whatever receiver the expression produces: a callee type that declares no 'this' never reads one, and a checked-dynamic callable takes it from the call",
        ["tests/corpus/descriptor-accessor-call.js"],
      ),
    ),
  ],
  // ---- The checker's OPINIONS that need no lowering (TS2629 and friends) ----
  // Each row below is a `checker` row: at the admitted site the checker's
  // type is still a truthful bound on every runtime value, so the ordinary
  // lowering already gives Node's answer. A JavaScript source only takes them;
  // a checked project asked tsc for its opinion, so every row here is a
  // `checkedJs: "enforce"` row (D3).
  //
  // 2408, a `return` in a set accessor: the value is discarded by [[Set]],
  // exactly as a `return` in any other call is.
  [
    2408,
    inCheckedJs(
      CHECKER(
        "a setter's `return` value is discarded by [[Set]], as Node discards every setter call's result",
        ["tests/corpus/8944-js-setter-return-values.js"],
      ),
    ),
  ],
  // 17013, `new.target` in a method or accessor body: legal JavaScript, and
  // always undefined because a method is not constructable (the lowering's
  // method-body path answers undefined; every other site keeps the early
  // SyntaxError Node raises).
  [
    17013,
    inCheckedJs(
      at(
        newTargetInMethod,
        CHECKER(
          "`new.target` in a method body is undefined: a method is not constructable, so the meta-property never denotes a constructor there",
          ["tests/corpus/8945-js-new-target-methods.js"],
        ),
      ),
    ),
  ],
  // 4104, assigning a readonly array type to a mutable one: `readonly` is an
  // annotation, and whether the write succeeds depends on the array's frozen
  // state at run time.
  [
    4104,
    inCheckedJs(
      CHECKER(
        "`readonly` is an annotation Node never sees: the assignment and the later write behave as the array's runtime state decides",
        ["tests/corpus/8949-js-readonly-write-targets.js"],
      ),
    ),
  ],
  // 2839, a condition comparing two object references the checker proves
  // distinct (`{} === {}`): the comparison lowering performs Node's
  // reference test, which is the one the checker described.
  [
    2839,
    inCheckedJs(
      CHECKER(
        "two distinct object references never pass a strict-equality test, and the comparison lowering performs that same reference test",
        ["tests/corpus/8951-js-reference-condition-comparisons.js"],
      ),
    ),
  ],
  // 2845, a condition comparing a bigint with a non-finite number or a
  // nullish value (`0n === Infinity`): strict equality compares the types
  // first, and the comparison lowering applies that same test.
  [
    2845,
    inCheckedJs(
      CHECKER(
        "a bigint never equals a non-finite number or a nullish value: the comparison lowering applies Node's type test",
        ["tests/corpus/8952-js-bigint-non-finite-comparisons.js"],
      ),
    ),
  ],
];

/** Every JavaScript checker opinion, by TypeScript code. */
export const JS_OPINIONS: ReadonlyMap<number, Opinion> = new Map(OPINION_ROWS);

/** The opinion admitting `code` in a JavaScript source, or null for a code
 * with none (the triage table's not-yet-admitted states, and codes no
 * journal has observed). */
export function jsOpinion(code: number): Opinion | null {
  return JS_OPINIONS.get(code) ?? null;
}

/* NOT relaxed, though each is legal JavaScript the checker merely dislikes:
 * the construct needs a lowering that does not exist yet, so admitting the
 * code would compile a program the lowerer cannot build correctly.
 *
 *  - TS2365 with no BigInt operand (an operator on a STATIC operand the
 *    lowerer cannot convert, `true + 1`) needs ToPrimitive on a static
 *    operand; the arithmetic lowering answers SC1043. Its BigInt forms and a
 *    union operand that mixes the string and numeric arms (`"" | number`,
 *    whose value decides between the sum and the concatenation) are admitted
 *    by the row above, because the checked-dynamic arithmetic, bitwise and
 *    comparison lowering already applies ToNumeric/ToPrimitive in Node's
 *    order. Its TS2362/2363 siblings (an arithmetic operand of the wrong
 *    type) otherwise never fire on a JS source — TypeScript only demands an
 *    operand type it knows, and an unannotated JavaScript value is `any` —
 *    so the pair has nothing to relax there. The invalid-assignment-target
 *    forms the checker does report stay refused too: `f() += g()` (TS2364)
 *    and `f()++` (TS2357) are legal JavaScript, but Node CALLS `f` and then
 *    throws a ReferenceError ("Invalid left-hand side in assignment",
 *    "Invalid left-hand side expression in postfix operation"), and the
 *    lowering has no invalid-target path that calls and then throws.
 *    TS2362/2363 keep their `any`/wrapper/BigInt and mixed-form admission.
 *  - TS2508 ("No base constructor has the specified number of type
 *    arguments", `class X extends Iterator {}`) has LEFT this list: the
 *    heritage lowering learned the callable-base path for the lib's generic
 *    abstract Iterator class, and the code is a `checker` row above.
 *  - TS1166 (a non-literal class-field key) needs a field the lowering can
 *    declare from a runtime key; the class lowering answers SC1090.
 *  - TS2704 ("The operand of a 'delete' operator cannot be a read-only
 *    property") is the `Object.defineProperty(obj, "p", ...)` idiom. The
 *    delete lowering is exact for an object literal and for a dynamic
 *    receiver, but a delete of a BUILTIN's own property
 *    (`delete String.prototype.charAt.length`,
 *    `delete Promise[Symbol.toStringTag]`) compiles and leaves the property
 *    in place, because the runtime delete has no view of the builtin's
 *    synthesized properties. Admitting the code therefore compiles programs
 *    that differ from Node (on the relaxed experiment tree, Test262
 *    Object/prototype/toLocaleString/S15.2.4.3_A9,
 *    String/prototype/charAt/S15.5.4.4_A9 and indexOf/S15.5.4.7_A9 fail).
 *    The lowering needs a builtin-receiver fence first. The baseline records
 *    255 refusal variants (191 sole, 162 files) for this code.
 *  - TS2464 (a computed property name whose type is not a literal) is exact
 *    for an OBJECT literal (the lowering converts a dynamic key with
 *    ToPropertyKey; the relaxed experiment tree passed every object-literal
 *    computed-name test), but a CLASS element name
 *    takes the class lowering's stable-key path, which neither coerces the
 *    key nor keeps Node's evaluation order: admitting the code makes
 *    `class C { [key]() {} }` with a ToPrimitive key compile and disagree
 *    with Node (Test262 computed-property-names/to-name-side-effects/class.js
 *    and expressions/class/elements/evaluation-error/computed-name-toprimitive-*
 *    fail). Class element names need the same ToPropertyKey lowering, or a
 *    refusal, before the code can be admitted.
 */

/* ── The triage table for the SC0001 tail ──────────────────────────────
 *
 * Every TypeScript code that reaches SC0001 in a JavaScript source and has
 * no JS_OPINIONS row gets one decision here. Admission lives in the opinion
 * table; this table is the NOT-YET-ADMITTED states, plus the fallback for a
 * code whose opinion row has a `site` guard (the sites the guard excludes
 * keep the decision recorded here — TS2348 refuses every class called
 * without `new` except the Buffer and fs-stream constructors, TS2542 every
 * readonly index write except a String wrapper's).
 *
 *   keep     Node rejects the program too (a JavaScript grammar or early
 *            error, or a ReferenceError/TypeError the language guarantees),
 *            so tsc's own text is the honest diagnostic and stays SC0001.
 *   refuse   legal JavaScript scriptc does not lower, and no lowering
 *            change is claimed: SC1090 names the construct.
 *   rewrite  legal JavaScript whose admission needs a lowering change:
 *            SC1090 names the construct today and marks the work.
 *
 * refuse and rewrite both emit a named SC1090 diagnostic at the
 * diagnostic's own location. The table is exhaustive over the codes the
 * Test262 journals observed that no opinion admits everywhere
 * (tsc-codes.test.ts enforces that), so a new code cannot slip through
 * untriaged.
 */

export type JsTscCodeAction = "refuse" | "rewrite" | "keep";

export type JsTscCodeTriage =
  /** Kept as SC0001: Node rejects this program too. */
  | { action: "keep"; why: string }
  /** SC1090 names an unlowered construct. */
  | { action: "refuse"; feature: string; hint: string }
  /** SC1090 names a construct whose lowering is still missing. */
  | { action: "rewrite"; feature: string; hint: string };

const KEEP_GRAMMAR =
  "a JavaScript grammar or early error: Node rejects this source with a SyntaxError, and tsc's text describes that rule";
const KEEP_EARLY_ERROR =
  "an early error whose runtime failure Node raises too (a ReferenceError or TypeError at the site); tsc's text names the rule";

const KEEP = (why: string): JsTscCodeTriage => ({ action: "keep", why });
const REFUSE = (feature: string, hint: string): JsTscCodeTriage => ({
  action: "refuse",
  feature,
  hint,
});
const REWRITE = (feature: string, hint: string): JsTscCodeTriage => ({
  action: "rewrite",
  feature,
  hint,
});

const TRIAGE_ROWS: readonly (readonly [number, JsTscCodeTriage])[] = [
  [1005, KEEP(KEEP_GRAMMAR)],
  [1010, KEEP(KEEP_GRAMMAR)],
  [1014, KEEP(KEEP_GRAMMAR)],
  [1042, KEEP(KEEP_GRAMMAR)],
  // A JavaScript setter's default parameter is admitted in preflight
  // (program.ts, jsSetterParameterInitializerSuppressed): the TypeScript
  // grammar rule forbids it, Node applies the default. The row stays as the
  // table's decision for the code.
  [1052, KEEP(KEEP_GRAMMAR)],
  [1054, KEEP(KEEP_GRAMMAR)],
  [1089, KEEP(KEEP_GRAMMAR)],
  [1101, KEEP(KEEP_GRAMMAR)],
  [1102, KEEP(KEEP_GRAMMAR)],
  [1104, KEEP(KEEP_GRAMMAR)],
  [1105, KEEP(KEEP_GRAMMAR)],
  [1106, KEEP(KEEP_GRAMMAR)],
  [1109, KEEP(KEEP_GRAMMAR)],
  [1113, KEEP(KEEP_GRAMMAR)],
  [1114, KEEP(KEEP_GRAMMAR)],
  [1117, KEEP(KEEP_GRAMMAR)],
  [1119, KEEP(KEEP_GRAMMAR)],
  [1121, KEEP(KEEP_GRAMMAR)],
  [1123, KEEP(KEEP_GRAMMAR)],
  [1125, KEEP(KEEP_GRAMMAR)],
  [1127, KEEP(KEEP_GRAMMAR)],
  [1134, KEEP(KEEP_GRAMMAR)],
  [1142, KEEP(KEEP_GRAMMAR)],
  [1156, KEEP(KEEP_GRAMMAR)],
  [1163, KEEP(KEEP_GRAMMAR)],
  [
    1166,
    REWRITE(
      "a computed class field name whose type is not a string, number, or symbol literal",
      "the class-field lowering needs the key computed at class-definition time, which is the value Node uses",
    ),
  ],
  [1189, KEEP(KEEP_GRAMMAR)],
  [1198, KEEP(KEEP_GRAMMAR)],
  [1200, KEEP(KEEP_GRAMMAR)],
  [1210, KEEP(KEEP_GRAMMAR)],
  [1214, KEEP(KEEP_GRAMMAR)],
  [1215, KEEP(KEEP_GRAMMAR)],
  [1260, KEEP(KEEP_GRAMMAR)],
  [1262, KEEP(KEEP_GRAMMAR)],
  [1312, KEEP(KEEP_GRAMMAR)],
  [1329, KEEP(KEEP_GRAMMAR)],
  [1341, KEEP(KEEP_GRAMMAR)],
  // The 1345 opinion row admits the sites whose truthiness is known; any
  // other void-typed operand (a callback typed `() => void`, a function a
  // binding can replace) can hold a value at run time, and the test needs a
  // runtime value that the lowering does not model.
  [
    1345,
    REWRITE(
      "a truthiness test of a void-typed expression that can hold a value",
      "the checker types the operand 'void', but a callback typed that way can return a value at run time; the test needs a runtime value that the lowering does not model",
    ),
  ],
  [1359, KEEP(KEEP_GRAMMAR)],
  [1368, KEEP(KEEP_GRAMMAR)],
  [1451, KEEP(KEEP_GRAMMAR)],
  [1487, KEEP(KEEP_GRAMMAR)],
  [1488, KEEP(KEEP_GRAMMAR)],
  [1489, KEEP(KEEP_GRAMMAR)],
  [1492, KEEP(KEEP_GRAMMAR)],
  [1493, KEEP(KEEP_GRAMMAR)],
  [1494, KEEP(KEEP_GRAMMAR)],
  [1514, KEEP(KEEP_GRAMMAR)],
  [1532, KEEP(KEEP_GRAMMAR)],
  [1533, KEEP(KEEP_GRAMMAR)],
  [1534, KEEP(KEEP_GRAMMAR)],
  [1536, KEEP(KEEP_GRAMMAR)],
  [2300, KEEP(KEEP_EARLY_ERROR)],
  [2335, KEEP(KEEP_GRAMMAR)],
  [2337, KEEP(KEEP_GRAMMAR)],
  [
    2348,
    REWRITE(
      "calling a class constructor without 'new'",
      "Node throws the 'Class constructor ... cannot be invoked without new' TypeError at the call",
    ),
  ],
  [
    2356,
    REFUSE(
      "arithmetic on an operand the checker types as non-numeric",
      "the construct is legal JavaScript: admitting it needs a differential proof that the lowering is Node-exact — the checker's refusal stands until then",
    ),
  ],
  [2357, KEEP(KEEP_GRAMMAR)],
  [
    2359,
    REWRITE(
      "an 'instanceof' right operand that is not callable",
      "Node throws the 'Right-hand side of instanceof is not callable' TypeError at the expression",
    ),
  ],
  [2364, KEEP(KEEP_EARLY_ERROR)],
  [
    2372,
    REWRITE(
      "a parameter default that references its own parameter",
      "Node throws a ReferenceError when the parameter is initialized (the parameter environment's temporal dead zone)",
    ),
  ],
  [
    2373,
    REWRITE(
      "a parameter default that references a later parameter",
      "Node throws a ReferenceError when the parameter is initialized (the parameter environment's temporal dead zone)",
    ),
  ],
  [
    2377,
    REWRITE(
      "a derived constructor that never calls 'super'",
      "Node throws a ReferenceError when the constructor returns; the lowering needs the uninitialized-this path",
    ),
  ],
  [2392, KEEP(KEEP_GRAMMAR)],
  [2393, KEEP(KEEP_GRAMMAR)],
  [
    2403,
    REWRITE(
      "a 'var' redeclared with a value of a different type",
      "the lowering pins the first declaration's storage type; a redeclaration must widen it (sloppy Annex B semantics)",
    ),
  ],
  [2406, KEEP(KEEP_GRAMMAR)],
  [
    2409,
    REWRITE(
      "a constructor signature whose return type is not the instance type",
      "a JSDoc @constructor signature has to describe the instance it builds",
    ),
  ],
  [
    2416,
    REFUSE(
      "a subclass member whose type differs from its base's",
      "the construct is legal JavaScript: admitting it needs a differential proof that the lowering is Node-exact — the checker's refusal stands until then",
    ),
  ],
  [
    2418,
    REFUSE(
      "a computed class member whose value type differs from the checker's expectation",
      "the construct is legal JavaScript: admitting it needs a differential proof that the lowering is Node-exact — the checker's refusal stands until then",
    ),
  ],
  [
    2448,
    REWRITE(
      "a block-scoped variable read above its declaration",
      "Node throws a ReferenceError (the temporal dead zone); the lowering needs a TDZ-carrying binding",
    ),
  ],
  [2451, KEEP(KEEP_GRAMMAR)],
  [
    2454,
    REFUSE(
      "a 'var' read before its assignment",
      "the construct is legal JavaScript: admitting it needs a differential proof that the lowering is Node-exact — the checker's refusal stands until then",
    ),
  ],
  // The `+` and `+=` forms have left this decision: the JS_OPINIONS row above
  // admits them where the lowering reproduces Node's TypeError. This row
  // stays for the operators whose lowered form would throw another message.
  [
    2469,
    REWRITE(
      "another operator on a symbol operand (`~sym`, `-sym`)",
      "Node throws a TypeError ('Cannot convert a Symbol value to a number') at the operator, and the lowering would raise a differently worded one",
    ),
  ],
  [2481, KEEP(KEEP_GRAMMAR)],
  [2487, KEEP(KEEP_GRAMMAR)],
  [
    2490,
    REWRITE(
      "an iterator whose 'next()' result the checker cannot prove carries a 'value' property",
      "the iteration protocols throw a TypeError when 'next()' returns a non-object",
    ),
  ],
  [2491, KEEP(KEEP_GRAMMAR)],
  [2492, KEEP(KEEP_EARLY_ERROR)],
  [
    2493,
    REWRITE(
      "reading an element of an empty tuple-typed array",
      "the read answers undefined in JavaScript; the tuple lowering must not assume the element exists",
    ),
  ],
  [
    2506,
    REWRITE(
      "a class whose 'extends' expression references the class itself",
      "Node throws a ReferenceError when the class is defined",
    ),
  ],
  // TS2511 (instantiating an abstract class) has LEFT this table: `new
  // Iterator()` is a JS_OPINIONS `throw` row above, so no JavaScript site
  // reaches this decision any more.
  [2524, KEEP(KEEP_GRAMMAR)],
  [
    2537,
    REFUSE(
      "an index read over a type with no matching index signature",
      "the construct is legal JavaScript: admitting it needs a differential proof that the lowering is Node-exact — the checker's refusal stands until then",
    ),
  ],
  [
    2539,
    REWRITE(
      "assigning to 'undefined'",
      "sloppy mode ignores the write and strict mode throws a TypeError; the lowering needs the mode-dependent path",
    ),
  ],
  [
    2542,
    REFUSE(
      "a write through a readonly index signature",
      "readonly is an annotation: whether the write succeeds or throws depends on the object's frozen state at run time, which the lowering does not model",
    ),
  ],
  [
    2547,
    REWRITE(
      "an async iterator whose 'next()' result the checker cannot prove is a promise for a 'value' object",
      "the async iteration protocol throws a TypeError when the promise resolves to a non-object",
    ),
  ],
  [
    2565,
    REFUSE(
      "reading 'prototype' before its assignment",
      "the declaration's definite-assignment rule; assign 'prototype' before the read",
    ),
  ],
  [
    2576,
    REFUSE(
      "an instance read of a member the checker knows only as static",
      "the instance read answers undefined in JavaScript; declare the member on the instance to read it, or reach the class object",
    ),
  ],
  [
    2588,
    REWRITE(
      "assigning to a 'const' binding",
      "Node throws a TypeError at the assignment (strict mode, and always in modules)",
    ),
  ],
  [
    2629,
    REWRITE(
      "assigning to a class binding",
      "a class declaration's outer binding is mutable, so Node replaces it, but the class's name inside its own body is an immutable inner binding for a declaration and a named class expression alike: strict code throws a TypeError assigning it once initialized, and a ReferenceError assigning (or reading) it before initialization, which a computed member name runs in. The class lowering does not model the assignment",
    ),
  ],
  [
    2630,
    REWRITE(
      "assigning to a function binding",
      "a function declaration's binding is mutable, so Node replaces it; only a named function expression's inner binding is immutable, where strict code throws a TypeError. The function lowering does not model either assignment",
    ),
  ],
  [2660, KEEP(KEEP_GRAMMAR)],
  [2662, KEEP(KEEP_GRAMMAR)],
  // 2684 has a JS_OPINIONS row for a `.call`/`.apply` on a callee type that
  // declares no `this`; every other site keeps this refusal.
  [
    2684,
    REWRITE(
      "a call whose 'this' type the checker rejects",
      "JavaScript passes whatever receiver the expression produces; a callee whose type declares a 'this' keeps the this-context gap (W6)",
    ),
  ],
  [
    2699,
    REFUSE(
      "a static class member named 'prototype'",
      "Node throws a TypeError when the class is defined; rename the member",
    ),
  ],
  [
    2700,
    REWRITE(
      "a rest element over a null or undefined value",
      "Node throws a TypeError when the pattern is assigned",
    ),
  ],
  [
    2703,
    REWRITE(
      "the operand of 'delete' is not a property reference",
      "sloppy mode answers true and strict mode is a SyntaxError; the lowering needs the mode-dependent path",
    ),
  ],
  [
    2723,
    REFUSE(
      "a call to a value the checker types as possibly null or undefined",
      "the construct is legal JavaScript: admitting it needs a differential proof that the lowering is Node-exact — the checker's refusal stands until then",
    ),
  ],
  [
    2729,
    REWRITE(
      "a private field read before its initialization",
      "Node throws a TypeError at the read",
    ),
  ],
  [2736, REWRITE("unary '+' on a bigint", "Node throws a TypeError at the operator")],
  [
    2739,
    REFUSE(
      "a value lacking a required property of its declared type",
      "the value is legal JavaScript and Node checks no declared type; the checker names the properties its target type requires. Admitting it needs a differential proof that the lowering is Node-exact — the checker's refusal stands until then",
    ),
  ],
  [
    2767,
    REWRITE(
      "an iterator whose 'throw' property is not a method",
      "the iteration protocol throws a TypeError at the call",
    ),
  ],
  [
    2768,
    REWRITE(
      "an async iterator whose 'return' property is not a method",
      "the async iteration protocol throws a TypeError at the call",
    ),
  ],
  [2777, KEEP(KEEP_GRAMMAR)],
  [
    2803,
    REWRITE(
      "assigning to a private method",
      "Node throws a TypeError at the assignment; private methods are not writable",
    ),
  ],
  [2815, KEEP(KEEP_GRAMMAR)],
  [
    2850,
    REWRITE(
      "a 'using' initializer that is not disposable",
      "Node throws a TypeError when the declaration is initialized",
    ),
  ],
  [2855, KEEP(KEEP_GRAMMAR)],
  [
    2871,
    REFUSE(
      "an expression the checker proves always nullish",
      "the construct is legal JavaScript: admitting it needs a differential proof that the lowering is Node-exact — the checker's refusal stands until then",
    ),
  ],
  [5076, KEEP(KEEP_GRAMMAR)],
  [
    7036,
    REWRITE(
      "a dynamic import specifier that is not statically a string",
      "Node converts the specifier with ToString at run time, and the import lowering must follow",
    ),
  ],
  [17005, KEEP(KEEP_EARLY_ERROR)],
  [17009, KEEP(KEEP_EARLY_ERROR)],
  [17011, KEEP(KEEP_EARLY_ERROR)],
  // 17013 has LEFT this table: `new.target` in a method or accessor body is a
  // JS_OPINIONS row above, and every other site keeps the diagnostic
  // unchanged, which is what KEEP did.
  [18013, KEEP(KEEP_EARLY_ERROR)],
  [18014, KEEP(KEEP_EARLY_ERROR)],
  [18016, KEEP(KEEP_GRAMMAR)],
  [18030, KEEP(KEEP_EARLY_ERROR)],
  [18037, KEEP(KEEP_EARLY_ERROR)],
  [18041, KEEP(KEEP_EARLY_ERROR)],
  [18058, KEEP(KEEP_EARLY_ERROR)],
  [18059, KEEP(KEEP_EARLY_ERROR)],
  [18061, KEEP(KEEP_GRAMMAR)],
];

/** The triage of one TypeScript code that reaches SC0001 in a JavaScript
 * source, or null for a code this table does not cover (a code JS_OPINIONS
 * admits everywhere, and a code no journal has observed). */
export const JS_TSC_CODE_TRIAGE: ReadonlyMap<number, JsTscCodeTriage> = new Map(TRIAGE_ROWS);

export function jsTscCodeTriage(code: number): JsTscCodeTriage | null {
  return JS_TSC_CODE_TRIAGE.get(code) ?? null;
}

/** True for a JavaScript file of the program that TypeScript type-checks:
 * one with a `// @ts-check` comment before its first statement, or any
 * file of a project whose tsconfig sets `checkJs` unless the file has a
 * `// @ts-nocheck` comment. Files under node_modules are never checked, so a
 * dependency's shipped JavaScript is unchecked whatever its own comments
 * say. */
export function isCheckedJsSourceFile(sf: ts.SourceFile, projectCheckJs: boolean): boolean {
  if (!isJsSourceFileName(sf.fileName) || isNodeModulesPath(sf.fileName)) return false;
  let checked = projectCheckJs;
  const head = sf.text.slice(
    0,
    (sf.statements.nodes.length === 0 ? undefined : ts.tokenStartOfNode(sf.statements.nodes[0]!)) ??
      sf.text.length,
  );
  for (const line of head.split("\n")) {
    const directive = /^\s*\/\/\s*@ts-(no)?check\b/.exec(line);
    if (directive) checked = directive[1] === undefined;
  }
  return checked;
}

/** True for JavaScript source file NAMES (.js/.mjs/.cjs/.jsx) — the files
 * whose types come entirely from inference (checkJs + JSDoc) and whose JS
 * opinion stance (JS_OPINIONS) applies. */
export function isJsSourceFileName(fileName: string): boolean {
  // The same classification as /\.(js|mjs|cjs|jsx)$/, without a regular
  // expression: this runs for most type queries.
  return (
    fileName.endsWith(".js") ||
    fileName.endsWith(".mjs") ||
    fileName.endsWith(".cjs") ||
    fileName.endsWith(".jsx")
  );
}
