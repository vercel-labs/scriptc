import { ABSENT, CheckerCache } from "./checker-cache.js";
/* The checker facade: 5.9.3-shaped TypeChecker methods over 7.1's sync
 * client, built around the survey's feasibility verdict. Naive per-call use
 * of the sync client costs 0.1-0.3 ms of IPC per query; the census counted
 * 32,226 checker calls lowering mock-gateway, so a transparent adapter would
 * add seconds. Batched, the same queries run at ~0.005 ms/call — parity with
 * 5.9.3. Three mechanisms make batching and reuse the DEFAULT path:
 *
 * 1. IDENTITY MEMOS. One program-owned Map per query kind, keyed on the client-side
 *    node/type/symbol object. Safe because the client registry dedupes
 *    by server handle id (probe-verified: the same symbol/type from any two
 *    queries is the same object), and a snapshot is immutable — an answer
 *    never changes for the life of the program. The client itself does NOT
 *    memoize (warm re-query of 21 nodes costs 2.5-3.8 ms; the survey's
 *    finding), so this layer is where reuse lives.
 *
 * 2. PHASE-AWARE BATCH PREFETCH. Ordinary callers keep the whole-file
 *    first-miss fallback for implementation files. The compiler explicitly
 *    batches declaration headers, top-level code, and each newly reachable body wave. Managed
 *    files then use direct memoized misses instead of accidentally sweeping
 *    every unreachable body. prefetchSourceFile() retains the whole-file
 *    escape hatch. Symbol prefetch also batch-fetches getTypeOfSymbol over
 *    every symbol each batch surfaces (5,333 calls of the mock-gateway
 *    census ride that pattern).
 *
 * 3. CLIENT-SIDE FAST PATHS. getBaseTypeOfLiteralType — the census's single
 *    hottest method (9,059 calls on mock-gateway) — is answered locally from
 *    type.flags plus the intrinsic-type singletons for the literal kinds
 *    5.9.3 maps to intrinsics (string/number/bigint/boolean literals), with
 *    IPC only for enum-ish and union types. isTupleType answers shape-true
 *    and non-object-false locally; isArrayType answers false locally for
 *    every type that is not a reference. Both round-trip (memoized) only
 *    where object identity needs the checker. Signatures, properties, index
 *    infos and isArrayLikeType answer from the declaration of an anonymous
 *    type that writes all of it (writesNoSignature, writesNoProperty,
 *    writtenMembers). Immutable union/intersection constituents are
 *    memoized too because TypeScript 7's Type.getTypes() otherwise
 *    repeats an IPC request. All paths are verified against the raw checker
 *    and against 5.9.3 by the adapter's suites. */

import type { Identifier, Node, SourceFile } from "./ast-types.js";
import type {
  IndexInfo,
  InterfaceType,
  Signature,
  Symbol as Ts7Symbol,
  Type,
  TypePredicate,
  TypeReference,
} from "./semantic-types.js";
import { NODE_BATCH_QUERIES, type SemanticChecker as Checker } from "./semantic-checker.js";
import { symbolNameOf, type SemanticProject as Project } from "./semantic-model.js";
import {
  isIdentifier,
  isNumericLiteral,
  isObjectLiteralExpression,
  isSpreadAssignment,
  isStringLiteral,
  isTypeLiteralNode,
  isTypeNode,
  walkPreorder,
} from "./ast.js";
import { ObjectFlags, SignatureKind, SymbolFlags, SyntaxKind, TypeFlags } from "./enums.js";
import { getSourceFileOfNode } from "./node-functions.js";

/** Array-overload chunk size: large enough that per-request overhead
 * vanishes, small enough to keep any single JSON-RPC payload modest. */
const BATCH_CHUNK = 2048;

/** The single declaration an anonymous object type is written as, when its
 * own declaration says everything the checker would: undefined for mapped
 * types, instantiation expressions, and types of several declarations. */
function writtenDeclaration(type: Type): { flags: SymbolFlags; node: Node } | undefined {
  const other =
    ObjectFlags.Mapped | ObjectFlags.ReverseMapped | ObjectFlags.InstantiationExpressionType;
  if (
    (type.flags & TypeFlags.Object) === 0 ||
    (type.objectFlags & (ObjectFlags.Anonymous | other)) !== ObjectFlags.Anonymous
  )
    return undefined;
  const symbol = type.getSymbol();
  if (symbol === undefined || symbol.declarationHandles.length !== 1) return undefined;
  const node = symbol.declarations[0];
  return node === undefined ? undefined : { flags: symbol.flags, node };
}

/** Whether one of a union's constituents, as far as they are loaded, has no
 * members at all, so the union has none either. */
function hasEmptyConstituent(type: Type): boolean {
  const empty = TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Void;
  return (
    (type.flags & TypeFlags.Union) !== 0 &&
    (type.loadedTypes()?.some((part) => (part.flags & empty) !== 0) ?? false)
  );
}

/** Whether a type has no properties, as far as its declaration or its loaded
 * constituents tell: false leaves the answer to the checker. */
function writesNoProperty(type: Type): boolean {
  if (hasEmptyConstituent(type)) return true;
  const written = writtenDeclaration(type);
  return (
    written !== undefined &&
    written.flags === SymbolFlags.TypeLiteral &&
    written.node.kind === SyntaxKind.FunctionType
  );
}

/** Whether a type has no signatures of `kind`, as writesNoProperty tells. */
function writesNoSignature(type: Type, kind: SignatureKind): boolean {
  if (hasEmptyConstituent(type)) return true;
  // A union has the signatures all its members have.
  if ((type.flags & TypeFlags.Union) !== 0)
    return type.loadedTypes()?.some((part) => writesNoSignature(part, kind)) ?? false;
  const written = writtenDeclaration(type);
  if (written === undefined) return false;
  const { flags, node } = written;
  if (flags === SymbolFlags.ObjectLiteral) return isObjectLiteralExpression(node);
  if (flags === SymbolFlags.TypeLiteral && isTypeLiteralNode(node)) {
    const signature =
      kind === SignatureKind.Call ? SyntaxKind.CallSignature : SyntaxKind.ConstructSignature;
    return node.members.nodes.every((member) => member.kind !== signature);
  }
  // Arrow functions, methods and function types construct nothing.
  return (
    kind === SignatureKind.Construct &&
    (node.kind === SyntaxKind.ArrowFunction ||
      node.kind === SyntaxKind.FunctionType ||
      node.kind === SyntaxKind.MethodSignature ||
      node.kind === SyntaxKind.MethodDeclaration)
  );
}

/** The property names of a type literal, or an object literal in TypeScript,
 * that writes all of them out, and whether it writes an index signature. */
