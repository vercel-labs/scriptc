/* ECMAScript early errors the TypeScript checker does not model.
 *
 * Static semantics reject a program before it runs, and until this pass
 * existed scriptc borrowed that rejection from whatever tsc happened to
 * report (`Let x` declarations at an odd position, a redeclared block name
 * TypeScript refuses). Test262's negative-parse suites show where the
 * borrowing stops: 1,198 programs the spec makes SyntaxErrors compile — the
 * constructs below are the ones the corpus covers, in descending variant
 * count (plan §7.7 D-4 option (c)).
 *
 * One code per construct, so C1's checker relaxation stays safe: relaxing a
 * tsc code that doubles as an early error removes the ONLY rejection some
 * parse-negative test had, which is why these codes live beside the
 * JS_OPINIONS table in tsc-codes.ts and never depend on it.
 *
 * Scope: JavaScript sources only. A TypeScript source is type-checked, and
 * its checker diagnostics (TS2451 and friends) are the gate; re-reporting
 * the same collision under a second code would only duplicate them.
 *
 * The pass runs at preflight, before any lowering, and reports through
 * SC0xxx — the preflight band — so a rejected program fails the same way a
 * tsc error does. */

import * as ts from "./ts7/adapter.js";
import type { ScrDiagnostic } from "../diagnostics/diagnostic.js";
import type { SrcLoc } from "../ir/ir.js";
import { isJsSourceFileName } from "./tsc-codes.js";
import { opensWithUseStrict } from "./directive-prologue.js";

/** The early-error codes. SC0005 and SC0006 are the Block/CaseBlock static
 * semantics (a statement list may not declare one lexical name twice, and a
 * lexical name may not be `var`-declared in the same list); SC0007 is a
 * declaration where the grammar admits only a Statement; SC0008 is the
 * ImportCall grammar (a dynamic import takes one or two arguments, and
 * `import.defer` and friends take exactly one); SC0009 is
 * AllPrivateNamesValid (a `#name` may only be read where an enclosing class
 * declares it); SC0010 is AssignmentTargetType (an assignment target must be
 * a variable reference or a property access); SC0011 is the reserved-word
 * rule for `await` in the positions a keyword-`await` context owns; SC0012 is
 * ContainsArguments, the ban on `arguments` in a class field initializer or
 * a class static block; SC0013 is the Script-goal rule for `using`; SC0014 is
 * the strict-mode ban on `eval` and `arguments` as assignment targets;
 * SC0015 is the CatchParameter/LexicallyDeclaredNames collision. */
export const EARLY_ERROR_CODES = [
  "SC0005",
  "SC0006",
  "SC0007",
  "SC0008",
  "SC0009",
  "SC0010",
  "SC0011",
  "SC0012",
  "SC0013",
  "SC0014",
  "SC0015",
] as const;

const NO_DUPLICATE_LEXICAL = "SC0005";
const LEXICAL_VAR_COLLISION = "SC0006";
const NOT_A_STATEMENT = "SC0007";
const IMPORT_CALL_FORM = "SC0008";
const UNBOUND_PRIVATE_NAME = "SC0009";
const INVALID_ASSIGNMENT_TARGET = "SC0010";
const AWAIT_IS_RESERVED = "SC0011";
const ARGUMENTS_IN_CLASS_INITIALIZER = "SC0012";
const USING_IN_SCRIPT_TOP_LEVEL = "SC0013";
const STRICT_EVAL_BINDING = "SC0014";
const CATCH_PARAMETER_COLLISION = "SC0015";

/** Whether the code around a node is strict — the one input this pass needs
 * from outside: Node's own module classification (program.ts's
 * isNodeEsmFile7: fixed extensions, package type, then syntax markers). The
 * checker's external-module bit cannot answer it, because
 * moduleDetection=force gives every file module scope, CommonJS included. */
export type IsStrictCode = (sf: ts.SourceFile, node: ts.Node) => boolean;

export function earlyErrorDiagnostics7(
  files: readonly ts.SourceFile[],
  isModuleCode: (sf: ts.SourceFile) => boolean,
): ScrDiagnostic[] {
  const diags: ScrDiagnostic[] = [];
  // Prologue answers, per statement list, for this run only: a body's prologue
  // is asked about once for every assignment in its scope whose target needs
  // its strictness, and answering reads the directive's text as written.
  const prologues = new WeakMap<readonly ts.Statement[], boolean>();
  const isStrict: IsStrictCode = (sf, node) => isStrictCode(sf, node, isModuleCode, prologues);
  // PrivateBoundNames per class, for this run only.
  const privateNames = new Map<ts.ClassLikeDeclaration, Set<string>>();
  for (const sf of files) {
    if (!isJsSourceFileName(sf.fileName)) continue;
    // Iterative walk: a deeply nested program must not overflow the stack
    // before the lowering's own nesting fence runs.
    const stack: ts.Node[] = [sf];
    while (stack.length > 0) {
      const node = stack.pop()!;
      checkStatementListScope(sf, node, diags, isStrict);
      checkStatementSlot(node, diags, isStrict);
      checkImportCallForm(node, diags);
      checkPrivateNameUse(node, diags, privateNames);
      checkAssignmentTarget(node, diags, isStrict);
      checkAwaitIdentifier(node, diags, isModuleCode);
      checkClassInitializerArguments(node, diags);
      checkScriptTopLevelUsing(node, diags, isModuleCode);
      checkCatchParameterCollision(node, diags);
      ts.forEachChild(node, (child) => {
        stack.push(child);
        return undefined;
      });
    }
  }
  return diags;
}

