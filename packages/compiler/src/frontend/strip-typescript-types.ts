/* module.stripTypeScriptTypes(code) in Node's `strip` mode.
 *
 * Node (amaro, SWC's strip-only) removes the type syntax by replacing it with
 * spaces, so every other byte of the program keeps its position: `const x:
 * number = 1;` answers `const x         = 1;`. This module reproduces that
 * over the compiler's own TS parse: it walks the tree, records the span of
 * each type-only construct, and blanks the span (newlines kept). The syntax
 * Node refuses in strip mode — enums, namespaces, parameter properties — is
 * refused here with Node's code.
 */
import * as ts from "./ts7/adapter.js";
import { parseSourceFile } from "./ts7/source-parser-node.js";

/** Node's error for syntax the strip mode cannot erase. */
export const STRIP_UNSUPPORTED_CODE = "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX";

export class StripUnsupportedSyntax extends Error {
  readonly code: string;
  constructor(message: string, code: string = STRIP_UNSUPPORTED_CODE) {
    super(message);
    this.code = code;
  }
}

/** Node's pre-strip validation error for an `override` member whose class
 * does not extend another class. */
const OVERRIDE_WITHOUT_BASE =
  "This member cannot have an 'override' modifier because its containing class does not extend another class.";

/** Whether a statement inside a namespace declares only types. */
function isTypeOnlyStatement(stmt: any): boolean {
  const kind = stmt.kind;
  if (kind === ts.SyntaxKind.InterfaceDeclaration || kind === ts.SyntaxKind.TypeAliasDeclaration)
    return true;
  if (hasModifier(stmt, ts.SyntaxKind.DeclareKeyword)) return true;
  if (kind === ts.SyntaxKind.ModuleDeclaration) return namespaceIsTypeOnly(stmt);
  if (kind === ts.SyntaxKind.ImportDeclaration) {
    return stmt.importClause?.isTypeOnly === true;
  }
  if (kind === ts.SyntaxKind.ExportDeclaration) return stmt.isTypeOnly === true;
  return false;
}

/** Whether a namespace body holds only type declarations (so the namespace
 * itself is erasable, as it is in Node). A namespace chain (`namespace A.B`)
 * defers to its inner declaration. */
function namespaceIsTypeOnly(node: any): boolean {
  const body: any = node.body;
  if (body === undefined) return false;
  if (body.kind === ts.SyntaxKind.ModuleBlock) {
    const statements: readonly ts.Node[] | undefined = body.statements?.nodes;
    return (statements ?? []).every(isTypeOnlyStatement);
  }
  return body.kind === ts.SyntaxKind.ModuleDeclaration ? namespaceIsTypeOnly(body) : false;
}

function modifiersOf(node: any): readonly ts.Node[] {
  return node.modifiers?.nodes ?? [];
}

function hasModifier(node: any, kind: ts.SyntaxKind): boolean {
  return modifiersOf(node).some((modifier) => modifier.kind === kind);
}

/** Whether a class declaration/expression extends a base class. */
function extendsBaseClass(node: any): boolean {
  const clauses: readonly ts.Node[] | undefined = node.heritageClauses?.nodes;
  return (clauses ?? []).some(
    (clause) =>
      clause.kind === ts.SyntaxKind.HeritageClause && clause.token === ts.SyntaxKind.ExtendsKeyword,
  );
}

const NEVER_BLANKED = new Set(["\n", "\r"]);

function blank(source: string, spans: readonly (readonly [number, number])[]): string {
  const out = source.split("");
  for (const [start, end] of spans) {
    for (let i = Math.max(0, start); i < Math.min(out.length, end); i++) {
      const ch = out[i]!;
      if (!NEVER_BLANKED.has(ch)) out[i] = " ";
    }
  }
  return out.join("");
}

/** Whether `node` is a parameter property (`constructor(private x: T)`),
 * which Node refuses to strip: Node would have to rewrite the constructor. */
function isParameterProperty(node: any): boolean {
  if (node.kind !== ts.SyntaxKind.Parameter) return false;
  const modifiers: { nodes?: readonly ts.Node[] } | undefined = node.modifiers;
  return (modifiers?.nodes ?? []).some((m) => {
    const kind = m.kind;
    return (
      kind === ts.SyntaxKind.PublicKeyword ||
      kind === ts.SyntaxKind.PrivateKeyword ||
      kind === ts.SyntaxKind.ProtectedKeyword ||
      kind === ts.SyntaxKind.ReadonlyKeyword
    );
  });
}

/** The index after the whitespace and comments that start at `index`: the
 * next token's start. A comma or brace inside a comment is not a list
 * delimiter. */