function writtenMembers(type: Type): { names: ReadonlySet<string>; indexed: boolean } | undefined {
  const written = writtenDeclaration(type);
  if (written === undefined) return undefined;
  const { flags, node } = written;
  const names = new Set<string>();
  let indexed = false;
  let members: readonly Node[];
  if (flags === SymbolFlags.TypeLiteral && isTypeLiteralNode(node)) members = node.members.nodes;
  else if (
    flags === SymbolFlags.ObjectLiteral &&
    isObjectLiteralExpression(node) &&
    /\.[mc]?tsx?$/.test(getSourceFileOfNode(node).fileName)
  )
    members = node.properties.nodes;
  else return undefined;
  for (const member of members) {
    if (member.kind === SyntaxKind.IndexSignature) indexed = true;
    else if (isSpreadAssignment(member)) return undefined;
    else if (
      member.kind !== SyntaxKind.CallSignature &&
      member.kind !== SyntaxKind.ConstructSignature
    ) {
      const name = (member as { name?: Node }).name;
      if (!isIdentifier(name) && !isStringLiteral(name) && !isNumericLiteral(name))
        return undefined;
      names.add(name.text);
    }
  }
  return { names, indexed };
}

/** The bisecting panic fence for batch queries. The prefetch sweeps query
 * nodes/symbols the lowering itself may never ask about, and tsgo can PANIC
 * on some of them (a server-side failure the sync channel surfaces as a
 * thrown Error, server intact). A batch must not turn a node nobody needs
 * into a build crash: on failure, bisect — healthy items keep their real
 * answers, and the panicking ITEM alone memoizes undefined (anyType through
 * the facade), which is exactly what the pinned type-position finding maps
 * such answers to. */
function withPanicFence<I, O>(
  chunk: readonly I[],
  call: (chunk: I[]) => readonly (O | undefined)[],
): (O | undefined)[] {
  try {
    return [...call(chunk as I[])];
  } catch {
    if (chunk.length === 1) return [undefined];
    const mid = chunk.length >> 1;
    return [
      ...withPanicFence(chunk.slice(0, mid), call),
      ...withPanicFence(chunk.slice(mid), call),
    ];
  }
}

/** Answers for `items` in chunks, each answer given to `store`. A chunk
 * that throws is split until the throwing items are alone; those get no
 * answer, so their direct query throws again where it is made. */
function batchAnswers<I, O>(
  items: readonly I[],
  fetch: (chunk: readonly I[]) => readonly (O | undefined)[],
  store: (item: I, answer: O | undefined) => void,
  unknown: (error: unknown) => boolean = () => false,
): boolean {
  let known = true;
  const answer = (chunk: readonly I[]): void => {
    if (!known) return;
    let answers: readonly (O | undefined)[];
    try {
      answers = fetch(chunk);
    } catch (error) {
      if (unknown(error)) {
        known = false;
        return;
      }
      if (chunk.length === 1) return;
      const mid = chunk.length >> 1;
      answer(chunk.slice(0, mid));
      answer(chunk.slice(mid));
      return;
    }
    chunk.forEach((item, index) => store(item, answers[index]));
  };
  for (let i = 0; i < items.length; i += BATCH_CHUNK) answer(items.slice(i, i + BATCH_CHUNK));
  return known;
}

/** Whether a request failed because the server has no such method: tsgo,
 * and tsc-ts before 0.0.7, answer the batch methods this way. */
function unknownMethod(error: unknown, method: string): boolean {
  return error instanceof Error && error.message.includes(`unknown API method "${method}"`);
}

function chunked<T, R>(items: readonly T[], fetch: (chunk: readonly T[]) => readonly R[]): R[] {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += BATCH_CHUNK) {
    out.push(...fetch(items.slice(i, i + BATCH_CHUNK)));
  }
  return out;
}

/** The prefetch sweep's depth floor. The lowering fences expressions at 200
 * nesting levels (SC1090) and never queries below its fence, so nodes much
 * deeper than that can only belong to a program the build is about to
 * refuse — and batch-querying them is where a pathological file's cost
 * lives (the ~6500-term binderBinaryExpressionStress chains spent minutes
 * in server-side per-node queries). Skipped subtrees stay CORRECT: any
 * query the lowering does make below the floor falls through to a direct,
 * memoized per-node call. */
const PREFETCH_MAX_DEPTH = 512;

/** Node kinds the lowering routinely asks getTypeAtLocation about. The
 * fallback path remains correct for every other kind, but bulk-querying the
 * entire AST was severe overfetch on generated facades (191k nodes fetched,
 * only 29k ever requested). */
const TYPE_PREFETCH_KINDS = new Set<SyntaxKind>([
  SyntaxKind.Identifier,
  SyntaxKind.ThisKeyword,
  SyntaxKind.PropertyAccessExpression,
  SyntaxKind.ElementAccessExpression,
  SyntaxKind.CallExpression,
  SyntaxKind.NewExpression,
  SyntaxKind.ObjectLiteralExpression,
  SyntaxKind.ArrayLiteralExpression,
  SyntaxKind.ConditionalExpression,
]);

/** Constituents are owned by the type's semantic project. The type checks
 * its lifetime even for warm reads, and releases cached references when
 * that project is disposed. No process-global cache retains old snapshots. */
export function constituentTypes(type: Type): readonly Type[] {
  return type.getTypes() ?? [];
}

/** True for the panic typescript-go's API raises serializing a union's
 * constituents (an empty tuple cloned as an array literal keeps the tuple
 * flag without tuple data: `s.match(re) || []`). The union itself is
 * readable; its members are not. */
export function isUnreadableConstituentsPanic(e: unknown): boolean {
  return (
    e instanceof Error && (e as { unreadableConstituents?: true }).unreadableConstituents === true
  );
}

/** Function-like declarations whose body is deferred until reachability
 * asks for it. Header prefetch walks their names, type parameters, params,
 * and return types but leaves the body for a later explicit body wave. */
const DEFERRED_BODY_OWNERS = new Set<SyntaxKind>([
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.Constructor,
  SyntaxKind.GetAccessor,
  SyntaxKind.SetAccessor,
]);

type PrefetchWalk = "all" | "runtime" | "structure" | "reachable";

function isClassLikeKind(kind: SyntaxKind): boolean {
  return kind === SyntaxKind.ClassDeclaration || kind === SyntaxKind.ClassExpression;
}

function isClassMember(node: Node | undefined): boolean {
  return node?.parent !== undefined && isClassLikeKind(node.parent.kind);
}