function locOf(node: ts.Node): SrcLoc {
  const sf = ts.getSourceFileOfNode(node);
  return { file: sf.fileName, start: node.getStart(sf), end: node.end };
}

function report(diags: ScrDiagnostic[], code: EarlyErrorCode, node: ts.Node, message: string) {
  diags.push({ code, message, loc: locOf(node) });
}

type EarlyErrorCode = (typeof EARLY_ERROR_CODES)[number];

/* ── SC0005 / SC0006: Block and CaseBlock static semantics ───────────────
 *
 *   Block : { StatementList }
 *   CaseBlock : { CaseClauses_opt DefaultClause CaseClauses_opt }
 *
 *   * It is a Syntax Error if the LexicallyDeclaredNames of StatementList
 *     contains any duplicate entries.
 *   * It is a Syntax Error if any element of the LexicallyDeclaredNames of
 *     StatementList also occurs in the VarDeclaredNames of StatementList.
 *
 * A case block is ONE lexical scope across its clauses, and VarDeclaredNames
 * reach into nested blocks (a `var` anywhere below the block belongs to it)
 * but never into a function or class body. The duplicate rule's one carve-out
 * is Annex B's B.3.3.1: two plain function declarations of the same name in
 * the same block are legal in non-strict code.
 *
 * A function body and a class static block have the same two rules over
 * their top-level declarations (FunctionStatementList and
 * ClassStaticBlockStatementList), but there a function declaration is
 * var-scoped: it is one of the VarDeclaredNames, so two of them are legal in
 * strict code too, while `let f; function f() {}` still collides. */

function checkStatementListScope(
  sf: ts.SourceFile,
  node: ts.Node,
  diags: ScrDiagnostic[],
  isStrict: IsStrictCode,
): void {
  let statements: readonly ts.Statement[] | null = null;
  if (ts.isBlock(node)) statements = node.statements.nodes;
  else if (ts.isCaseBlock(node)) {
    statements = node.clauses.nodes.flatMap((clause) => clause.statements.nodes);
  }
  if (statements === null) return;
  if (statements.length < 2) return;
  const functionBody = isFunctionBody(node);

  const lexical = new Map<string, ts.Node[]>();
  for (const stmt of statements) {
    for (const [name, decl] of lexicalDeclarationsOf(stmt, functionBody)) {
      const list = lexical.get(name);
      if (list === undefined) lexical.set(name, [decl]);
      else list.push(decl);
    }
  }
  if (lexical.size === 0) return;

  const varNames = new Set<string>();
  for (const stmt of statements) {
    collectVarDeclaredNames(stmt, varNames);
    if (functionBody && ts.isFunctionDeclaration(stmt) && stmt.name !== undefined)
      varNames.add(stmt.name.text);
  }

  for (const [name, decls] of lexical) {
    if (varNames.has(name)) {
      report(
        diags,
        LEXICAL_VAR_COLLISION,
        decls[0]!,
        functionBody
          ? `the lexical declaration '${name}' collides with a 'var' or function declaration of the same name in this function body`
          : `the lexical declaration '${name}' collides with a 'var' declaration of the same name in this block`,
      );
      continue;
    }
    if (decls.length < 2) continue;
    // Annex B B.3.3.1: duplicate plain function declarations are the web's
    // legacy, and only non-strict code keeps them.
    if (decls.every((d) => ts.isFunctionDeclaration(d) && !isEnhancedFunction(d))) {
      if (!isStrict(sf, decls[0]!)) continue;
    }
    report(
      diags,
      NO_DUPLICATE_LEXICAL,
      decls[1]!,
      `the declaration '${name}' is already declared in this block's statement list`,
    );
  }
}

/** Whether a block is the body of a function or a class static block, whose
 * top-level function declarations are var-scoped. */
function isFunctionBody(node: ts.Node): boolean {
  const parent = node.parent;
  if (parent === undefined || !ts.isBlock(node)) return false;
  if (ts.isClassStaticBlockDeclaration(parent)) return true;
  return ts.isFunctionLike(parent) && (parent as { body?: ts.Node }).body === node;
}

/** The names a DIRECT statement of a statement list declares lexically
 * (let/const/using, class, and every function declaration form outside a
 * function body), paired with the node to point the diagnostic at. */
function lexicalDeclarationsOf(
  stmt: ts.Statement,
  functionBody: boolean,
): Array<[string, ts.Node]> {
  const names: Array<[string, ts.Node]> = [];
  if (ts.isVariableStatement(stmt)) {
    if ((stmt.declarationList.flags & ts.NodeFlags.BlockScoped) === 0) return names;
    for (const decl of stmt.declarationList.declarations.nodes)
      collectBindingNames(decl.name, names);
    return names;
  }
  if (ts.isClassDeclaration(stmt) || (ts.isFunctionDeclaration(stmt) && !functionBody)) {
    const name = stmt.name;
    if (name !== undefined && ts.isIdentifier(name)) names.push([name.text, stmt]);
  }
  return names;
}

