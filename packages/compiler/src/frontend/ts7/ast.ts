/* Frontend AST helpers over the owned native TypeScript 7 node model.
 * Kind-specific interfaces refine its concrete getters and preserve object
 * identity. Guards and token spellings come from the pinned SDK generator;
 * this module does not import an SDK runtime implementation.
 *
 * Guards: 82 of the census's 90 is* guards re-export same-name; seven were
 * renamed in 7 (isParameter -> isParameterDeclaration and friends) and alias
 * back here; isExternalModule was dropped (the client SourceFile exposes
 * externalModuleIndicator instead) and is shimmed. isFunctionLike is the one
 * SEMANTIC rename: 7's isFunctionLikeDeclaration is narrower (declarations
 * only), so the shim composes 7's isSignatureDeclaration — the same kind set
 * 5.9.3's isFunctionLike accepts, minus the JSDoc closure-syntax function
 * type (tsgo dropped that node kind) — plus JSDocSignature.
 *
 * Helpers: the free-function forms 7 moved onto Node/SourceFile methods
 * (forEachChild, getLineAndCharacterOfPosition), and the pure-AST utilities
 * the package dropped (getCombinedNodeFlags/getCombinedModifierFlags/
 * canHaveModifiers/getModifiers), reimplemented from the 5.9.3 semantics
 * over 7's nodes with 7's enum values only. */

import type {
  AccessorDeclaration,
  GetAccessorDeclaration,
  Modifier,
  Node,
  NodeArray,
  ParameterDeclaration,
  PropertySignatureDeclaration,
  SetAccessorDeclaration,
  SignatureDeclaration,
  SourceFile,
  StringLiteralLikeNode,
} from "./ast-types.js";
import type { AstWireFile } from "./ast-wire.js";
import {
  isAccessorDeclaration,
  isBindingElement,
  isGetAccessorDeclaration,
  isJSDocSignature,
  isParameterDeclaration,
  isPropertySignatureDeclaration,
  isSetAccessorDeclaration,
  isSignatureDeclaration,
  isStringLiteralLikeNode,
  isVariableDeclaration,
  isVariableDeclarationList,
  isVariableStatement,
} from "./ast-guards.generated.js";
import type { Ts7DiagnosticData as Diagnostic } from "./session-schema.generated.js";
import { ModifierFlags, SyntaxKind } from "./enums.js";
import { AstKind, KIND_NODE_LIST } from "./ast-schema.generated.js";
import { PREORDER_LIST } from "./ast-wire.js";
import { tokenStartOfNode } from "./node-functions.js";

/* ---- everything 7 kept under the same name ---- */

// The frontend's node types, guards and token spellings share the concrete
// AstNode layout. Parser and transform factories remain outside this client.
export * from "./ast-types.js";
export * from "./node-functions.js";
export * from "./ast-guards.generated.js";
export { tokenToString } from "./ast-tokens.generated.js";

/* ---- the seven renamed guards, under their 5.9.3 names ---- */

export const isParameter: (node: Node | undefined) => node is ParameterDeclaration =
  isParameterDeclaration;
export const isPropertySignature: (node: Node | undefined) => node is PropertySignatureDeclaration =
  isPropertySignatureDeclaration;
export const isStringLiteralLike: (node: Node | undefined) => node is StringLiteralLikeNode =
  isStringLiteralLikeNode;
export const isGetAccessor: (node: Node | undefined) => node is GetAccessorDeclaration =
  isGetAccessorDeclaration;
export const isSetAccessor: (node: Node | undefined) => node is SetAccessorDeclaration =
  isSetAccessorDeclaration;
export const isAccessor: (node: Node | undefined) => node is AccessorDeclaration =
  isAccessorDeclaration;

/* ---- renamed types, under their 5.9.3 names ---- */

export type StringLiteralLike = StringLiteralLikeNode;
export type MethodSignature = import("./ast-types.js").MethodSignatureDeclaration;

/** 5.9.3's isFunctionLike: true for every SignatureDeclaration kind. 7's
 * same-set guard is isSignatureDeclaration (its isFunctionLikeDeclaration is
 * the narrower declarations-only check); JSDocSignature joins because 5.9.3
 * counts it. 5.9.3 also accepted JSDocFunctionType — a node kind tsgo no
 * longer produces, so no walk over a 7 AST can present one. */