function isDeferredExecutableRoot(node: Node, walk: PrefetchWalk): boolean {
  if (walk === "all" || walk === "runtime") return false;
  const parent = node.parent;
  if (parent === undefined) return false;
  if (DEFERRED_BODY_OWNERS.has(parent.kind) && parent.body === node) {
    // Structure collection defers every function-like body. A reached
    // outer body still eagerly lowers nested closures/functions, but class
    // methods remain independent reachability units.
    return walk === "structure" || isClassMember(parent);
  }
  // Parameter defaults execute on function entry, not while its signature
  // is collected. Keep an unreachable declaration's default cold too.
  if (parent.kind === SyntaxKind.Parameter && parent.initializer === node) {
    return walk === "structure" || isClassMember(parent.parent);
  }
  // Instance field initializers execute in the constructor. Static fields
  // remain declaration-time code and therefore stay in the structure wave.
  return (
    parent.kind === SyntaxKind.PropertyDeclaration &&
    parent.initializer === node &&
    !parent.modifiers?.nodes.some((modifier) => modifier.kind === SyntaxKind.StaticKeyword)
  );
}

/** Preorder sweep of one or more roots, ITERATIVE (walkPreorder): the obvious
 * recursive forEachChild walk overflowed the stack HERE, in the prefetch
 * sweep, on the binderBinaryExpressionStress chains — before lowering could
 * answer with its SC1090 nesting fence. Overlapping roots are identity-
 * deduped so a header/body wave never sends the same node twice. */
function collectNodes(roots: readonly Node[], walk: PrefetchWalk = "all"): Node[] {
  const nodes: Node[] = [];
  const seen = new Set<Node>();
  for (const root of roots) {
    walkPreorder(root, (n, depth) => {
      // Managed waves prepare runtime lowering. Type-only syntax is still
      // checked by tsgo, but its metadata need not cross the process boundary
      // unless a consumer asks for it. Class heritage expressions remain
      // runtime inputs, and explicit roots retain the full query contract.
      if (
        n !== root &&
        walk !== "all" &&
        (n.kind === SyntaxKind.InterfaceDeclaration ||
          n.kind === SyntaxKind.TypeAliasDeclaration ||
          n.kind === SyntaxKind.TypeParameter ||
          (isTypeNode(n) && n.kind !== SyntaxKind.ExpressionWithTypeArguments))
      ) {
        return "skip";
      }
      if (n !== root && isDeferredExecutableRoot(n, walk)) return "skip";
      if (!seen.has(n)) {
        seen.add(n);
        nodes.push(n);
      }
      if (depth >= PREFETCH_MAX_DEPTH) return "skip";
      return undefined;
    });
  }
  return nodes;
}

export class CheckerFacade {
  private readonly cache = new CheckerCache();
  /** Batch methods the server answered as unknown. Lowering asks those
   * node by node from then on, without a failed request per prefetch. */
  private readonly unknownBatchMethods = new Set<string>();
  /** Whether the server answers `getResolvedSignatures`; undefined until
   * asked (resolvesSignatureBatches). */
  private signatureBatches: boolean | undefined;

  constructor(
    /** The underlying 7.1 sync checker — exposed for methods the facade
     * does not shim; going around the facade forfeits memoization only. */
    readonly raw: Checker,
    private readonly options: { autoPrefetch?: boolean; project?: Project } = {},
  ) {
    const cache = this.cache;
    raw.project.onDispose(() => cache.dispose());
  }

  private ensureActive(): void {
    this.cache.ensureActive();
    this.raw.project.ensureActive();
  }

  /** Eagerly release memoized answers when a facade is no longer needed.
   * The semantic project also owns this cleanup, covering session close
   * and snapshot disposal even when callers retain the facade. */
  dispose(): void {
    this.cache.dispose();
  }

  /** 5.9.3's type.getCallSignatures(). */
  getCallSignatures(type: Type): readonly Signature[] {
    this.ensureActive();
    let sigs = this.cache.callSigsOf.get(type);
    if (sigs === undefined) {
      sigs = writesNoSignature(type, SignatureKind.Call)
        ? []
        : this.raw.getSignaturesOfType(type, SignatureKind.Call);
      this.cache.callSigsOf.set(type, sigs);
    }
    return sigs;
  }

  /** 5.9.3's type.getConstructSignatures(). */
  getConstructSignatures(type: Type): readonly Signature[] {
    this.ensureActive();
    let sigs = this.cache.ctorSigsOf.get(type);
    if (sigs === undefined) {
      sigs = writesNoSignature(type, SignatureKind.Construct)
        ? []
        : this.raw.getSignaturesOfType(type, SignatureKind.Construct);
      this.cache.ctorSigsOf.set(type, sigs);
    }
    return sigs;
  }

  /** The call or construct signatures of `type`, as getCallSignatures and getConstructSignatures
   * answer them. */
  getSignaturesOfType(type: Type, kind: SignatureKind): readonly Signature[] {
    return kind === SignatureKind.Call
      ? this.getCallSignatures(type)
      : this.getConstructSignatures(type);
  }

  /** 5.9.3's type.getProperty(name). */
  getPropertyOfType(type: Type, name: string): Ts7Symbol | undefined {
    this.ensureActive();
    let properties = this.cache.propertyOfType.get(type);
    if (properties === undefined) {
      properties = new Map<string, Ts7Symbol | typeof ABSENT>();
      this.cache.propertyOfType.set(type, properties);
    }
    // Absence is an answer too. Both keys belong to this immutable project;
    // another snapshot or project must ask its own checker.
    const cached = properties.get(name);
    if (cached !== undefined) return cached === ABSENT ? undefined : cached;
    const symbol = this.raw.getPropertyOfType(type, name);
    properties.set(name, symbol ?? ABSENT);
    return symbol;
  }

  /** The 5.9.3 checker never answered undefined from getTypeAtLocation-
   * family queries (errorType/anyType stood in); the 7 client loosens them
   * to `T | undefined`. The lowering is written against the 5.9.3 contract,
   * so the facade restores it: undefined becomes anyType — exactly the
   * equivalence the parity battery pinned (a 7-side undefined renders as
   * "any" wherever 5.9.3 said any). */
  private anyType(): Type {
    return this.intrinsic("any", () => this.raw.getAnyType());
  }

  /** Batch-prefetches getTypeAtLocation and getSymbolAtLocation for every
   * node of the file, plus getTypeOfSymbol for every symbol those answers
   * surfaced — the per-file hook that turns the lowering's walk into three
   * array requests instead of thousands of round trips. */
  prefetchSourceFile(sf: SourceFile): void {
    this.ensureActive();
    this.prefetchTypes(sf);
    this.prefetchSymbols(sf);
  }

  /** The symbols at a file's identifiers only, for consumers that resolve
   * names but never ask for types (shape inference). The file stays open
   * to a later whole-file prefetch, which skips the answered nodes. */
  prefetchSourceFileSymbols(sf: SourceFile): void {
    this.ensureActive();
    if (this.cache.prefetchedSymbols.has(sf)) return;
    this.prefetchSymbolNodes(collectNodes([sf]), false, false);
  }