function collectBindingNames(name: ts.BindingName, into: Array<[string, ts.Node]>): void {
  if (ts.isIdentifier(name)) {
    into.push([name.text, name]);
    return;
  }
  for (const element of name.elements.nodes) {
    if (ts.isOmittedExpression(element)) continue;
    if (ts.isBindingElement(element) && element.name !== undefined)
      collectBindingNames(element.name, into);
  }
}

/** VarDeclaredNames of a statement: every `var`-declared name below it,
 * stopping at function and class boundaries (their declarations are not
 * var-scoped here). */
function collectVarDeclaredNames(root: ts.Node, into: Set<string>): void {
  const stack: ts.Node[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (ts.isFunctionLike(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node))
      continue;
    if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.BlockScoped) === 0) {
      const names: Array<[string, ts.Node]> = [];
      for (const decl of node.declarations.nodes) collectBindingNames(decl.name, names);
      for (const [name] of names) into.add(name);
    }
    ts.forEachChild(node, (child) => {
      stack.push(child);
      return undefined;
    });
  }
}

/** `async function` and `function*` are Annex B's allowance never — only the
 * plain form is. */
function isEnhancedFunction(decl: ts.FunctionDeclaration): boolean {
  if (decl.asteriskToken !== undefined) return true;
  return (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Async) !== 0;
}

/* ── SC0007: a declaration where the grammar admits only a Statement ─────
 *
 * Every `Statement` slot below admits Statement productions only, and only
 * Annex B widens three of them to a plain FunctionDeclaration in non-strict
 * code: the body of an `if`/`else` and a labelled statement. Async functions,
 * generators, classes and lexical declarations are never admitted, and a
 * LABELLED function is never admitted as an if/else body (`IsLabelledFunction`
 * is an explicit early error there, so `if (x) l: function f(){}` fails even
 * in sloppy code). */
type StatementSlot = "if" | "loop" | "with" | "label";

function checkStatementSlot(node: ts.Node, diags: ScrDiagnostic[], isStrict: IsStrictCode): void {
  if (ts.isIfStatement(node)) {
    checkStatementPosition(node.thenStatement, "if", diags, isStrict);
    if (node.elseStatement !== undefined)
      checkStatementPosition(node.elseStatement, "if", diags, isStrict);
    return;
  }
  if (
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node) ||
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node)
  ) {
    checkStatementPosition(node.statement, "loop", diags, isStrict);
    return;
  }
  if (ts.isWithStatement(node)) {
    checkStatementPosition(node.statement, "with", diags, isStrict);
    return;
  }
  if (ts.isLabeledStatement(node)) checkStatementPosition(node.statement, "label", diags, isStrict);
}