export function isFunctionLike(node: Node | undefined): node is SignatureDeclaration {
  return isSignatureDeclaration(node) || isJSDocSignature(node);
}

/** 5.9.3's isExternalModule: 7 exposes the indicator on the SourceFile. */
export function isExternalModule(file: SourceFile): boolean {
  return file.externalModuleIndicator !== undefined;
}

/* ---- free-function forms 7 moved onto the nodes ---- */

export function forEachChild<T>(
  node: Node,
  cbNode: (node: Node) => T | undefined,
  cbNodes?: (nodes: NodeArray<Node>) => T | undefined,
): T | undefined {
  return node.forEachChild(cbNode, cbNodes);
}

/** Preorder walk over a whole subtree without recursion. The idiomatic
 * recursive forEachChild visit costs two JS frames per AST level, so a
 * pathologically deep tree — the ~6500-term left-nested binary chain of the
 * binderBinaryExpressionStress corpus pair — overflows the stack as an ICE
 * before the lowering's SC1090 nesting fence (200 levels) ever sees the
 * expression. Whole-file sweeps (prefetch, require scans, `arguments`
 * detection) walk this way instead, so absurd nesting always reaches the
 * named fence. The callback may answer "skip" to leave a node's children
 * unvisited (scope and depth cut-offs — `depth` counts levels below the
 * root) or "stop" to end the walk early.
 *
 * The wire stores nodes in preorder, so the walk visits the subtree's index
 * range in order: it enters lists without a level of their own, and passes
 * over attached JSDoc trees and skipped subtrees by their end index. A table
 * that is not a checked preorder tree (AstWireFile.preorder) is walked
 * through its links instead. */
export function walkPreorder(
  root: Node,
  cb: (node: Node, depth: number) => void | "skip" | "stop",
  kinds?: ReadonlySet<SyntaxKind>,
): void {
  const file = root.file;
  const tree = file.wire.preorder();
  if (tree === null) {
    walkLinkedPreorder(root, cb, kinds);
    return;
  }
  const nodeKinds = tree.kinds;
  const ends = tree.ends;
  const start = root.index;
  const stop = ends[start]!;
  // The subtree ends of the visited nodes that contain the current index.
  const open: number[] = [];
  let index = start;
  while (index < stop) {
    const kind = nodeKinds[index]!;
    if (kind === PREORDER_LIST) {
      index++;
      continue;
    }
    if (
      kind === AstKind.JSDoc &&
      index !== start &&
      nodeKinds[file.wire.parent(index)] !== PREORDER_LIST
    ) {
      index = ends[index]!;
      continue;
    }
    while (open.length > 0 && open[open.length - 1]! <= index) open.pop();
    const node = kinds === undefined || kinds.has(kind) ? file.node(index) : undefined;
    const verdict = node === undefined ? undefined : cb(node, open.length);
    if (verdict === "stop") return;
    if (verdict === "skip") {
      index = ends[index]!;
      continue;
    }
    open.push(ends[index]!);
    index++;
  }
}

/** walkPreorder through the sibling and parent links, with an explicit
 * stack. */
function walkLinkedPreorder(
  root: Node,
  cb: (node: Node, depth: number) => void | "skip" | "stop",
  kinds?: ReadonlySet<SyntaxKind>,
): void {
  const file = root.file;
  const stack: number[] = [root.index];
  const depths: number[] = [0];
  while (stack.length > 0) {
    const index = stack.pop()!;
    const depth = depths.pop()!;
    const node =
      kinds === undefined || kinds.has(file.wire.kind(index)) ? file.node(index) : undefined;
    const verdict = node === undefined ? undefined : cb(node, depth);
    if (verdict === "stop") return;
    if (verdict === "skip") continue;
    const first = stack.length;
    if (kinds === undefined) node!.appendChildIndices(stack);
    else file.wire.appendChildIndices(index, stack);
    // The wire visits siblings in source order. Reverse only this new
    // segment so the stack visits the first child before later siblings.
    for (let left = first, right = stack.length - 1; left < right; left++, right--) {
      const index = stack[left]!;
      stack[left] = stack[right]!;
      stack[right] = index;
    }
    for (let i = first; i < stack.length; i++) depths.push(depth + 1);
  }
}