  /** Batches the non-body structure of many files as ONE logical wave.
   * Top-level executable statements, class field initializers/static blocks,
   * and every declaration header are included; function/method/constructor
   * bodies wait for reachability. Calling this also opts the files out of
   * accidental whole-file first-miss prefetch. */
  prefetchSourceFileStructures(files: readonly SourceFile[]): void {
    this.ensureActive();
    this.markManaged(files);
    this.prefetchNodes(collectNodes(files, "structure"));
  }

  /** Batches all checker-hot nodes under many reached roots. Lowering uses
   * this for all init bodies together and for each declaration/instance
   * worklist wave. The roots may overlap; identity deduplication and the
   * answer memos make warm repeats free. */
  prefetchRoots(roots: readonly Node[]): void {
    this.ensureActive();
    this.markManaged(roots);
    const nodes = collectNodes(roots, "reachable");
    this.prefetchNodes(nodes);
    if (!NODE_BATCH_QUERIES) return;
    // Lowering a call resolves its signature (reconcileOverloadReturn).
    this.prefetchResolvedSignatures(
      nodes.filter(
        (node) =>
          node.kind === SyntaxKind.CallExpression ||
          node.kind === SyntaxKind.TaggedTemplateExpression,
      ),
    );
    // Lowering an array literal or a conditional asks its contextual type.
    this.prefetchContextualTypes(
      nodes.filter(
        (node) =>
          node.kind === SyntaxKind.ArrayLiteralExpression ||
          node.kind === SyntaxKind.ConditionalExpression,
      ),
    );
  }

  /** Batches the contextual type of each node, for an analysis that asks it
   * of many nodes (class-protocols.ts). A query that fails stays out of the
   * memo, so a later getContextualType asks again as it would have. */
  prefetchContextualTypes(nodes: readonly Node[]): void {
    if (!NODE_BATCH_QUERIES) return;
    this.ensureActive();
    const missing = [...new Set(nodes)].filter((node) => !this.cache.contextualType.has(node));
    this.batchNodes(
      "getContextualTypes",
      missing,
      (chunk) => this.raw.getContextualTypes(chunk),
      (node, type) => this.cache.contextualType.set(node, type ?? ABSENT),
    );
  }

  /** Batches the resolved signature of each call (getResolvedSignature). */
  prefetchResolvedSignatures(nodes: readonly Node[]): void {
    if (!NODE_BATCH_QUERIES) return;
    this.ensureActive();
    const missing = [...new Set(nodes)].filter((node) => !this.cache.resolvedSignature.has(node));
    this.batchNodes(
      "getResolvedSignatures",
      missing,
      (chunk) => this.raw.getResolvedSignatures(chunk),
      (node, signature) => this.cache.resolvedSignature.set(node, signature ?? ABSENT),
    );
  }

  /** Answers a node batch method's chunks (batchAnswers), unless the server
   * has answered the method as unknown. */
  private batchNodes<O>(
    method: string,
    nodes: readonly Node[],
    fetch: (chunk: readonly Node[]) => readonly (O | undefined)[],
    store: (node: Node, answer: O | undefined) => void,
  ): void {
    if (nodes.length === 0 || this.unknownBatchMethods.has(method)) return;
    if (!batchAnswers(nodes, fetch, store, (error) => unknownMethod(error, method)))
      this.unknownBatchMethods.add(method);
  }

  /** Whether the server answers `getResolvedSignatures`: asked once, with an
   * empty batch, which asks the checker nothing. */
  private resolvesSignatureBatches(): boolean {
    if (this.signatureBatches === undefined) {
      try {
        this.raw.getResolvedSignatures([]);
        this.signatureBatches = true;
      } catch (error) {
        if (!unknownMethod(error, "getResolvedSignatures")) throw error;
        this.unknownBatchMethods.add("getResolvedSignatures");
        this.signatureBatches = false;
      }
    }
    return this.signatureBatches;
  }

  /** Resolves the calls among `nodes`, in order, before a type query about
   * `nodes`, on a server without the node batch methods (tsgo).
   *
   * A checker's answer about a generic call nested in another call's
   * argument depends on which of the two it resolves first. Asked about the
   * inner call first, it resolves the outer call for the inner one's
   * contextual type, which resolves the inner call again while that is
   * still being resolved; the recursive resolution skips the constraint
   * checks and its signature is the one the checker keeps (`T = undefined`
   * for the `T extends Shape` of `f(g(undefined))`). tsgo and tsc-ts both
   * answer so. A type sweep asks in source order, the outer call before the
   * inner one, and tsc-ts resolves a call when asked for its type. tsgo
   * answers the type of a call that has one signature without type
   * parameters from that signature's return type, without resolving the
   * call, so its sweep reaches the inner call first. Resolving the calls
   * before the sweep gives tsgo the order tsc-ts's sweep has; the
   * signatures land in the memo getResolvedSignature reads. A query that
   * fails stays out of the memo, so the direct query throws again where it
   * is made. */
  private resolveCallsFirst(nodes: readonly Node[]): void {
    if (!NODE_BATCH_QUERIES) return;
    let asked = false;
    for (const node of nodes) {
      if (node.kind !== SyntaxKind.CallExpression || this.cache.resolvedSignature.has(node))
        continue;
      if (!asked) {
        if (this.resolvesSignatureBatches()) return;
        asked = true;
      }
      try {
        this.cache.resolvedSignature.set(node, this.raw.getResolvedSignature(node) ?? ABSENT);
      } catch {
        // Unanswered: the direct query asks again.
      }
    }
  }

  /** Batches symbol queries for every identifier under roots without the
   * usual companion getTypeOfSymbol batch. Preflight uses this for AST
   * analyses that themselves inspect deferred bodies for binding identity:
   * those scans need symbols, but do not consume the symbols' types.
   * Runtime-only analyses may omit erased type syntax while still walking
   * every deferred executable body. Other callers keep the full walk. */
  prefetchSymbolRoots(roots: readonly Node[], runtimeOnly = false): void {
    this.ensureActive();
    this.markManaged(roots);
    this.prefetchSymbolNodes(collectNodes(roots, runtimeOnly ? "runtime" : "all"), false, false);
  }

  /** Exact-node sibling of prefetchSymbolRoots for analyses that first
   * narrow a large AST walk to the identifier spellings they compare. */
  prefetchSymbolNodesExact(nodes: readonly Node[]): void {
    this.ensureActive();
    this.markManaged(nodes);
    this.prefetchSymbolNodes([...new Set(nodes)], false, false);
  }

  /** prefetchSymbolNodesExact for nodes of any kind. An analysis that asks
   * for the symbol at a module specifier (the module it names) beside the
   * identifiers it compares batches those questions too: the identifier
   * sweeps leave such a node to one request each. */
  prefetchSymbolsAtExact(nodes: readonly Node[]): void {
    this.ensureActive();
    this.markManaged(nodes);
    const missing = [...new Set(nodes)].filter((node) => !this.cache.symbolAtLocation.has(node));
    const symbols = chunked(missing, (chunk) =>
      withPanicFence(chunk, (c) => this.raw.getSymbolAtLocation(c)),
    );
    missing.forEach((node, i) => this.cache.symbolAtLocation.set(node, symbols[i] ?? ABSENT));
  }