function checkStatementPosition(
  stmt: ts.Statement,
  slot: StatementSlot,
  diags: ScrDiagnostic[],
  isStrict: IsStrictCode,
): void {
  const sf = ts.getSourceFileOfNode(stmt);
  // A labelled function is an early error as an if-clause, loop, or 'with'
  // body in BOTH modes (Node agrees); only a plain labelled STATEMENT is
  // Annex B's, and that is the `slot === "label"` case, whose terminal
  // function the function branches below handle.
  const labelTerminal =
    slot === "label" || !ts.isLabeledStatement(stmt) ? null : labelledFunctionOf(stmt);
  if (labelTerminal !== null) {
    report(
      diags,
      NOT_A_STATEMENT,
      labelTerminal,
      "a labelled function declaration cannot be the body of a loop, a 'with' statement, or an 'if' clause",
    );
    return;
  }
  if (ts.isVariableStatement(stmt)) {
    if ((stmt.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0)
      report(
        diags,
        NOT_A_STATEMENT,
        stmt,
        "a lexical declaration cannot appear in a single-statement position",
      );
    return;
  }
  if (ts.isClassDeclaration(stmt)) {
    report(
      diags,
      NOT_A_STATEMENT,
      stmt,
      "a class declaration cannot appear in a single-statement position",
    );
    return;
  }
  if (!ts.isFunctionDeclaration(stmt)) return;
  if (isEnhancedFunction(stmt)) {
    report(
      diags,
      NOT_A_STATEMENT,
      stmt,
      "an async function or generator declaration can only appear at the top level or inside a block",
    );
    return;
  }
  // A plain function declaration: Annex B admits it as an if/else body and as
  // a labelled statement, in non-strict code only, and never as a loop's or a
  // 'with' statement's body.
  if (slot === "loop" || slot === "with") {
    report(
      diags,
      NOT_A_STATEMENT,
      stmt,
      "a function declaration can only appear at the top level, inside a block, or as the body of an if statement",
    );
    return;
  }
  if (isStrict(sf, stmt))
    report(
      diags,
      NOT_A_STATEMENT,
      stmt,
      "strict mode code may not declare a function in a single-statement position",
    );
}

/** The function declaration at the end of a `label:` chain, when `stmt` is a
 * labelled statement around one. */
function labelledFunctionOf(stmt: ts.Statement): ts.FunctionDeclaration | null {
  let cur: ts.Statement = stmt;
  while (ts.isLabeledStatement(cur)) cur = cur.statement;
  return ts.isFunctionDeclaration(cur) ? cur : null;
}

/* ── SC0008: the ImportCall grammar ─────────────────────────────────────
 *
 *   ImportCall : import ( AssignmentExpression )
 *                import ( AssignmentExpression , AssignmentExpression? )
 *   ImportCall : import . defer ( AssignmentExpression )
 *
 * ImportCall is not extensible: no argument list is a SyntaxError, and a
 * third argument is too. The checker reports TS1450 for these in its
 * MESSAGE category ("Dynamic imports can only accept a module specifier and
 * an optional set of attributes as arguments"), which the tsc gate keeps
 * only for errors — so the program compiled and its parse-negative test
 * ran. Node's own parser refuses every form below. */
function checkImportCallForm(node: ts.Node, diags: ScrDiagnostic[]): void {
  if (!ts.isCallExpression(node)) return;
  const callee = node.expression;
  const argc = node.arguments.nodes.length;
  if (callee.kind === ts.SyntaxKind.ImportKeyword) {
    if (argc < 1 || argc > 2)
      report(
        diags,
        IMPORT_CALL_FORM,
        node,
        "import() takes a module specifier and an optional second argument; the argument list cannot be omitted or extended",
      );
    return;
  }
  // `import.defer` parses as a MetaProperty (the parser folds the member
  // into one node) and as a property access in adapters that keep the two
  // apart; both spell the same grammar production.
  const deferName = ts.isMetaProperty(callee)
    ? callee.keywordToken === ts.SyntaxKind.ImportKeyword
      ? callee.name.text
      : null
    : ts.isPropertyAccessExpression(callee) &&
        callee.expression.kind === ts.SyntaxKind.ImportKeyword &&
        !ts.isPrivateIdentifier(callee.name)
      ? callee.name.text
      : null;
  if (deferName === null) return;
  // import.defer(...) is the one form with a member name today; any other
  // `import.<name>(...)` is module syntax the checker already refuses.
  if (deferName === "defer" && argc !== 1)
    report(diags, IMPORT_CALL_FORM, node, "import.defer() takes exactly one module specifier");
}

/* ── SC0009: AllPrivateNamesValid ───────────────────────────────────────
 *
 *   ScriptBody : StatementList
 *     It is a Syntax Error if AllPrivateNamesValid of StatementList with an
 *     empty List is false.
 *   ClassBody : ClassElementList
 *     newNames = PrivateBoundNames of ClassBody concatenated with names.
 *
 * A `.#name` read or a `#name in obj` check may only name a private
 * declaration of an ENCLOSING class; the class heritage is the exception —
 * it is evaluated in the outer private environment, so a class cannot name
 * its own `#private` from `extends`. TypeScript reports the common case as
 * TS2339 ("Property '#x' does not exist on type 'C'"), which is a relaxed
 * JavaScript code because an ordinary member read of it is legal — but a
 * private name never is, so the pass owns the rule. */
function checkPrivateNameUse(
  node: ts.Node,
  diags: ScrDiagnostic[],
  privateNames: Map<ts.ClassLikeDeclaration, Set<string>>,
): void {
  if (ts.isPropertyAccessExpression(node) && ts.isPrivateIdentifier(node.name)) {
    if (node.expression.kind === ts.SyntaxKind.SuperKeyword) {
      report(
        diags,
        UNBOUND_PRIVATE_NAME,
        node,
        `'super.${node.name.text}' is not a SuperProperty: a private name is only readable on 'this' or another object of a declaring class`,
      );
      return;
    }
    if (!privateNameVisible(node, node.name.text, privateNames))
      report(
        diags,
        UNBOUND_PRIVATE_NAME,
        node,
        `the private name '${node.name.text}' is not declared in an enclosing class`,
      );
    return;
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
    ts.isPrivateIdentifier(node.left) &&
    !privateNameVisible(node, node.left.text, privateNames)
  )
    report(
      diags,
      UNBOUND_PRIVATE_NAME,
      node.left,
      `the private name '${node.left.text}' is not declared in an enclosing class`,
    );
}

/** Whether the private name `text` is in the environment of `node`: the
 * PrivateBoundNames of every enclosing class body, save a heritage clause,
 * which sees only the classes outside the one it belongs to. */
function privateNameVisible(
  node: ts.Node,
  text: string,
  privateNames: Map<ts.ClassLikeDeclaration, Set<string>>,
): boolean {
  let child: ts.Node = node;
  for (let n: ts.Node | undefined = node.parent; n !== undefined; child = n, n = n.parent) {
    if (!ts.isClassDeclaration(n) && !ts.isClassExpression(n)) continue;
    if (ts.isHeritageClause(child)) continue;
    if (privateBoundNamesOf(n, privateNames).has(text)) return true;
  }
  return false;
}

/** PrivateBoundNames of a ClassBody: every PrivateIdentifier that names an
 * element. A class's own names are visible throughout its body, including
 * the computed names of its elements, so the set is order-independent.
 * `cache` is the pass run's own table, so nothing outlives the walk. */
function privateBoundNamesOf(
  classNode: ts.ClassLikeDeclaration,
  cache: Map<ts.ClassLikeDeclaration, Set<string>>,
): Set<string> {
  let names = cache.get(classNode);
  if (names !== undefined) return names;
  names = new Set<string>();
  for (const member of classNode.members.nodes) {
    const name = member.name;
    if (name !== undefined && ts.isPrivateIdentifier(name)) names.add(name.text);
  }
  cache.set(classNode, names);
  return names;
}

/* ── SC0010: AssignmentTargetType ───────────────────────────────────────
 *
 *   AssignmentExpression : LeftHandSideExpression = AssignmentExpression
 *     It is a Syntax Error if AssignmentTargetType of LeftHandSideExpression
 *     is not simple.
 *   ... and the compound-assignment, update and for-in/of productions.
 *
 * A "simple" target is an identifier or a property access (parentheses
 * around one are transparent); a plain assignment additionally accepts a
 * destructuring pattern. A call expression is never either — which is the
 * case that reaches here, because the checker reports `import('') -= 1` as
 * a TS2362 OPERATOR type error, and the JavaScript-any relaxation drops
 * every 2362 whose message names 'any'. Every other invalid target
 * (`f() = 1`, `f() += 1`, `[a] = b = c`) is the same static semantics;
 * reporting it here costs nothing, since an accepted program never reaches
 * this check as a failure.
 *
 * SC0014 rides the same walk: in strict mode code an ASSIGNMENT to `eval` or
 * `arguments` is a Syntax Error (AssignmentTargetType is not simple for those
 * two names in strict code), not the caught TypeError a writable binding
 * would throw. The declarations the checker already refuses (`let eval`,
 * `arguments` as a parameter of strict code, a sloppy-only `with`) are its
 * own diagnostics; this is the reference side the checker types fine. */
function checkAssignmentTarget(
  node: ts.Node,
  diags: ScrDiagnostic[],
  isStrict: IsStrictCode,
): void {
  if (ts.isBinaryExpression(node)) {
    const kind = node.operatorToken.kind;
    if (kind === ts.SyntaxKind.EqualsToken) {
      checkTargetForm(node.left, true, node, diags, strictTargetCheck(node, isStrict));
      return;
    }
    if (assignmentOperatorTokens.has(kind)) {
      checkTargetForm(node.left, false, node, diags, strictTargetCheck(node, isStrict));
      return;
    }
    return;
  }
  if (ts.isPrefixUnaryExpression(node) && isUpdateToken(node.operator)) {
    checkTargetForm(node.operand, false, node, diags, strictTargetCheck(node, isStrict));
    return;
  }
  if (ts.isPostfixUnaryExpression(node) && isUpdateToken(node.operator)) {
    checkTargetForm(node.operand, false, node, diags, strictTargetCheck(node, isStrict));
    return;
  }
  if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
    const initializer = node.initializer;
    if (!ts.isVariableDeclarationList(initializer))
      checkTargetForm(initializer, true, node, diags, strictTargetCheck(node, isStrict));
  }
}