/** The semantic children of a wire node: list items stand in for their
 * list, and attached JSDoc trees are left out (the walkPreorder view). */
function semanticChildIndices(root: Node, index: number, out: number[]): void {
  const wire = root.file.wire;
  for (let child = wire.firstChild(index); child !== 0; child = wire.next(child)) {
    const kind = wire.kind(child);
    if (kind === KIND_NODE_LIST) {
      for (let item = wire.firstChild(child); item !== 0; item = wire.next(item)) out.push(item);
    } else if (kind !== AstKind.JSDoc) out.push(child);
  }
}

/** The semantic children of a wire node, and whether their spans stay in
 * source order inside the node. JSDoc-derived children (a parameter's
 * `@param` type, a declaration's `@type`) are attached as children whose
 * spans lie in the comment before the node: they can precede or overlap the
 * node's other children, so the span lookup falls back to a linear scan for
 * those nodes. */
interface SemanticChildren {
  readonly nodes: readonly number[];
  readonly ordered: boolean;
}

/** The semantic children of every wire node a span lookup descends
 * through, cached per file: one nodeAtSpan call per lifted closure would
 * otherwise walk the whole statement list from its first child at every
 * call. */
const semanticChildrenByFile = new WeakMap<AstWireFile, Map<number, SemanticChildren>>();

function semanticChildrenOf(wire: AstWireFile, index: number): SemanticChildren {
  let byIndex = semanticChildrenByFile.get(wire);
  if (byIndex === undefined) {
    byIndex = new Map();
    semanticChildrenByFile.set(wire, byIndex);
  }
  const cached = byIndex.get(index);
  if (cached !== undefined) return cached;
  const nodes: number[] = [];
  for (let child = wire.firstChild(index); child !== 0; child = wire.next(child)) {
    const kind = wire.kind(child);
    if (kind === KIND_NODE_LIST) {
      for (let item = wire.firstChild(child); item !== 0; item = wire.next(item)) nodes.push(item);
    } else if (kind !== AstKind.JSDoc) nodes.push(child);
  }
  let ordered = true;
  let previousEnd = -1;
  const parentPos = wire.pos(index);
  const parentEnd = wire.end(index);
  for (const node of nodes) {
    const pos = wire.pos(node);
    const childEnd = wire.end(node);
    if (pos < previousEnd || pos < parentPos || childEnd > parentEnd) ordered = false;
    if (childEnd > previousEnd) previousEnd = childEnd;
  }
  const result = { nodes, ordered };
  byIndex.set(index, result);
  return result;
}

/** The outermost node of `sourceFile` whose token span is exactly
 * [start, end), or undefined. Only nodes ending at `end` are
 * materialized. */
export function nodeAtSpan(sourceFile: SourceFile, start: number, end: number): Node | undefined {
  const wire = sourceFile.file.wire;
  let index = sourceFile.index;
  for (;;) {
    const { nodes: children, ordered } = semanticChildrenOf(wire, index);
    let next = -1;
    if (ordered) {
      // Children are in source order: the candidate starts at the last
      // position at or before `start`.
      let low = 0;
      let high = children.length - 1;
      let last = -1;
      while (low <= high) {
        const middle = (low + high) >>> 1;
        if (wire.pos(children[middle]!) <= start) {
          last = middle;
          low = middle + 1;
        } else {
          high = middle - 1;
        }
      }
      if (last < 0) return undefined;
      // Zero-width siblings can share a start position; the outermost node
      // is the first of them that reaches `end`.
      let first = last;
      while (first > 0 && wire.pos(children[first - 1]!) === wire.pos(children[last]!)) first--;
      for (let i = first; i <= last; i++) {
        if (wire.end(children[i]!) >= end) {
          next = children[i]!;
          break;
        }
      }
    } else {
      // JSDoc-derived children break the source order: skip every child
      // that does not contain the span.
      for (const child of children) {
        if (wire.pos(child) > start || wire.end(child) < end) continue;
        next = child;
        break;
      }
    }
    if (next < 0) return undefined;
    if (wire.end(next) === end) {
      const node = sourceFile.file.node(next);
      if (tokenStartOfNode(node) === start) return node;
    }
    index = next;
  }
}