  /** Batches the hot getTypeAtLocation nodes structure collection may read
   * despite their runtime expressions being reachability-deferred. */
  prefetchCollectionTypes(nodes: readonly Node[]): void {
    this.ensureActive();
    this.markManaged(nodes);
    // Match ordinary whole-file prefetch's hot-kind boundary. Collection
    // asks some defaults conditionally; uncommon cold expressions should
    // remain direct misses only if collection actually consumes them.
    this.prefetchTypeNodes([...new Set(nodes)]);
  }

  /** Batches the exact body nodes class-shape collection reads before body
   * reachability is known. JavaScript field inference asks for the RHS type
   * and for a symbol on the `this.x` property access itself; ordinary
   * prefetch intentionally covers neither uncommon RHS kinds nor symbols
   * on non-identifiers. Descendants of symbol roots join because computed
   * `this[key]` declarations resolve the key identifier too. */
  prefetchClassCollection(typeNodes: readonly Node[], symbolRoots: readonly Node[]): void {
    this.ensureActive();
    this.markManaged([...typeNodes, ...symbolRoots]);
    this.prefetchExactTypeNodes(typeNodes);
    this.prefetchSymbolNodes(collectNodes(symbolRoots, "reachable"), true);
  }

  private prefetchExactTypeNodes(typeNodes: readonly Node[]): void {
    const distinctTypes = [...new Set(typeNodes)].filter(
      (node) => !this.cache.typeAtLocation.has(node),
    );
    this.resolveCallsFirst(distinctTypes);
    const types = chunked(distinctTypes, (chunk) => this.typesWithPanicFence(chunk));
    distinctTypes.forEach((node, index) =>
      this.cache.typeAtLocation.set(node, types[index] ?? ABSENT),
    );
  }

  /** Batches getTypeAtLocation for exactly `nodes`, for an analysis that
   * knows the node list it is about to ask about (the declaration
   * projection's walk). The answers land in the memo the direct query reads,
   * so the analysis' own reads become hits. A node whose batch request
   * panicked keeps no answer, so its direct query throws again where it is
   * made — the batch never turns a throwing query into `any`. */
  prefetchTypeQueries(nodes: readonly Node[]): void {
    if (!NODE_BATCH_QUERIES) return;
    this.ensureActive();
    const missing = [...new Set(nodes)].filter((node) => !this.cache.typeAtLocation.has(node));
    this.resolveCallsFirst(missing);
    this.batchNodes(
      "getTypeAtLocations",
      missing,
      (chunk) => this.raw.getTypeAtLocation(chunk) as (Type | undefined)[],
      (node, type) => this.cache.typeAtLocation.set(node, type ?? ABSENT),
    );
  }

  private markManaged(roots: readonly Node[]): void {
    for (const root of roots) {
      const sf = getSourceFileOfNode(root);
      this.cache.managedTypes.add(sf);
      this.cache.managedSymbols.add(sf);
    }
  }

  private prefetchNodes(nodes: readonly Node[]): void {
    this.prefetchTypeNodes(nodes);
    this.prefetchSymbolNodes(nodes);
  }

  private prefetchTypes(sf: SourceFile): void {
    if (this.cache.prefetchedTypes.has(sf)) return;
    this.cache.prefetchedTypes.add(sf);
    this.prefetchTypeNodes(collectNodes([sf]));
  }

  private prefetchTypeNodes(allNodes: readonly Node[]): void {
    const nodes = allNodes.filter(
      (n) => TYPE_PREFETCH_KINDS.has(n.kind) && !this.cache.typeAtLocation.has(n),
    );
    this.resolveCallsFirst(nodes);
    const types = chunked(nodes, (chunk) => this.typesWithPanicFence(chunk));
    nodes.forEach((n, i) => this.cache.typeAtLocation.set(n, types[i] ?? ABSENT));
  }

  /** withPanicFence over the type sweep (observed panic: GetTypeAtLocation
   * over an unresolved npm import's clause — a server-side nil deref). */
  private typesWithPanicFence(chunk: readonly Node[]): (Type | undefined)[] {
    return withPanicFence(chunk, (c) => this.raw.getTypeAtLocation(c) as (Type | undefined)[]);
  }

  private prefetchSymbols(sf: SourceFile): void {
    if (this.cache.prefetchedSymbols.has(sf)) return;
    this.cache.prefetchedSymbols.add(sf);
    this.prefetchSymbolNodes(collectNodes([sf]));
  }

  private prefetchSymbolNodes(
    allNodes: readonly Node[],
    includePropertyAccess = false,
    prefetchSymbolTypes = true,
  ): void {
    const symbolNodes = allNodes.filter(
      (n) =>
        n.kind === SyntaxKind.Identifier ||
        (includePropertyAccess && n.kind === SyntaxKind.PropertyAccessExpression),
    );
    const nodes = symbolNodes.filter((n) => !this.cache.symbolAtLocation.has(n));
    // The same bisecting panic fence as the type sweep: tsgo panics on
    // SYMBOL queries too (observed: GetSymbolAtLocation over an
    // `import.defer(...)` callee — the sweep's batch must not turn one
    // poisonous node into a build crash).
    const symbols = chunked(nodes, (chunk) =>
      withPanicFence(chunk, (c) => this.raw.getSymbolAtLocation(c)),
    );
    nodes.forEach((n, i) => this.cache.symbolAtLocation.set(n, symbols[i] ?? ABSENT));
    if (!prefetchSymbolTypes) return;
    // The walk's companion query: types of the symbols the file mentions.
    // Include warm node answers too: a preceding symbol-only analysis may
    // have populated symbolAtLocation without fetching symbol types, and a
    // later reachable-body wave must still batch those missing types.
    const distinct: Ts7Symbol[] = [];
    const seen = new Set<Ts7Symbol>();
    for (const node of symbolNodes) {
      const symbol = this.cache.symbolAtLocation.get(node);
      if (symbol === undefined || symbol === ABSENT) continue;
      if (seen.has(symbol) || this.cache.typeOfSymbol.has(symbol)) continue;
      seen.add(symbol);
      distinct.push(symbol);
    }
    const symbolTypes = chunked(distinct, (chunk) =>
      withPanicFence(chunk, (c) => this.raw.getTypeOfSymbol(c)),
    );
    distinct.forEach((s, i) => this.cache.typeOfSymbol.set(s, symbolTypes[i] ?? ABSENT));
  }