function afterTrivia(source: string, index: number): number {
  let i = index;
  for (;;) {
    while (i < source.length && /\s/.test(source[i]!)) i += 1;
    if (source.startsWith("/*", i)) {
      const close = source.indexOf("*/", i + 2);
      if (close < 0) return source.length;
      i = close + 2;
      continue;
    }
    if (source.startsWith("//", i)) {
      const newline = source.indexOf("\n", i + 2);
      if (newline < 0) return source.length;
      i = newline + 1;
      continue;
    }
    return i;
  }
}

/** The span of a type annotation: from the anchor token (a name, or the
 * parameter list's closing parenthesis) through the type, so `?`, `:` and the
 * type itself all blank together. */
function annotationSpan(node: any, source: string): readonly [number, number] | null {
  const type: ts.Node | undefined = node.type;
  if (type === undefined || typeof type?.kind !== "number") return null;
  const parameters: { end?: number } | undefined = node.parameters;
  const name: { end?: number } | undefined = node.name;
  if (parameters !== undefined && typeof parameters?.end === "number") {
    // The parameter list's end points at its closing parenthesis.
    const end = source[parameters.end] === ")" ? parameters.end + 1 : parameters.end;
    return [end, type.end!];
  }
  if (name !== undefined && typeof name?.end === "number") return [name.end, type.end!];
  return [type.pos, type.end!];
}