/** The name of the declaration at wire `index` in `root`'s file when its
 * kind is in `kinds`: its identifier, private identifier or string literal
 * name, "constructor" for a constructor, or null. Reads the wire without
 * materializing nodes. */
export function declarationNameAt(
  root: Node,
  index: number,
  kinds: ReadonlySet<number>,
): string | null {
  const wire = root.file.wire;
  const kind = wire.kind(index);
  if (!kinds.has(kind)) return null;
  if (kind === SyntaxKind.Constructor) return "constructor";
  const name = wire.namedChild(index, "name");
  if (name === 0) return null;
  const nameKind = wire.kind(name);
  if (
    nameKind !== SyntaxKind.Identifier &&
    nameKind !== SyntaxKind.PrivateIdentifier &&
    nameKind !== SyntaxKind.StringLiteral
  )
    return null;
  return wire.text(name) ?? null;
}

/** The indices, in preorder, of the nodes below `root` that have `key` and
 * are not inside a nested named declaration (declarationNameAt with
 * `kinds`). A named declaration is keyed `<kind>:<name>` and its subtree is
 * not visited; other nodes are keyed by their kind. No node is
 * materialized. */
export function anchoredNodes(root: Node, key: string, kinds: ReadonlySet<number>): number[] {
  const wire = root.file.wire;
  const out: number[] = [];
  const children: number[] = [];
  const stack: number[] = [];
  semanticChildIndices(root, root.index, children);
  for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
  while (stack.length > 0) {
    const index = stack.pop()!;
    const kind = wire.kind(index);
    const name = declarationNameAt(root, index, kinds);
    if ((name === null ? String(kind) : `${kind}:${name}`) === key) out.push(index);
    if (name !== null) continue;
    children.length = 0;
    semanticChildIndices(root, index, children);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
  }
  return out;
}

export function getLineAndCharacterOfPosition(
  sourceFile: SourceFile,
  position: number,
): { line: number; character: number } {
  return sourceFile.getLineAndCharacterOfPosition(position);
}

/* ---- pure-AST utilities the package dropped ---- */

/* 5.9.3's canHaveModifiers kind set, spelled with 7's SyntaxKind keys (all
 * fifteen exist under the same names in 7; kinds are compared symbolically,
 * never numerically). */
const MODIFIER_HOSTS: ReadonlySet<number> = new Set<number>([
  SyntaxKind.TypeParameter,
  SyntaxKind.Parameter,
  SyntaxKind.PropertySignature,
  SyntaxKind.PropertyDeclaration,
  SyntaxKind.MethodSignature,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.Constructor,
  SyntaxKind.GetAccessor,
  SyntaxKind.SetAccessor,
  SyntaxKind.IndexSignature,
  SyntaxKind.ConstructorType,
  SyntaxKind.FunctionExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.ClassExpression,
  SyntaxKind.VariableStatement,
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.ClassDeclaration,
  SyntaxKind.InterfaceDeclaration,
  SyntaxKind.TypeAliasDeclaration,
  SyntaxKind.EnumDeclaration,
  SyntaxKind.ModuleDeclaration,
  SyntaxKind.ImportEqualsDeclaration,
  SyntaxKind.ImportDeclaration,
  SyntaxKind.ExportAssignment,
  SyntaxKind.ExportDeclaration,
]);

export function canHaveModifiers(node: Node): boolean {
  return MODIFIER_HOSTS.has(node.kind);
}

/** The node's modifier tokens, decorators excluded (5.9.3's getModifiers). */
export function getModifiers(node: Node): readonly Modifier[] | undefined {
  const modifiers = node.modifiers?.nodes;
  if (modifiers === undefined) return undefined;
  return modifiers.filter((m): m is Modifier => m.kind !== SyntaxKind.Decorator);
}