/** Answers whether a target identifier is in strict mode code, for SC0014;
 * a lazy answer keeps the (parent-walking) strictness computation off the
 * targets that never need it. */
function strictTargetCheck(
  node: ts.Node,
  isStrict: IsStrictCode,
): ((identifier: ts.Identifier) => boolean) | null {
  const sf = ts.getSourceFileOfNode(node);
  let answer: boolean | undefined;
  return (identifier) => {
    if (answer === undefined) answer = isStrict(sf, identifier);
    return answer;
  };
}

const assignmentOperatorTokens: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

function isUpdateToken(token: ts.SyntaxKind): boolean {
  return token === ts.SyntaxKind.PlusPlusToken || token === ts.SyntaxKind.MinusMinusToken;
}

/** Reports `target` when it is not an assignment target of the given kind.
 * `pattern` admits a destructuring pattern (a plain `=` and a for-in/of
 * head) around simple targets; a compound assignment and an update take a
 * simple target only. `strict` answers, per identifier, whether SC0014
 * applies. */
function checkTargetForm(
  target: ts.Node,
  pattern: boolean,
  at: ts.Node,
  diags: ScrDiagnostic[],
  strict: ((identifier: ts.Identifier) => boolean) | null,
): void {
  // Parentheses are transparent around a simple target only: a pattern is
  // not a LeftHandSideExpression, so `([a]) = rows` is a Syntax Error and
  // `((a)) = 1` is not.
  if (ts.isParenthesizedExpression(target)) {
    checkTargetForm(target.expression, false, at, diags, strict);
    return;
  }
  const node = target;
  if (ts.isIdentifier(node)) {
    if (strict !== null && (node.text === "eval" || node.text === "arguments") && strict(node))
      report(diags, STRICT_EVAL_BINDING, at, `strict mode code may not assign to '${node.text}'`);
    return;
  }
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return;
  // `new.target = 1` is caught by the checker; a meta property is never a
  // reference and never a pattern, so it falls through.
  if (pattern && ts.isArrayLiteralExpression(node)) {
    for (const element of node.elements.nodes) {
      if (ts.isOmittedExpression(element)) continue;
      // A rest target and the target of a default admit a nested pattern
      // (`[...[a]] = rows`, `[[a] = [1]] = rows`).
      if (ts.isSpreadElement(element)) {
        checkTargetForm(element.expression, true, at, diags, strict);
        continue;
      }
      if (
        ts.isBinaryExpression(element) &&
        element.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        checkTargetForm(element.left, true, at, diags, strict);
        continue;
      }
      checkTargetForm(element, true, at, diags, strict);
    }
    return;
  }
  if (pattern && ts.isObjectLiteralExpression(node)) {
    for (const property of node.properties.nodes) {
      if (ts.isSpreadAssignment(property)) {
        checkTargetForm(property.expression, false, at, diags, strict);
        continue;
      }
      if (ts.isShorthandPropertyAssignment(property)) {
        // The shorthand's own name is the target.
        checkTargetForm(property.name, false, at, diags, strict);
        continue;
      }
      if (!ts.isPropertyAssignment(property)) continue;
      const value = property.initializer;
      if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        checkTargetForm(value.left, true, at, diags, strict);
        continue;
      }
      checkTargetForm(value, true, at, diags, strict);
    }
    return;
  }
  report(
    diags,
    INVALID_ASSIGNMENT_TARGET,
    at,
    "the left-hand side of an assignment must be a variable reference or a property access",
  );
}