  private autoPrefetch(node: Node, kind: "types" | "symbols"): void {
    if (this.options.autoPrefetch === false) return;
    const sf = getSourceFileOfNode(node);
    // A referenced declaration rarely needs the rest of its library's
    // metadata. Keep those queries direct; explicit whole-file prefetch
    // remains available to consumers that do need the complete surface.
    if (sf.isDeclarationFile) return;
    if (kind === "types") {
      if (!this.cache.managedTypes.has(sf)) this.prefetchTypes(sf);
    } else if (!this.cache.managedSymbols.has(sf)) {
      this.prefetchSymbols(sf);
    }
  }

  getTypeAtLocation(node: Node): Type {
    this.ensureActive();
    const cached = this.cache.typeAtLocation.get(node);
    if (cached !== undefined) return cached === ABSENT ? this.anyType() : cached;
    this.autoPrefetch(node, "types");
    const prefetched = this.cache.typeAtLocation.get(node);
    if (prefetched !== undefined) return prefetched === ABSENT ? this.anyType() : prefetched;
    this.resolveCallsFirst([node]);
    const type = this.raw.getTypeAtLocation(node);
    this.cache.typeAtLocation.set(node, type ?? ABSENT);
    return type ?? this.anyType();
  }

  /** While set, answers getSymbolAtLocation for a node the checker
   * resolves no symbol at. The lowering sets it while a refused JavaScript
   * statement lowers again with its reads typed by what their bindings
   * declare (Lowerer.bindingTypedRetry): the checker calls such a receiver
   * `any` and resolves no member on it, and the member the binding's type
   * declares is the one the code names. */
  unresolvedSymbol: ((node: Node) => Ts7Symbol | undefined) | null = null;

  getSymbolAtLocation(node: Node): Ts7Symbol | undefined {
    const symbol = this.symbolAtLocation(node);
    return symbol === undefined && this.unresolvedSymbol !== null
      ? this.unresolvedSymbol(node)
      : symbol;
  }

  private symbolAtLocation(node: Node): Ts7Symbol | undefined {
    this.ensureActive();
    const cached = this.cache.symbolAtLocation.get(node);
    if (cached !== undefined) return cached === ABSENT ? undefined : cached;
    this.autoPrefetch(node, "symbols");
    const prefetched = this.cache.symbolAtLocation.get(node);
    if (prefetched !== undefined) return prefetched === ABSENT ? undefined : prefetched;
    const symbol = this.raw.getSymbolAtLocation(node);
    this.cache.symbolAtLocation.set(node, symbol ?? ABSENT);
    return symbol;
  }

  getTypeOfSymbol(symbol: Ts7Symbol): Type {
    this.ensureActive();
    const cached = this.cache.typeOfSymbol.get(symbol);
    if (cached !== undefined) return cached === ABSENT ? this.anyType() : cached;
    // The direct (memo-miss) path wears the same panic fence as the
    // prefetch sweep: symbols the sweep never saw (members resolved from
    // other files' d.ts) can hit the identical server panics (observed:
    // GetTypeOfSymbol's TypeReference/TupleType conversion on the formatter idiom's
    // engine graph), and the fence's answer is the sweep's — undefined,
    // presented as `any`.
    const [type] = withPanicFence([symbol], (c) => this.raw.getTypeOfSymbol(c));
    this.cache.typeOfSymbol.set(symbol, type ?? ABSENT);
    return type ?? this.anyType();
  }

  /** A structural member walk consumes adjacent symbol types together.
   * Bound lookahead so an early refusal cannot query an entire wide shape.
   * Use the same panic isolation and memo as an individual field query. */
  prefetchMemberTypes(symbols: readonly Ts7Symbol[], start: number): void {
    this.ensureActive();
    const missing: Ts7Symbol[] = [];
    const end = Math.min(symbols.length, start + 32);
    for (let i = start; i < end; i++) {
      const symbol = symbols[i]!;
      if (!this.cache.typeOfSymbol.has(symbol)) missing.push(symbol);
    }
    if (missing.length === 0) return;
    const types = withPanicFence(missing, (chunk) => this.raw.getTypeOfSymbol(chunk));
    missing.forEach((symbol, i) => this.cache.typeOfSymbol.set(symbol, types[i] ?? ABSENT));
  }

  getAliasedSymbol(symbol: Ts7Symbol): Ts7Symbol {
    this.ensureActive();
    let aliased = this.cache.aliasedSymbol.get(symbol);
    if (aliased === undefined) {
      aliased = this.raw.getAliasedSymbol(symbol);
      this.cache.aliasedSymbol.set(symbol, aliased);
    }
    return aliased;
  }

  /** The symbol one declaration further along an alias chain (the export
   * an import names, the binding a local export passes on), or undefined
   * where the chain ends. getAliasedSymbol answers the chain's end. */
  getImmediateAliasedSymbol(symbol: Ts7Symbol): Ts7Symbol | undefined {
    this.ensureActive();
    const cached = this.cache.immediateAliasedSymbol.get(symbol);
    if (cached !== undefined) return cached === ABSENT ? undefined : cached;
    const next = this.raw.getImmediateAliasedSymbol(symbol);
    this.cache.immediateAliasedSymbol.set(symbol, next ?? ABSENT);
    return next;
  }

  /** A module symbol's exports, with the members of its `export *`
   * declarations resolved (a symbol's own export table lists only the
   * module's own declarations). */
  getExportsOfModule(symbol: Ts7Symbol): readonly Ts7Symbol[] {
    this.ensureActive();
    const cached = this.cache.exportsOfModule.get(symbol);
    if (cached !== undefined) return cached;
    const exports = this.raw.getExportsOfModule(symbol);
    this.cache.exportsOfModule.set(symbol, exports);
    return exports;
  }

  getDeclaredTypeOfSymbol(symbol: Ts7Symbol): Type {
    this.ensureActive();
    let type = this.cache.declaredTypeOfSymbol.get(symbol);
    if (type === undefined) {
      type = this.raw.getDeclaredTypeOfSymbol(symbol);
      this.cache.declaredTypeOfSymbol.set(symbol, type);
    }
    return type;
  }

  getContextualType(node: Node): Type | undefined {
    this.ensureActive();
    const cached = this.cache.contextualType.get(node);
    if (cached !== undefined) return cached === ABSENT ? undefined : cached;
    const type = this.raw.getContextualType(node as never);
    this.cache.contextualType.set(node, type ?? ABSENT);
    return type;
  }

  getTypeFromTypeNode(node: Node): Type {
    this.ensureActive();
    if (this.cache.typeFromTypeNode.has(node))
      return this.cache.typeFromTypeNode.get(node) ?? this.anyType();
    const type = this.raw.getTypeFromTypeNode(node as never);
    this.cache.typeFromTypeNode.set(node, type);
    return type ?? this.anyType();
  }