/* Modifier token kind -> ModifierFlags bit, both sides 7's enums. */
function modifierToFlag(kind: number): number {
  switch (kind) {
    case SyntaxKind.StaticKeyword:
      return ModifierFlags.Static;
    case SyntaxKind.PublicKeyword:
      return ModifierFlags.Public;
    case SyntaxKind.ProtectedKeyword:
      return ModifierFlags.Protected;
    case SyntaxKind.PrivateKeyword:
      return ModifierFlags.Private;
    case SyntaxKind.AbstractKeyword:
      return ModifierFlags.Abstract;
    case SyntaxKind.AccessorKeyword:
      return ModifierFlags.Accessor;
    case SyntaxKind.AsyncKeyword:
      return ModifierFlags.Async;
    case SyntaxKind.ReadonlyKeyword:
      return ModifierFlags.Readonly;
    case SyntaxKind.OverrideKeyword:
      return ModifierFlags.Override;
    case SyntaxKind.ExportKeyword:
      return ModifierFlags.Export;
    case SyntaxKind.DeclareKeyword:
      return ModifierFlags.Ambient;
    case SyntaxKind.ConstKeyword:
      return ModifierFlags.Const;
    case SyntaxKind.DefaultKeyword:
      return ModifierFlags.Default;
    case SyntaxKind.InKeyword:
      return ModifierFlags.In;
    case SyntaxKind.OutKeyword:
      return ModifierFlags.Out;
    case SyntaxKind.Decorator:
      return ModifierFlags.Decorator;
    default:
      return ModifierFlags.None;
  }
}

function modifierFlagsOfNode(node: Node): number {
  const modifiers = node.modifiers?.nodes;
  let flags = ModifierFlags.None as number;
  if (modifiers !== undefined) {
    for (const m of modifiers) flags |= modifierToFlag(m.kind);
  }
  // 5.9.3 counts an identifier-flagged this-keyword edge case we skip: it
  // only arises for parser-manufactured identifiers, which client walks
  // never observe.
  return flags;
}

/* The shared declaration-chain walk of 5.9.3's getCombinedNodeFlags /
 * getCombinedModifierFlags, mirrored exactly: a binding element climbs to
 * the declaration that hosts its outermost pattern; a variable declaration
 * merges its list's flags, the list its statement's. */
function walkUpBindingElementsAndPatterns(bindingElement: Node): Node | undefined {
  let node = bindingElement.parent; // the binding pattern
  while (node !== undefined && isBindingElement(node.parent)) {
    node = node.parent.parent;
  }
  return node?.parent; // VariableDeclaration or ParameterDeclaration
}

function getCombinedFlags(node: Node, getFlags: (n: Node) => number): number {
  let n: Node | undefined = isBindingElement(node) ? walkUpBindingElementsAndPatterns(node) : node;
  let flags = n === undefined ? 0 : getFlags(n);
  if (isVariableDeclaration(n)) n = n.parent;
  if (n !== undefined && isVariableDeclarationList(n)) {
    flags |= getFlags(n);
    n = n.parent;
  }
  if (n !== undefined && isVariableStatement(n)) {
    flags |= getFlags(n);
  }
  return flags;
}

/** 5.9.3's getCombinedNodeFlags (the Const/Let/Using answer for a
 * declaration, wherever in the binding chain the flag sits). */
export function getCombinedNodeFlags(node: Node): number {
  return getCombinedFlags(node, (n) => n.flags);
}

/** 5.9.3's getCombinedModifierFlags. */
export function getCombinedModifierFlags(node: Node): number {
  return getCombinedFlags(node, modifierFlagsOfNode);
}

/* ---- diagnostics text ---- */

/** 5.9.3's flattenDiagnosticMessageText, widened for the 7 world: 7's
 * Diagnostic carries flat text plus a messageChain of the same shape, so
 * this accepts either a plain string (already flat) or a 7 Diagnostic and
 * renders the chain with 5.9.3's indentation layout. */
export function flattenDiagnosticMessageText(
  diag: string | Diagnostic | undefined,
  newLine: string,
  indent = 0,
): string {
  if (diag === undefined) return "";
  if (typeof diag === "string") return diag;
  let result = "";
  if (indent > 0) {
    result += newLine;
    for (let i = 0; i < indent; i++) result += "  ";
  }
  result += diag.text;
  for (const child of diag.messageChain ?? []) {
    result += flattenDiagnosticMessageText(child, newLine, indent + 1);
  }
  return result;
}