/* ── strictness of the code around a node ───────────────────────────────
 *
 * A directive prologue's "use strict" applies to the function (or script) it
 * opens, an arrow function's block body included, and every part of a class is strict by
 * construction. Object literal methods and accessors are ordinary functions:
 * strict only by their own prologue or their surroundings. Module sources are
 * strict whether they say so or not, and Node's classification — not the
 * checker's forced external-module scope — decides which sources are modules.
 *
 * The walk starts at the node's parent: a function declaration's own "use
 * strict" makes its body strict, not the code that declares it. */
function isStrictCode(
  sf: ts.SourceFile,
  node: ts.Node,
  isModuleCode: (sf: ts.SourceFile) => boolean,
  prologues: WeakMap<readonly ts.Statement[], boolean>,
): boolean {
  if (isModuleCode(sf)) return true;
  for (let n: ts.Node | undefined = node.parent; n !== undefined; n = n.parent) {
    if (ts.isSourceFile(n)) return hasUseStrictPrologue(n.statements.nodes, prologues);
    if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) return true;
    if (ts.isFunctionLike(n)) {
      const body = n.body;
      if (
        body !== undefined &&
        ts.isBlock(body) &&
        hasUseStrictPrologue(body.statements.nodes, prologues)
      )
        return true;
    }
  }
  return false;
}

/** Whether a statement list opens with a "use strict" directive. `prologues`
 * keeps the answer per list, so a list whose strictness many assignments ask
 * about is read once: the directive's text as written comes from getText(),
 * which walks back over the comments before it. */
function hasUseStrictPrologue(
  statements: readonly ts.Statement[],
  prologues: WeakMap<readonly ts.Statement[], boolean>,
): boolean {
  const known = prologues.get(statements);
  if (known !== undefined) return known;
  const answer = opensWithUseStrict(statements);
  prologues.set(statements, answer);
  return answer;
}

/* ── SC0011: `await` where the grammar makes it an operator ─────────────
 *
 *   Identifier : IdentifierName but not ReservedWord
 *
 * The grammar passes an [Await] parameter down to every production whose
 * tokens are parsed in an async context, and there `await` is the
 * AwaitExpression keyword rather than an Identifier: an async function's
 * FormalParameters and FunctionBody, a class static block's body (its
 * ClassStaticBlockStatementList is parsed with Await=true), and a module's
 * ModuleItemList (top-level await). What resets [Await] to false is a
 * syntactic scope of its own: a non-async function's parameters and body, a
 * class field initializer, and — the one that reads as a surprise — an
 * arrow function's BODY (ConciseBody is [~Await] by production, whatever
 * the arrow's own async-ness), while the arrow's PARAMETERS keep the
 * context's [Await].
 *
 * [Await] is not the whole rule, because the goal symbol reserves the word
 * on its own: 12.7.2 lists `await` as a ReservedWord and leaves its
 * exceptions to 13.1, where 13.1.1 makes `Identifier : IdentifierName but
 * not ReservedWord` a Syntax Error whenever the goal symbol is Module. So in
 * module code `await` cannot be an Identifier in ANY position: the scopes
 * above reset [Await] without unreserving the word, which is why Node
 * refuses a `var await` inside a plain function, an arrow body or a field
 * initializer in a `.mjs` file it accepts in a `.cjs` one.
 *
 * tsc accepts every one of these positions, so nothing in the checker's
 * gate rejects them; Node's parser does (`var await = 1` in an async
 * function is "Unexpected reserved word"), and the position a negative
 * parse test pins is exactly this one. A class's or a function's NAME is a
 * BindingIdentifier in its enclosing [Await] context — only a function
 * expression's name is parsed with the expression's own — and of an import or
 * export specifier only the exported side is a ModuleExportName, so `class
 * await {}`, `function await() {}`, `import { x as await }` and `export
 * { await }` are errors exactly where that context reserves the word. The
 * IdentifierName positions stay open — `o.await`, `{ await: 1 }`, `class C
 * { await() {} }`, and the namespace `export * as await from "./m"` — as do
 * the labels' identifier slots only where [Await] is false and the goal is
 * Script (`await: for (;;) break await;` is legal in sloppy script code, and
 * a Syntax Error inside an async function or anywhere in module code). */
function checkAwaitIdentifier(
  node: ts.Node,
  diags: ScrDiagnostic[],
  isModuleCode: (sf: ts.SourceFile) => boolean,
): void {
  if (!ts.isIdentifier(node) || node.text !== "await") return;
  if (isIdentifierNamePosition(node)) return;
  if (!awaitIsReservedAt(node, isModuleCode)) return;
  report(
    diags,
    AWAIT_IS_RESERVED,
    node,
    "'await' is an operator in this context, not an identifier: an async function body or parameter list, a class static block, and a module's top level parse it as the await keyword, and module code reserves it everywhere",
  );
}