  getShorthandAssignmentValueSymbol(node: Node): Ts7Symbol | undefined {
    this.ensureActive();
    if (this.cache.shorthandValueSymbol.has(node)) return this.cache.shorthandValueSymbol.get(node);
    const symbol = this.raw.getShorthandAssignmentValueSymbol(node);
    this.cache.shorthandValueSymbol.set(node, symbol);
    return symbol;
  }

  getResolvedSignature(node: Node): Signature | undefined {
    this.ensureActive();
    const cached = this.cache.resolvedSignature.get(node);
    if (cached !== undefined) return cached === ABSENT ? undefined : cached;
    const signature = this.raw.getResolvedSignature(node);
    this.cache.resolvedSignature.set(node, signature ?? ABSENT);
    return signature;
  }

  getSignatureFromDeclaration(node: Node): Signature | undefined {
    this.ensureActive();
    if (this.cache.signatureFromDeclaration.has(node))
      return this.cache.signatureFromDeclaration.get(node);
    const signature = this.raw.getSignatureFromDeclaration(node);
    this.cache.signatureFromDeclaration.set(node, signature);
    return signature;
  }

  getReturnTypeOfSignature(signature: Signature): Type {
    this.ensureActive();
    const cached = this.cache.returnTypeOf.get(signature);
    if (cached !== undefined) return cached === ABSENT ? this.anyType() : cached;
    const type = this.raw.getReturnTypeOfSignature(signature);
    this.cache.returnTypeOf.set(signature, type ?? ABSENT);
    return type ?? this.anyType();
  }

  getTypePredicateOfSignature(signature: Signature): TypePredicate | undefined {
    this.ensureActive();
    if (this.cache.typePredicateOf.has(signature)) return this.cache.typePredicateOf.get(signature);
    const predicate = this.raw.getTypePredicateOfSignature(signature);
    this.cache.typePredicateOf.set(signature, predicate);
    return predicate;
  }

  /** 5.9.3 semantics, answered client-side wherever type.flags suffices:
   * string/number/bigint/boolean literals map to the intrinsic singletons
   * (one IPC ever per intrinsic); enum-ish and union types round-trip
   * (memoized); everything else is itself. */
  getBaseTypeOfLiteralType(type: Type): Type {
    this.ensureActive();
    const memo = this.cache.baseTypeOfLiteral.get(type);
    if (memo !== undefined) return memo;
    const flags = type.flags;
    let base: Type;
    if (flags & (TypeFlags.EnumLiteral | TypeFlags.Enum) || flags & TypeFlags.Union) {
      base = this.raw.getBaseTypeOfLiteralType(type) ?? type;
    } else if (flags & (TypeFlags.StringLiteral | TypeFlags.TemplateLiteral)) {
      base = this.getStringType();
    } else if (flags & TypeFlags.NumberLiteral) {
      base = this.getNumberType();
    } else if (flags & TypeFlags.BigIntLiteral) {
      base = this.intrinsic("bigint", () => this.raw.getBigIntType());
    } else if (flags & TypeFlags.BooleanLiteral) {
      base = this.getBooleanType();
    } else {
      base = type;
    }
    this.cache.baseTypeOfLiteral.set(type, base);
    return base;
  }

  private intrinsic(name: string, fetch: () => Type): Type {
    let type = this.cache.intrinsics.get(name);
    if (type === undefined) {
      type = fetch();
      this.cache.intrinsics.set(name, type);
    }
    return type;
  }

  /** 5.9.3's checker.getConstantValue, memoized per node. The one caller
   * (enum lowering) passes ENUM MEMBER declaration nodes only: 7 answers
   * the member's computed constant there for const and regular enums alike
   * (access-expression queries answer const enums only — same as 5.9.3 —
   * so the lowering resolves the member symbol and asks its declaration). */
  getConstantValue(node: Node): string | number | undefined {
    this.ensureActive();
    if (this.cache.constantValueOf.has(node)) return this.cache.constantValueOf.get(node);
    const value = this.raw.getConstantValue(node);
    this.cache.constantValueOf.set(node, value);
    return value;
  }

  getNonNullableType(type: Type): Type {
    this.ensureActive();
    if (this.cache.nonNullableType.has(type)) return this.cache.nonNullableType.get(type) ?? type;
    const result = this.raw.getNonNullableType(type);
    this.cache.nonNullableType.set(type, result);
    return result ?? type;
  }

  getPropertiesOfType(type: Type): readonly Ts7Symbol[] {
    this.ensureActive();
    let props = this.cache.propertiesOfType.get(type);
    if (props === undefined) {
      props = writesNoProperty(type) ? [] : this.raw.getPropertiesOfType(type);
      this.cache.propertiesOfType.set(type, props);
    }
    return props;
  }

  getBaseTypes(type: InterfaceType): readonly Type[] {
    this.ensureActive();
    let bases = this.cache.baseTypesOf.get(type);
    if (bases === undefined) {
      bases = this.raw.getBaseTypes(type);
      this.cache.baseTypesOf.set(type, bases);
    }
    return bases;
  }

  /** Distributed intersections retain their original flags in the client
   * even when conflicting discriminants reduce the type to never. Ask the
   * checker for that semantic answer instead of inspecting display text. */
  isNeverType(type: Type): boolean {
    this.ensureActive();
    if (type.flags & TypeFlags.Never) return true;
    if (!(type.flags & (TypeFlags.Intersection | TypeFlags.Union))) return false;
    let answer = this.cache.neverTypeAnswer.get(type);
    if (answer === undefined) {
      const never = this.intrinsic("never", () => this.raw.getNeverType());
      answer = this.raw.isTypeAssignableTo(type, never);
      this.cache.neverTypeAnswer.set(type, answer);
    }
    return answer;
  }

  isTypeAssignableTo(source: Type, target: Type): boolean {
    this.ensureActive();
    if (source === target) return true;
    let targets = this.cache.assignableTypes.get(source);
    if (targets === undefined) {
      targets = new Map<Type, boolean>();
      this.cache.assignableTypes.set(source, targets);
    }
    let answer = targets.get(target);
    if (answer === undefined) {
      answer = this.raw.isTypeAssignableTo(source, target);
      targets.set(target, answer);
    }
    return answer;
  }

  getIndexInfosOfType(type: Type): readonly IndexInfo[] {
    this.ensureActive();
    let infos = this.cache.indexInfosOfType.get(type);
    if (infos === undefined) {
      infos = writtenMembers(type)?.indexed === false ? [] : this.raw.getIndexInfosOfType(type);
      this.cache.indexInfosOfType.set(type, infos);
    }
    return infos;
  }

  getTypeArguments(type: TypeReference): readonly Type[] {
    this.ensureActive();
    let args = this.cache.typeArgumentsOf.get(type);
    if (args === undefined) {
      // 5.9.3 answered [] for a non-reference passed by cast (the lowering
      // leans on that — a concretely-declared interface takes the same
      // path as its generic @types twin); tsgo PANICS on it, so the
      // reference check happens client-side (free — objectFlags).
      args = (type as Type).isTypeReference() ? this.raw.getTypeArguments(type) : [];
      this.cache.typeArgumentsOf.set(type, args);
    }
    return args;
  }