/** Node's strip-mode answer for `source`, or a StripUnsupportedSyntax error. */
export function stripTypeScriptTypesStrip(source: string): string {
  const file = parseSourceFile("strip-typescript-types.ts", source, "ts");
  const spans: [number, number][] = [];
  const visit = (node: any): void => {
    const kind = node.kind;
    switch (kind) {
      case ts.SyntaxKind.ModuleDeclaration: {
        // A namespace that declares only types carries no runtime code: it
        // erases whole. One with a runtime member is a construct strip mode
        // cannot rewrite.
        if (hasModifier(node, ts.SyntaxKind.DeclareKeyword) || namespaceIsTypeOnly(node)) {
          spans.push([node.getStart(), node.end!]);
          return;
        }
        throw new StripUnsupportedSyntax(
          "TypeScript namespace declaration is not supported in strip-only mode",
        );
      }
      case ts.SyntaxKind.EnumDeclaration: {
        // A `declare` declaration carries no runtime code and erases whole;
        // one without it is a runtime construct strip mode cannot rewrite.
        if (hasModifier(node, ts.SyntaxKind.DeclareKeyword)) {
          spans.push([node.getStart(), node.end!]);
          return;
        }
        throw new StripUnsupportedSyntax("TypeScript enum is not supported in strip-only mode");
      }
      case ts.SyntaxKind.InterfaceDeclaration:
      case ts.SyntaxKind.TypeAliasDeclaration:
        // The whole declaration blanks, keeping its leading comments and its
        // newline (getStart skips trivia).
        spans.push([node.getStart(), node.end!]);
        return;
      case ts.SyntaxKind.TypeAssertionExpression:
        // `<T>expr`: Node refuses the angle-bracket form.
        throw new StripUnsupportedSyntax(
          "The angle-bracket syntax for type assertions, `<T>expr`, is not supported in type strip mode. Instead, use the 'as' syntax: `expr as T`.",
        );
      case ts.SyntaxKind.ImportSpecifier:
      case ts.SyntaxKind.ExportSpecifier: {
        // `import { type A, b }`: the type-only specifier blanks with its
        // comma; the rest of the clause stays.
        if (node.isTypeOnly !== true) break;
        const start = node.getStart();
        // Blank through the following comma, comments included: the comma is
        // the next TOKEN after the specifier, so comments (whose text may
        // carry commas or braces) are skipped as trivia.
        let end = afterTrivia(source, node.end!);
        if (source[end] === ",") {
          end += 1;
          while (source[end] === " ") end += 1;
        }
        spans.push([start, end]);
        break;
      }
      case ts.SyntaxKind.ImportDeclaration: {
        const clause = node.importClause;
        if (clause?.isTypeOnly === true) spans.push([node.getStart(), node.end!]);
        break;
      }
      case ts.SyntaxKind.ExportDeclaration:
        if (node.isTypeOnly === true) spans.push([node.getStart(), node.end!]);
        break;
      case ts.SyntaxKind.AsExpression:
      case ts.SyntaxKind.SatisfiesExpression: {
        const expression = node.expression;
        spans.push([expression.end!, node.end!]);
        break;
      }
      case ts.SyntaxKind.NonNullExpression: {
        // `value!` blanks the assertion, keeping the value.
        const expression = node.expression;
        spans.push([expression.end!, node.end!]);
        break;
      }
      default:
        break;
    }
    if (isParameterProperty(node))
      throw new StripUnsupportedSyntax(
        "TypeScript parameter property is not supported in strip-only mode",
      );
    const classMember = modifiersOf(node);
    for (const modifier of classMember) {
      switch (modifier.kind) {
        case ts.SyntaxKind.PublicKeyword:
        case ts.SyntaxKind.PrivateKeyword:
        case ts.SyntaxKind.ProtectedKeyword:
        case ts.SyntaxKind.ReadonlyKeyword:
          // Accessibility and storage modifiers change only the type
          // surface; `static` stays (it is runtime).
          spans.push([modifier.getStart(), modifier.end!]);
          break;
        case ts.SyntaxKind.DeclareKeyword:
          // `declare x: T` on a class member is type-only: the whole member
          // erases, as it does in Node.
          spans.push([node.getStart(), node.end!]);
          break;
        case ts.SyntaxKind.OverrideKeyword:
          if (node.parent === undefined || !extendsBaseClass(node.parent))
            throw new StripUnsupportedSyntax(
              OVERRIDE_WITHOUT_BASE,
              "ERR_INVALID_TYPESCRIPT_SYNTAX",
            );
          spans.push([modifier.getStart(), modifier.end!]);
          break;
        case ts.SyntaxKind.AbstractKeyword:
          // On a class the keyword erases; on a member the whole member does.
          if (
            node.kind === ts.SyntaxKind.ClassDeclaration ||
            node.kind === ts.SyntaxKind.ClassExpression
          )
            spans.push([modifier.getStart(), modifier.end!]);
          else spans.push([node.getStart(), node.end!]);
          break;
        default:
          break;
      }
    }
    // `implements A, B` is type-only.
    const clauses: readonly ts.Node[] | undefined = node.heritageClauses?.nodes;
    for (const clause of clauses ?? []) {
      if (clause.token === ts.SyntaxKind.ImplementsKeyword)
        spans.push([clause.getStart(), clause.end!]);
    }
    // `m?() {}`, `x?: T`: the optional marker is type-surface only. On a
    // class member or signature it is `postfixToken` (the `?` or the `!`);
    // on a parameter it is `questionToken`. A conditional expression's `?`
    // (ConditionalExpression.questionToken) is runtime syntax and never
    // reaches this switch.
    switch (node.kind) {
      case ts.SyntaxKind.PropertyDeclaration:
      case ts.SyntaxKind.PropertySignature:
      case ts.SyntaxKind.MethodDeclaration:
      case ts.SyntaxKind.MethodSignature: {
        const postfix: { kind?: number; getStart?: () => number; end?: number } | undefined =
          node.postfixToken;
        if (postfix !== undefined) {
          const optional =
            postfix.kind === ts.SyntaxKind.QuestionToken ||
            // `x!` with no annotation is the definite-assignment marker; with
            // an annotation the annotation span already covers it.
            (node.type === undefined && postfix.kind === ts.SyntaxKind.ExclamationToken);
          if (optional) spans.push([postfix.getStart!(), postfix.end!]);
        }
        break;
      }
      case ts.SyntaxKind.Parameter: {
        const questionToken: { getStart?: () => number; end?: number } | undefined =
          node.questionToken;
        if (questionToken !== undefined)
          spans.push([questionToken.getStart!(), questionToken.end!]);
        break;
      }
      default:
        break;
    }
    // `let v!: T` on a variable declaration: the marker is type-surface too;
    // with an annotation the annotation span already covers it.
    if (node.kind === ts.SyntaxKind.VariableDeclaration && node.type === undefined) {
      const exclamation: { getStart?: () => number; end?: number } | undefined =
        node.exclamationToken;
      if (exclamation !== undefined) spans.push([exclamation.getStart!(), exclamation.end!]);
    }
    // A signature with no body (an overload, `declare function`, `abstract
    // m()`): the whole declaration erases.
    const body: ts.Node | undefined = node.body;
    if (
      (node.kind === ts.SyntaxKind.FunctionDeclaration ||
        node.kind === ts.SyntaxKind.MethodDeclaration ||
        node.kind === ts.SyntaxKind.MethodSignature) &&
      (body === undefined || body.kind === ts.SyntaxKind.SemicolonClassElement)
    )
      spans.push([node.getStart(), node.end!]);
    const annotation = annotationSpan(node, source);
    if (
      node.kind === ts.SyntaxKind.Parameter &&
      node.name !== undefined &&
      node.name.text === "this"
    ) {
      // An explicit `this` parameter is type-surface: blank it and the comma
      // that follows it (a lone `this` parameter leaves the list empty).
      const end = annotation === null ? node.end! : annotation[1];
      let blankEnd = afterTrivia(source, end);
      if (source[blankEnd] === ",") {
        blankEnd += 1;
        while (source[blankEnd] === " ") blankEnd += 1;
      }
      spans.push([node.name.getStart(), blankEnd]);
    } else if (annotation !== null) spans.push([annotation[0], annotation[1]]);
    for (const list of [node.typeArguments, node.typeParameters]) {
      if (list === undefined || typeof list?.pos !== "number" || typeof list?.end !== "number")
        continue;
      // The list's pos/end sit inside its angle brackets: blank them too.
      spans.push([Math.max(0, list.pos - 1), list.end + 1]);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return blank(source, spans);
}