/** Whether `await` is a ReservedWord at `node`: the Module goal reserves it
 * in every position an Identifier reaches, and the Script goal only where
 * [Await] is passed down. */
function awaitIsReservedAt(node: ts.Node, isModuleCode: (sf: ts.SourceFile) => boolean): boolean {
  // Under the Module goal symbol `await` is a ReservedWord in every position
  // an Identifier reaches: 13.1.1 makes the Identifier phrase, and the
  // `await` spellings of IdentifierReference and BindingIdentifier, a Syntax
  // Error whenever the goal symbol is Module, so a scope that resets [Await]
  // does not make it an identifier: Node refuses
  // `function f() { var await = 1; }` in a module. The [Await] walk below is
  // therefore the Script goal's answer, and module code answers here.
  if (isModuleCode(ts.getSourceFileOfNode(node))) return true;
  let child: ts.Node = node;
  for (let n: ts.Node | undefined = node.parent; n !== undefined; child = n, n = n.parent) {
    if (ts.isSourceFile(n)) return false;
    if (ts.isClassStaticBlockDeclaration(n)) return true;
    if (ts.isPropertyDeclaration(n)) {
      // A field initializer is its own function-like scope with Await=false;
      // the element's computed name is evaluated in the enclosing one.
      if (n.initializer !== undefined && isWithin(n.initializer, child)) return false;
      continue;
    }
    if (ts.isArrowFunction(n)) {
      // The body resets [Await] to the arrow's own async-ness; the parameters
      // inherit the enclosing context.
      if (isWithin(n.body, child)) return isAsyncFunction(n);
      if (isAsyncFunction(n)) return true;
      continue;
    }
    if (ts.isFunctionLike(n)) {
      // A computed member name is evaluated in the enclosing context: the
      // method's own [Await] applies to its parameter list and its body, not
      // to the name that puts the member on the object or class.
      const name = (n as { name?: ts.PropertyName }).name;
      if (name !== undefined && ts.isComputedPropertyName(name) && isWithin(name, child)) continue;
      // A function DECLARATION's name is a BindingIdentifier in the enclosing
      // [Await] context (BindingIdentifier[?Yield, ?Await]); a function
      // EXPRESSION's name is parsed with the expression's own
      // (BindingIdentifier[~Yield, +Await] when the expression is async), so
      // only that one answers with the function itself.
      if (name === child && !ts.isFunctionExpression(n)) continue;
      return isAsyncFunction(n);
    }
    if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) continue;
  }
  return false;
}

/** Whether `node` is at or below `container`. */
function isWithin(container: ts.Node, node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node; n !== undefined; n = n.parent) {
    if (n === container) return true;
  }
  return false;
}

function isAsyncFunction(node: ts.Node): boolean {
  const modifiers = (node as { modifiers?: { nodes: readonly ts.Node[] } }).modifiers?.nodes;
  if (modifiers !== undefined) {
    for (const modifier of modifiers) if (modifier.kind === ts.SyntaxKind.AsyncKeyword) return true;
  }
  return (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Async) !== 0;
}

/** The positions whose identifier slot is an IdentifierName or a keyword the
 * grammar spells out, never a ReservedWord-checked Identifier: property
 * names, member names, labels, the exported side of a specifier, and type
 * references. */
function isIdentifierNamePosition(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (parent === undefined) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (ts.isQualifiedName(parent) && parent.right === node) return true;
  // An import's ModuleExportName is an IdentifierName; its local binding is
  // not. `import { await as x }` names the export, `import { await }` and
  // `import { x as await }` bind a BindingIdentifier.
  if (ts.isImportSpecifier(parent)) return parent.propertyName === node;
  if (ts.isExportSpecifier(parent)) return exportSpecifierIsIdentifierName(parent, node);
  // `export * as await from "./m"` spells the re-exported namespace with a
  // ModuleExportName, an IdentifierName, so the module goal leaves it open
  // even though the same position accepts no binding.
  if (ts.isNamespaceExport(parent) && parent.name === node) return true;
  // A destructuring rename's property name is an IdentifierName; its binding
  // name (`{ await: x }` vs `{ await }`) is a BindingIdentifier and is not.
  if (ts.isBindingElement(parent) && parent.propertyName === node) return true;
  if (ts.isTypeReferenceNode(parent) || ts.isExpressionWithTypeArguments(parent)) return true;
  const named = parent as { name?: ts.Node };
  if (named.name === node) {
    if (
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignatureDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignatureDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isEnumMember(parent) ||
      ts.isModuleDeclaration(parent)
    )
      return true;
  }
  return false;
}

/** Whether the specifier's spelling of `await` is the exported name — a
 * ModuleExportName — rather than a reference to a binding. `export { x as
 * await }` exports under that name; `export { await }` and `export { await as
 * x }` reference the module's binding, and only a re-export clause makes the
 * referenced name the other module's export. */
function exportSpecifierIsIdentifierName(parent: ts.ExportSpecifier, node: ts.Identifier): boolean {
  const reExport = isReExportSpecifier(parent);
  if (parent.name === node) return parent.propertyName !== undefined || reExport;
  return parent.propertyName === node && reExport;
}

function isReExportSpecifier(specifier: ts.ExportSpecifier): boolean {
  const clause = specifier.parent;
  if (clause === undefined || !ts.isNamedExports(clause)) return false;
  const declaration = clause.parent;
  return (
    declaration !== undefined &&
    ts.isExportDeclaration(declaration) &&
    declaration.moduleSpecifier !== undefined
  );
}