  isArrayType(type: Type): boolean {
    this.ensureActive();
    // Arrays are object types. The raw checker agrees that primitive,
    // union/intersection, and type-parameter objects themselves are not
    // arrays (a narrowed array arm arrives as its object type), so avoid a
    // request for every visibly non-object type just as isTupleType does.
    // An array type is a reference to Array or ReadonlyArray, so an object
    // type that is not a reference is no array either.
    if (!type.isTypeReference()) return false;
    let answer = this.cache.arrayTypeAnswer.get(type);
    if (answer === undefined) {
      answer = this.raw.isArrayType(type);
      this.cache.arrayTypeAnswer.set(type, answer);
    }
    return answer;
  }

  /** 5.9.3's checker.isTupleType answers true for tuple SHAPES and for
   * REFERENCES to them (Pair<number>, a readonly [T, T] instantiation).
   * The client-side Type.isTupleType() answers for a reference, and a tuple
   * target itself does not qualify there, so references and non-object
   * types resolve locally and only object types that are not references
   * round-trip, memoized. */
  isTupleType(type: Type): boolean {
    this.ensureActive();
    if (type.isTupleType()) return true;
    if (!(type.flags & TypeFlags.Object)) return false;
    let answer = this.cache.tupleTypeAnswer.get(type);
    if (answer === undefined) {
      answer = this.raw.isTupleType(type);
      this.cache.tupleTypeAnswer.set(type, answer);
    }
    return answer;
  }

  isArrayLikeType(type: Type): boolean {
    this.ensureActive();
    let answer = this.cache.arrayLikeAnswer.get(type);
    if (answer === undefined) {
      // An array-like type has a length.
      const written = writtenMembers(type);
      answer =
        written !== undefined && !written.indexed && !written.names.has("length")
          ? false
          : this.raw.isArrayLikeType(type);
      this.cache.arrayLikeAnswer.set(type, answer);
    }
    return answer;
  }

  typeToString(type: Type, enclosingDeclaration?: Node, flags?: number): string {
    this.ensureActive();
    if (enclosingDeclaration === undefined && flags === undefined) {
      let text = this.cache.typeStringOf.get(type);
      if (text === undefined) {
        text = this.raw.typeToString(type);
        this.cache.typeStringOf.set(type, text);
      }
      return text;
    }
    return this.raw.typeToString(type, enclosingDeclaration, flags);
  }

  getTypeOfSymbolAtLocation(symbol: Ts7Symbol, location: Node): Type {
    this.ensureActive();
    // Two-key query with one census call site: no memo, straight through.
    return this.raw.getTypeOfSymbolAtLocation(symbol, location);
  }

  resolveName(
    name: string,
    meaning: SymbolFlags,
    location?: Node,
    excludeGlobals?: boolean,
  ): Ts7Symbol | undefined {
    this.ensureActive();
    return this.raw.resolveName(name, meaning, location, excludeGlobals);
  }

  /** The value `node` names where it is: resolveName of its text with SymbolFlags.Value and
   * SymbolFlags.ExportValue. */
  getResolvedSymbol(node: Identifier): Ts7Symbol | undefined {
    this.ensureActive();
    return this.raw.getResolvedSymbol(node);
  }

  getAnyType(): Type {
    this.ensureActive();
    return this.anyType();
  }

  getNeverType(): Type {
    this.ensureActive();
    return this.intrinsic("never", () => this.raw.getNeverType());
  }

  getBigIntType(): Type {
    this.ensureActive();
    return this.intrinsic("bigint", () => this.raw.getBigIntType());
  }

  getUnknownType(): Type {
    this.ensureActive();
    if (this.cache.unknownType === null) this.cache.unknownType = this.raw.getUnknownType();
    return this.cache.unknownType;
  }

  getStringType(): Type {
    this.ensureActive();
    return this.intrinsic("string", () => this.raw.getStringType());
  }

  getNumberType(): Type {
    this.ensureActive();
    return this.intrinsic("number", () => this.raw.getNumberType());
  }

  getBooleanType(): Type {
    this.ensureActive();
    return this.intrinsic("boolean", () => this.raw.getBooleanType());
  }

  /** 5.9.3's checker.getAwaitedType. A 7.0 server has no such method (the
   * census's one MISSING checker method), and the facade answers the same
   * way on both protocols, so it computes the answer client-side per the
   * survey: unwrap Promise/PromiseLike references through
   * their type argument, distributing over unions. The client cannot BUILD
   * union types, so a union whose arms unwrap to more than one distinct type
   * returns undefined (callers fall back to the input; the census's one call
   * site does exactly that) — a union like `T | PromiseLike<T>` collapses by
   * object identity to T, which is the pattern that call site exists for. */
  getAwaitedType(type: Type): Type | undefined {
    this.ensureActive();
    if (this.cache.awaitedTypeOf.has(type)) return this.cache.awaitedTypeOf.get(type);
    const awaited = this.computeAwaitedType(type, 0);
    this.cache.awaitedTypeOf.set(type, awaited);
    return awaited;
  }

  private computeAwaitedType(type: Type, depth: number): Type | undefined {
    if (depth > 8) return undefined; // matches 5.9.3's unwrap depth fence
    if (type.isUnionType()) {
      const arms = constituentTypes(type);
      const awaited = arms.map((arm) => this.computeAwaitedType(arm, depth + 1));
      if (awaited.some((arm) => arm === undefined)) return undefined;
      // No arm was a promise: awaiting the union is the union itself
      // (5.9.3 answers the input type — string | null stays string | null).
      if (awaited.every((arm, i) => arm === arms[i])) return type;
      const distinct: Type[] = [];
      const seen = new Set<Type>();
      for (const arm of awaited) {
        if (arm !== undefined && !seen.has(arm)) {
          seen.add(arm);
          distinct.push(arm);
        }
      }
      return distinct.length === 1 ? distinct[0] : undefined;
    }
    const unwrapped = this.promiseArgumentOf(type);
    if (unwrapped === null) return type;
    return this.computeAwaitedType(unwrapped, depth + 1);
  }

  /** The type argument of a Promise/PromiseLike reference, or null when the
   * type is not one. Global-ness is approximated by symbol name — scriptc
   * programs see the es2025 lib's Promise (the ambient world forces it). */
  private promiseArgumentOf(type: Type): Type | null {
    if (!type.isTypeReference()) return null;
    const name = symbolNameOf(type.getTarget()?.getSymbol());
    if (name !== "Promise" && name !== "PromiseLike") return null;
    const args = this.getTypeArguments(type);
    return args[0] ?? null;
  }
}