/* ── SC0012: ContainsArguments in a class field initializer ─────────────
 *
 *   FieldDefinition : ClassElementName Initializer_opt
 *     It is a Syntax Error if ContainsArguments of Initializer is true.
 *   ClassStaticBlockBody : StatementList
 *     It is a Syntax Error if ContainsArguments of ClassStaticBlockBody is
 *     true.
 *
 * ContainsArguments walks the production tree for an IdentifierReference
 * spelling `arguments` and stops at a function boundary — except an arrow
 * function, whose body is part of the initializer's own evaluation. The
 * computed ClassElementName is NOT part of the rule (`class C { [arguments]
 * = 1 }` is legal: the name is evaluated in the enclosing scope), and a
 * method's `arguments` is a method's own.
 *
 * The checker reports the common spelling of this as TS2304 ("Cannot find
 * name 'arguments'"), which JavaScript sources relax because an undeclared
 * name is Node's catchable ReferenceError — but here the construct never
 * runs at all: Node refuses the source. */
function checkClassInitializerArguments(node: ts.Node, diags: ScrDiagnostic[]): void {
  let root: ts.Node | undefined;
  if (ts.isPropertyDeclaration(node)) root = node.initializer;
  else if (ts.isClassStaticBlockDeclaration(node)) root = node.body;
  if (root === undefined) return;
  const hit = firstArgumentsReference(root);
  if (hit === null) return;
  report(
    diags,
    ARGUMENTS_IN_CLASS_INITIALIZER,
    hit,
    "'arguments' is not allowed in a class field initializer or a class static block",
  );
}

/** The first IdentifierReference to `arguments` below `root`, for
 * ContainsArguments: arrows are transparent, every other function form stops
 * the walk. */
function firstArgumentsReference(root: ts.Node): ts.Identifier | null {
  const stack: ts.Node[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) continue;
    if (ts.isIdentifier(node) && node.text === "arguments" && !isIdentifierNamePosition(node))
      return node;
    ts.forEachChild(node, (child) => {
      stack.push(child);
      return undefined;
    });
  }
  return null;
}

/* ── SC0013: a `using` declaration at the top level of a Script ─────────
 *
 *   UsingDeclaration : using BindingList ;
 *     It is a Syntax Error if the goal symbol is Script and the declaration
 *     is not contained, directly or indirectly, within a Block, a
 *     ForStatement, a ForInOfStatement, a FunctionBody, a GeneratorBody, an
 *     AsyncGeneratorBody, an AsyncFunctionBody, a ClassStaticBlockBody, or a
 *     ClassBody.
 *
 * A Module's top level is NOT in that list (a module's resources live until
 * the module finishes evaluating), so the rule is the script goal's alone —
 * which is why the check asks the program's own Node classification rather
 * than the statement position. */
function checkScriptTopLevelUsing(
  node: ts.Node,
  diags: ScrDiagnostic[],
  isModuleCode: (sf: ts.SourceFile) => boolean,
): void {
  if (!ts.isSourceFile(node)) return;
  if (isModuleCode(node)) return;
  for (const stmt of node.statements.nodes) {
    if (!ts.isVariableStatement(stmt)) continue;
    // `using` is the Using bit; `await using` spells AwaitUsing (Const |
    // Using), so the Using bit alone answers both — and only those.
    if ((stmt.declarationList.flags & ts.NodeFlags.Using) === 0) continue;
    report(
      diags,
      USING_IN_SCRIPT_TOP_LEVEL,
      stmt.declarationList,
      "a 'using' declaration is not allowed at the top level of a script: put it in a block, a function body, or a class static block",
    );
  }
}

/* ── SC0015: a catch parameter colliding with a block declaration ───────
 *
 *   Catch : catch ( CatchParameter ) Block
 *     It is a Syntax Error if any element of the BoundNames of CatchParameter
 *     also occurs in the LexicallyDeclaredNames of Block.
 *
 * A `var` in the block is Annex B's legacy and stays legal, and a nested
 * block is a different Block (its declarations are not this list's).
 * TypeScript reports the let/const/class spellings as TS2300, which the
 * preflight gate keeps; a plain function declaration is the form it does
 * not report (`try {} catch (e) { function e() {} }`), and Node refuses it
 * in both modes. */
function checkCatchParameterCollision(node: ts.Node, diags: ScrDiagnostic[]): void {
  if (!ts.isTryStatement(node) || node.catchClause === undefined) return;
  const clause = node.catchClause;
  const parameter = clause.variableDeclaration;
  const block = clause.block;
  if (parameter === undefined || block === undefined) return;
  const names = new Set<string>();
  const entries: Array<[string, ts.Node]> = [];
  collectBindingNames(parameter.name, entries);
  for (const [name] of entries) names.add(name);
  if (names.size === 0) return;
  for (const stmt of block.statements.nodes) {
    if (!ts.isFunctionDeclaration(stmt)) continue;
    const name = stmt.name;
    if (name === undefined || !ts.isIdentifier(name) || !names.has(name.text)) continue;
    report(
      diags,
      CATCH_PARAMETER_COLLISION,
      name,
      `the catch parameter '${name.text}' is already declared in this catch block`,
    );
  }
}
