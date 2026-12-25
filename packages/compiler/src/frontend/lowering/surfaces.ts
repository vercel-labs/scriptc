import { isWebStreamMemberInJavaScript } from "./builtins/web-streams-dyn.js";
import { isLoweredConsoleMember } from "./builtins/console.js";
import { isRebindableRequireDecl } from "./rebindable-requires.js";
import { tryLowerExpression } from "./expressions/try-lower-expression.js";
import * as ts from "../ts7/adapter.js";
import { withoutParentheses, withoutParenthesesTypeWrappers } from "../outer-expressions.js";
import type { Lowerer } from "./lowerer.js";
import { staticCondition, staticallySelected } from "./static-typeof.js";
import { UNSUPPORTED } from "../../diagnostics/diagnostic.js";
import {
  BOOL,
  BYTES_U8,
  CHILD_T,
  CRYPTOHASH_T,
  CRYPTOHMAC_T,
  DIR_T,
  DYN,
  F64,
  FILEHANDLE_T,
  type IrExpr,
  type IrLibFn,
  type IrStrIntrinsicMethod,
  type IrType,
  SPAWNRES_T,
  STATS_T,
  STRING,
  URL_T,
  VOID,
  arrayOf,
} from "../../ir/ir.js";
import { isJsSourceFile, isNodeTypesPath, requireSpecOf } from "../program.js";
import { ZLIB_CONSTANTS } from "./zlib-constants.js";
import { NODE_BUILTIN_MODULES_V24, V8_MEMBER_REASON } from "../builtin-modules.js";
import { globalObjectMember } from "./global-object-names.js";
import { bindingNeverReassigned } from "../binding-writes.js";

/** zlib stream instances: runtime Transform streams (scr_zlib_stream.c). */
const ZLIB_STREAM: IrType = { kind: "object", className: "%Transform" };

/** Statement-level constructs rejected wholesale, keyed by syntax kind. */
export const UNSUPPORTED_STMT: Partial<
  Record<ts.SyntaxKind, { code: keyof typeof UNSUPPORTED; feature?: string }>
> = {
  // DoStatement / SwitchStatement are supported; handled in lowerStmt.
  // ForOfStatement is supported (arrays); handled in lowerStmt.
  // ThrowStatement / TryStatement are supported (exceptions); handled in
  // lowerStmt (catch bindings and jumps crossing a finally stay rejected).
  // ForInStatement is supported (records/index-signature shapes via the
  // Object.keys walk, arrays via index strings, globalThis empty) —
  // handled in lowerStmt via lowerForIn; tuple/class/other receivers keep
  // named SC1052 fences there.
  // LabeledStatement is supported (labels on loops/switches directly, a
  // labeled block wrapper for everything else) — handled in lowerStmt via
  // lowerLabeled; what remains fenced is labeled jumps naming a loop whose
  // lowering is a label-free desugar (SC1050 at the jump site).
  // EnumDeclaration is supported (constant members fold; computed members
  // fence) — handled in lowerStmt via lower-enums.ts.
  [ts.SyntaxKind.ModuleDeclaration]: { code: "SC1090", feature: "namespaces" },
  [ts.SyntaxKind.DebuggerStatement]: { code: "SC1090", feature: "debugger statements" },
  // `with` blocks rewrite identifier resolution at runtime — statically
  // uncompilable by design, and already an error in strict-mode JS.
  [ts.SyntaxKind.WithStatement]: {
    code: "SC1090",
    feature:
      "'with' statements (runtime scope injection has no static resolution — bind the object to a variable and read members through it)",
  },
};

export const UNSUPPORTED_EXPR: Partial<
  Record<ts.SyntaxKind, { code: keyof typeof UNSUPPORTED; feature?: string }>
> = {
  // ArrowFunction / FunctionExpression are supported (closures); handled in
  // lowerExpr before this table.
  [ts.SyntaxKind.ClassExpression]: { code: "SC1020" },
  // ObjectLiteralExpression is supported (records); handled in lowerExpr.
  // ArrayLiteralExpression / ElementAccessExpression are supported (arrays);
  // handled in lowerExpr.
  // PropertyAccessExpression rejections are per-site in lowerExpr (the
  // receiver lowers first — its blocker wins — and the residue names the
  // property and receiver type; never a generic "property access").
  // NewExpression / ThisKeyword are supported (classes); handled in lowerExpr.
  // YieldExpression is supported (generators); handled in lowerExpr via
  // lowerYield (value-position yield* and non-generator contexts keep
  // their SC1071 fences there).
  // TaggedTemplateExpression is supported (an interned per-site strings
  // object + an ordinary call); handled in lowerExpr via lowerTaggedTemplate.
  [ts.SyntaxKind.TypeOfExpression]: { code: "SC1090", feature: "typeof expressions" },
  [ts.SyntaxKind.DeleteExpression]: { code: "SC1090", feature: "delete expressions" },
  // RegularExpressionLiteral is supported (regex); handled in lowerExpr.
  [ts.SyntaxKind.SpreadElement]: { code: "SC1090", feature: "spread arguments" },
  // PostfixUnaryExpression is supported (expression-position ++/-- over
  // f64 locals/globals — lowerIncDec); field/element receivers fence there.
};

/** The narrow-first hint every union fence shares — how to get from a
 * union-typed value to the single arm the static compiler can use. One
 * string so the fences speak with one voice (and match SC2003's hint). */
export const NARROW_FIRST =
  "narrow first: check a discriminant field, or compare with '!== undefined'/'!== null' for unit arms";

/* ── the options-record stance ───────────────────────────────────────────
 * Node's object-options rule: an options record's unknown keys are simply
 * IGNORED — the runtime reads the keys it documents and never validates
 * the rest, so `http.request({ port, wibble: 1 })` runs identically to the
 * wibble-free call. Rejecting a real Node program's option keys with a
 * generic excess-property error is therefore itself a divergence, so the
 * RECORD-shaped options parameters of the fallback surface carry an
 * `[option: string]: unknown` index signature (every key typechecks) and
 * each option WALK splits per key instead:
 *   - lowered keys take their lowering (bad VALUE shapes keep their
 *     per-key fences);
 *   - keys Node DOCUMENTS for the API but this compiler cannot honor
 *     fence BY NAME at the use site — an option that changes
 *     Node-observable behavior must work or fence instead of dropping;
 *   - undocumented keys DROP exactly as Node drops them, provided the
 *     value expression is side-effect-free (an effectful initializer
 *     fences: Node would have evaluated it, so skipping it would be
 *     observable). A bare `__proto__: value` assignment with an
 *     object-capable value is not droppable: it may change the record's
 *     prototype, and Node may read documented options inherited from it.
 * fenceOrDropOptionKey is that split's tail — option walks call it for
 * every key outside their lowered set. */

/** True iff evaluating the option value can have no observable effect —
 * the drop-safety test of the options-record stance. Literals, identifier
 * reads (shorthand included), closures (created, never called — the key
 * is unknown, so nothing can reach it), prefix +/-/! over these, and
 * object/array literals of these all qualify; anything with a call,
 * a property read (getters), or an assignment does not. */
export function sideEffectFreeOptionValue(node: ts.Expression): boolean {
  let e = node;
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isTypeAssertion(e))
    e = e.expression;
  if (ts.isIdentifier(e)) return true; // includes `undefined`
  if (ts.isStringLiteralLike(e) || ts.isNumericLiteral(e) || ts.isBigIntLiteral(e)) return true;
  if (
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword
  )
    return true;
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return true;
  if (
    ts.isPrefixUnaryExpression(e) &&
    (e.operator === ts.SyntaxKind.MinusToken ||
      e.operator === ts.SyntaxKind.PlusToken ||
      e.operator === ts.SyntaxKind.ExclamationToken)
  ) {
    return sideEffectFreeOptionValue(e.operand);
  }
  if (ts.isObjectLiteralExpression(e)) {
    return e.properties.nodes.every(
      (p) =>
        ts.isShorthandPropertyAssignment(p) ||
        (ts.isPropertyAssignment(p) &&
          !ts.isComputedPropertyName(p.name) &&
          sideEffectFreeOptionValue(p.initializer)),
    );
  }
  if (ts.isArrayLiteralExpression(e)) {
    return e.elements.nodes.every((el) => !ts.isSpreadElement(el) && sideEffectFreeOptionValue(el));
  }
  return false;
}

/** True when an object-literal `__proto__: value` entry is provably a
 * no-op. The special prototype setter accepts only objects or null; every
 * primitive value is ignored. Unknown/object-capable types stay fenced. */
function primitiveProtoValueIsIgnored(lowerer: Lowerer, node: ts.Expression): boolean {
  const primitive =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.BigIntLike |
    ts.TypeFlags.ESSymbolLike |
    ts.TypeFlags.EnumLike |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Void |
    ts.TypeFlags.Never;
  const t = lowerer.typeOf(node);
  const parts = t.isUnionType() ? ts.constituentTypes(t) : [t];
  return parts.every((p) => (p.flags & primitive) !== 0);
}

/** The stance's tail: `key` is outside the walk's lowered set. Documented
 * keys of the API fence by name (pointed per-key hints first, the walk's
 * supported-options hint otherwise); undocumented keys drop like Node
 * drops them when the value is side-effect-free, and fence when it is
 * not. `prop` is the property entry (assignment or shorthand) for spans. */
export function fenceOrDropOptionKey(
  lowerer: Lowerer,
  prop: ts.ObjectLiteralElementLike,
  key: string,
  api: string,
  documented: ReadonlySet<string>,
  supportedHint: string,
  pointedHints?: Record<string, string | undefined>,
): void {
  if (documented.has(key)) {
    lowerer.noLowering(`${api} option '${key}'`, prop, pointedHints?.[key] ?? supportedHint);
  }
  if (
    key === "__proto__" &&
    ts.isPropertyAssignment(prop) &&
    !ts.isComputedPropertyName(prop.name) &&
    !primitiveProtoValueIsIgnored(lowerer, prop.initializer)
  ) {
    lowerer.noLowering(
      `${api} option '__proto__'`,
      prop,
      "a bare __proto__: value entry changes the options object's prototype, so inherited options cannot be lowered",
    );
  }
  const value = ts.isPropertyAssignment(prop) ? prop.initializer : null;
  if (value !== null && !sideEffectFreeOptionValue(value)) {
    lowerer.noLowering(
      `the undocumented ${api} option '${key}' with an effectful value`,
      prop,
      "Node ignores undocumented option keys and so does this compiler, but Node still evaluates the value — hoist it (const v = ...) or drop the entry",
    );
  }
  // Dropped: Node's own ignore, byte-exact.
}

/** Array.prototype methods whose first argument is a callback they call
 * with the elements. */
export const ARRAY_CALLBACK_METHODS: ReadonlySet<string> = new Set([
  "map",
  "filter",
  "forEach",
  "some",
  "every",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flatMap",
]);

/** http.request/http.get's documented option keys (Node v24 — the
 * `http.request(options)` and `net.socket.connect` tables); everything
 * else on a client options literal is undocumented and drops. */
export const HTTP_CLIENT_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  "agent",
  "auth",
  "createConnection",
  "defaultPort",
  "family",
  "headers",
  "hints",
  "host",
  "hostname",
  "httpValidation",
  "insecureHTTPParser",
  "joinDuplicateHeaders",
  "localAddress",
  "localPort",
  "lookup",
  "maxHeaderSize",
  "method",
  "path",
  "port",
  "protocol",
  "setDefaultHeaders",
  "setHost",
  "signal",
  "socketPath",
  "timeout",
  "uniqueHeaders",
]);

/** http.createServer / http.Server's documented option keys (Node v24 —
 * http.createServer options + the net.Server knobs it forwards). The
 * lowered set is requireHostHeader/joinDuplicateHeaders plus
 * keepAliveTimeoutBuffer storage; the rest fence by name here, and
 * unknown keys drop like Node drops them. */
export const HTTP_SERVER_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  "IncomingMessage",
  "ServerResponse",
  "allowHalfOpen",
  "connectionsCheckingInterval",
  "headersTimeout",
  "highWaterMark",
  "httpValidation",
  "insecureHTTPParser",
  "joinDuplicateHeaders",
  "keepAlive",
  "keepAliveInitialDelay",
  "keepAliveTimeout",
  "keepAliveTimeoutBuffer",
  "maxHeaderSize",
  "noDelay",
  "pauseOnConnect",
  "rejectNonStandardBodyWrites",
  "requestTimeout",
  "requireHostHeader",
  "uniqueHeaders",
]);

/** new http.Agent(options)'s documented keys (Node v24 — the Agent
 * constructor table plus the socket.connect() options it forwards into
 * each dial). The lowered set is keepAlive/keepAliveMsecs/maxSockets/
 * maxFreeSockets/timeout/port/scheduling; the rest fence by name and
 * unknown keys drop like Node. */
export const AGENT_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  "family",
  "hints",
  "host",
  "keepAliveInitialDelay",
  "localAddress",
  "localPort",
  "lookup",
  "maxTotalSockets",
  "noDelay",
  "path",
]);

/** new https.Agent(options) also takes tls.connect's client-side options,
 * which Node merges into every request made through the agent. None lower
 * yet, so each fences by name. */
export const HTTPS_AGENT_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  ...AGENT_DOCUMENTED_OPTIONS,
  "ca",
  "cert",
  "ciphers",
  "crl",
  "ecdhCurve",
  "key",
  "maxCachedSessions",
  "maxVersion",
  "minVersion",
  "passphrase",
  "pfx",
  "rejectUnauthorized",
  "secureOptions",
  "secureProtocol",
  "servername",
  "sessionIdContext",
]);

/** https.request adds tls.connect's client-side TLS knobs. */
export const HTTPS_CLIENT_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  ...HTTP_CLIENT_DOCUMENTED_OPTIONS,
  "ca",
  "cert",
  "certificateCompression",
  "checkServerIdentity",
  "ciphers",
  "clientCertEngine",
  "crl",
  "dhparam",
  "ecdhCurve",
  "highWaterMark",
  "honorCipherOrder",
  "key",
  "maxVersion",
  "minVersion",
  "passphrase",
  "pfx",
  "privateKeyEngine",
  "privateKeyIdentifier",
  "rejectUnauthorized",
  "secureOptions",
  "secureProtocol",
  "servername",
  "session",
  "sessionIdContext",
  "sessionTimeout",
  "sigalgs",
  "ticketKeys",
]);

/** tls.createServer / tls.createSecureContext / https.createServer /
 * http2.createSecureServer's documented TLS-side option keys (Node v24 —
 * tls.createSecureContext + tls.createServer + net.createServer). */
export const TLS_SERVER_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  "ALPNProtocols",
  "ALPNCallback",
  "SNICallback",
  "allowHalfOpen",
  "ca",
  "cert",
  "certificateCompression",
  "ciphers",
  "clientCertEngine",
  "crl",
  "dhparam",
  "ecdhCurve",
  "enableTrace",
  "handshakeTimeout",
  "highWaterMark",
  "honorCipherOrder",
  "keepAlive",
  "keepAliveInitialDelay",
  "key",
  "maxVersion",
  "minVersion",
  "noDelay",
  "passphrase",
  "pauseOnConnect",
  "pfx",
  "privateKeyEngine",
  "privateKeyIdentifier",
  "pskCallback",
  "pskIdentityHint",
  "rejectUnauthorized",
  "requestCert",
  "requestOCSP",
  "secureContext",
  "secureOptions",
  "secureProtocol",
  "sessionIdContext",
  "sessionTimeout",
  "sigalgs",
  "ticketKeys",
]);

/** http2.createSecureServer's documented keys: the h2 knobs on top of the
 * TLS server set. */
export const HTTP2_SECURE_SERVER_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  ...TLS_SERVER_DOCUMENTED_OPTIONS,
  "allowHTTP1",
  "maxDeflateDynamicTableSize",
  "maxSettings",
  "maxSessionMemory",
  "maxHeaderListPairs",
  "maxOutstandingPings",
  "maxSendHeaderBlockLength",
  "origins",
  "paddingStrategy",
  "peerMaxConcurrentStreams",
  "remoteCustomSettings",
  "selectPadding",
  "settings",
  "streamResetBurst",
  "streamResetRate",
  "unknownProtocolTimeout",
]);

/** fs.watch's documented option keys. */
export const FS_WATCH_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  "persistent",
  "recursive",
  "encoding",
  "signal",
]);

/** fs.watchFile's documented option keys. */
export const FS_WATCH_FILE_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  "interval",
  "persistent",
  "bigint",
]);

/** fsPromises.watch's documented option keys (@types/node's WatchOptions). */
export const FS_WATCH_PROMISES_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  "encoding",
  "persistent",
  "recursive",
  "signal",
  "ignore",
  "maxQueue",
  "overflow",
]);

/** Why each documented fsPromises.watch option this surface cannot model
 * fences by name. */
export const FS_WATCH_PROMISES_OPTION_HINTS: Record<string, string | undefined> = {
  recursive:
    "recursive: true watches with Node's non-native recursive walker, which has no lowering",
  signal: "options.signal (an AbortSignal ending the iteration) has no lowering",
  ignore: "options.ignore (a matcher over entry names) has no lowering",
};

/** fs.readdirSync's documented option keys. */
export const FS_READDIR_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  "encoding",
  "withFileTypes",
  "recursive",
]);

/** fs.writeFileSync's documented option keys. */
export const FS_WRITE_FILE_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  "encoding",
  "mode",
  "flag",
  "flush",
  "signal",
]);

/** dns.lookup's documented option keys. */
export const DNS_LOOKUP_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  "family",
  "hints",
  "all",
  "order",
  "verbatim",
]);

/** querystring.parse's documented option keys (Node v24). */
export const QS_PARSE_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  "maxKeys",
  "decodeURIComponent",
]);

/** querystring.stringify's documented option keys (Node v24). */
export const QS_STRINGIFY_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set(["encodeURIComponent"]);

/** readline.createInterface's documented option keys. */
export const READLINE_DOCUMENTED_OPTIONS: ReadonlySet<string> = new Set([
  "input",
  "output",
  "completer",
  "terminal",
  "history",
  "historySize",
  "removeHistoryDuplicates",
  "prompt",
  "crlfDelay",
  "escapeCodeTimeout",
  "tabSize",
  "signal",
]);

/** The lowered Array<T> method surface. Like STR_METHODS, membership is
 * only half the check — the resolved symbol must be declared by the
 * standard library (isStdlibMember); lib-declared array methods outside
 * this set hit the SC2020 fence. */
export const ARRAY_METHODS = new Set([
  "push",
  "unshift",
  "pop",
  "reverse",
  "fill",
  "copyWithin",
  "concat",
  "map",
  "filter",
  "forEach",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "some",
  "every",
  "at",
  "flatMap",
  "flat",
  "reduce",
  "reduceRight",
  "indexOf",
  "lastIndexOf",
  "includes",
  "join",
  "slice",
  "toReversed",
  "toSpliced",
  "toSorted",
  "with",
]);

/** The lowered Map<K, V> method surface. Like ARRAY_METHODS, membership is
 * only half the check — the resolved symbol must be declared by the
 * standard library (isStdlibMember). `size` is a property, handled in
 * property-access position. */
export const COLLECTION_ITERATOR_METHODS = new Set(["keys", "values", "entries"]);

export const MAP_METHODS = new Set([
  "get",
  "set",
  "has",
  "delete",
  "clear",
  "forEach",
  ...COLLECTION_ITERATOR_METHODS,
]);

/** The lowered Set<T> method surface — Map's minus get/set plus add.
 * `size` is a property, handled in property-access position. */
export const SET_METHODS = new Set([
  "add",
  "has",
  "delete",
  "clear",
  "forEach",
  ...COLLECTION_ITERATOR_METHODS,
]);

/** The ES2025 Set composition surface (union/intersection/…): desugared
 * to interned helper loops over the set iteration primitives — no user
 * code runs mid-loop, so the walks need no enter/exit bracketing. The
 * lib accepts any ReadonlySetLike argument; only a real Set or Map lowers
 * (the argument's has/size/keys must be the builtins for the desugar to BE
 * the spec's algorithm). */
export const SET_COMBINE_METHODS = new Set([
  "union",
  "intersection",
  "difference",
  "symmetricDifference",
  "isSubsetOf",
  "isSupersetOf",
  "isDisjointFrom",
]);

/** The keyed-collection classes whose `prototype` reads, members and
 * constructors have a checked-dynamic form (scr_dyn_collections.c). */
export const DYN_COLLECTION_CLASSES = ["Set", "Map", "WeakMap", "WeakSet"] as const;

export type DynCollectionClass = (typeof DYN_COLLECTION_CLASSES)[number];

export type CompoundOp = "+" | "-" | "*" | "/" | "%" | "**" | "&" | "|" | "^" | "<<" | ">>" | ">>>";

export const COMPOUND_ASSIGN_OPS: Partial<Record<ts.SyntaxKind, CompoundOp>> = {
  [ts.SyntaxKind.PlusEqualsToken]: "+",
  [ts.SyntaxKind.MinusEqualsToken]: "-",
  [ts.SyntaxKind.AsteriskEqualsToken]: "*",
  [ts.SyntaxKind.SlashEqualsToken]: "/",
  [ts.SyntaxKind.AmpersandEqualsToken]: "&",
  [ts.SyntaxKind.BarEqualsToken]: "|",
  [ts.SyntaxKind.CaretEqualsToken]: "^",
  [ts.SyntaxKind.LessThanLessThanEqualsToken]: "<<",
  [ts.SyntaxKind.GreaterThanGreaterThanEqualsToken]: ">>",
  [ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken]: ">>>",
  [ts.SyntaxKind.PercentEqualsToken]: "%",
  [ts.SyntaxKind.AsteriskAsteriskEqualsToken]: "**",
};

/** String methods lowered to `strIntrinsic` (`.length` is handled in
 * property-access position). Membership here is only half the check: the
 * resolved symbol must also be declared by the standard library (see
 * isStdlibMember), so a user-declared `slice` on some other type can never
 * smuggle itself in by name. `minArgs`/`maxArgs` pin the LOWERED call
 * forms: the lib declares wider signatures (optional position/fromIndex
 * parameters) that typecheck but have no lowering — those forms are fenced
 * per site instead of dropping arguments without a diagnostic. */
export const STR_METHODS: Record<
  string,
  { method: IrStrIntrinsicMethod; result: IrType; minArgs: number; maxArgs: number }
> = {
  charCodeAt: { method: "charCodeAt", result: F64, minArgs: 0, maxArgs: 1 },
  charAt: { method: "charAt", result: STRING, minArgs: 0, maxArgs: 1 },
  indexOf: { method: "indexOf", result: F64, minArgs: 0, maxArgs: 2 },
  // includes with a position argument is indexOf's clamp exactly (the
  // spec routes both through StringIndexOf) — the emitter composes
  // scr_str_index_of(...) != -1 for the two-argument form.
  includes: { method: "includes", result: BOOL, minArgs: 0, maxArgs: 2 },
  startsWith: { method: "startsWith", result: BOOL, minArgs: 0, maxArgs: 2 },
  endsWith: { method: "endsWith", result: BOOL, minArgs: 0, maxArgs: 2 },
  slice: { method: "slice", result: STRING, minArgs: 0, maxArgs: 2 },
  // substring: slice's clamp-and-swap sibling (negatives clamp to 0
  // instead of counting from the end; start > end swaps).
  substring: { method: "substring", result: STRING, minArgs: 0, maxArgs: 2 },
  repeat: { method: "repeat", result: STRING, minArgs: 1, maxArgs: 1 },
  trim: { method: "trim", result: STRING, minArgs: 0, maxArgs: 0 },
  trimStart: { method: "trimStart", result: STRING, minArgs: 0, maxArgs: 0 },
  trimEnd: { method: "trimEnd", result: STRING, minArgs: 0, maxArgs: 0 },
  // The Annex B aliases (lib.es2019 declares them as trimStart/trimEnd's
  // deprecated twins — same behavior, per spec).
  trimLeft: { method: "trimStart", result: STRING, minArgs: 0, maxArgs: 0 },
  trimRight: { method: "trimEnd", result: STRING, minArgs: 0, maxArgs: 0 },
  // The STRING-separator split (regex separators lower earlier as a
  // regexIntrinsic). The optional limit is completed to 2^32-1 by the
  // lowering so the IR/runtime always see the spec's effective value.
  // Empty separator splits per UTF-16 code unit —
  // astral halves become lone surrogates.
  split: { method: "split", result: arrayOf(STRING), minArgs: 0, maxArgs: 2 },
  // Padding completes omitted lengths and fill strings in its lowering.
  padStart: { method: "padStart", result: STRING, minArgs: 0, maxArgs: 2 },
  padEnd: { method: "padEnd", result: STRING, minArgs: 0, maxArgs: 2 },
  // Unicode case conversion shares the libregexp/libunicode link inputs.
  toLowerCase: { method: "toLowerCase", result: STRING, minArgs: 0, maxArgs: 0 },
  toUpperCase: { method: "toUpperCase", result: STRING, minArgs: 0, maxArgs: 0 },
  normalize: { method: "normalize", result: STRING, minArgs: 0, maxArgs: 1 },
  // The ES2024 well-formedness pair: whether the string holds a lone
  // surrogate, and the copy with each one replaced by U+FFFD.
  isWellFormed: { method: "isWellFormed", result: BOOL, minArgs: 0, maxArgs: 0 },
  toWellFormed: { method: "toWellFormed", result: STRING, minArgs: 0, maxArgs: 0 },
};

/** String index reads return an undefined arm and compose the existing UTF-16 intrinsics. */
export const STRING_INDEX_METHODS = new Set(["at", "codePointAt"]);

/** String-pattern replacement composes native search, slice, and callback operations. */
export const STRING_REPLACE_METHODS = new Set(["replace", "replaceAll"]);

export interface StdlibFnEntry {
  args: IrType[];
  ret: IrType;
}

const ISL_N1: StdlibFnEntry = { args: [F64], ret: F64 };

const ISL_N2: StdlibFnEntry = { args: [F64, F64], ret: F64 };

export const boundaryIntoIslandMsg = (typeName: string): string =>
  `passing a value of type '${typeName}' into dynamically-executed ('any'-typed) code ` +
  `(only numbers, strings, booleans, typed arrays, URLs, undefined/null-armed unions, ` +
  `and JSON-safe records/arrays/unions can cross the boundary)`;

export const boundaryOutOfIslandMsg = (typeName: string): string =>
  `using an 'any' value where '${typeName}' is expected ` +
  `(an 'any' value can only exit to numbers, strings, booleans, JSON-safe records/arrays/unions, ` +
  `and 'T | undefined' over those)`;

export const STDLIB_SURFACE = {
  math: {
    // The static table below handles these methods at its admitted arities.
    fns: {
      abs: ISL_N1,
      acos: ISL_N1,
      asin: ISL_N1,
      atan: ISL_N1,
      atan2: ISL_N2,
      acosh: ISL_N1,
      asinh: ISL_N1,
      atanh: ISL_N1,
      cbrt: ISL_N1,
      ceil: ISL_N1,
      clz32: ISL_N1,
      cos: ISL_N1,
      cosh: ISL_N1,
      exp: ISL_N1,
      expm1: ISL_N1,
      f16round: ISL_N1,
      fround: ISL_N1,
      hypot: ISL_N2,
      imul: ISL_N2,
      log: ISL_N1,
      log1p: ISL_N1,
      log2: ISL_N1,
      log10: ISL_N1,
      pow: ISL_N2,
      round: ISL_N1,
      sign: ISL_N1,
      sin: ISL_N1,
      sinh: ISL_N1,
      sqrt: ISL_N1,
      tan: ISL_N1,
      tanh: ISL_N1,
      trunc: ISL_N1,
    } as Record<string, StdlibFnEntry | undefined>,

    props: {} as Record<string, IrType | undefined>,
  },
  /** Methods on `number` receivers. The receiver marshals by value; the
   * engine auto-boxes primitives on method calls, so `this` binds the
   * number exactly as in JS. toString takes an EXPLICIT radix (radix-free
   * conversion is the static template-literal path). */
  number: {
    toFixed: { args: [F64], ret: STRING },
    toPrecision: { args: [F64], ret: STRING },
    toString: { args: [F64], ret: STRING },
  } as Record<string, StdlibFnEntry | undefined>,
  /** Methods on `string` receivers beyond the static strIntrinsic set
   * (split/pad/trimStart/trimEnd moved to STR_METHODS — static now).
   * replace/replaceAll take STRING patterns (no regex is declared). `at`
   * returns `string`: out of range, the engine yields undefined and the
   * validated exit refuses it with a catchable TypeError (the documented
   * divergence from `string | undefined`). */
  string: {
    replace: { args: [STRING, STRING], ret: STRING },
    replaceAll: { args: [STRING, STRING], ret: STRING },
    at: { args: [F64], ret: STRING },
  } as Record<string, StdlibFnEntry | undefined>,

  globals: {
    parseFloat: { args: [STRING], ret: F64 },
    isFinite: { args: [F64], ret: BOOL },
  } as Record<string, StdlibFnEntry | undefined>,
};

export const STATIC_MATH_PROPS: Record<string, number | undefined> = {
  E: 2.718281828459045,
  LN10: 2.302585092994046,
  LN2: 0.6931471805599453,
  LOG10E: 0.4342944819032518,
  LOG2E: 1.4426950408889634,
  PI: 3.141592653589793,
  SQRT1_2: 0.7071067811865476,
  SQRT2: 1.4142135623730951,
};

export const STATIC_MATH_FNS: Record<string, { fn: IrLibFn; arity: number } | undefined> = {
  floor: { fn: "math.floor", arity: 1 },
  abs: { fn: "math.abs", arity: 1 },
  round: { fn: "math.round", arity: 1 },
  // trunc/ceil joined the static table with ask 4: they are the
  // integer-boundary inference's wholeness-discharge operators (C
  // trunc()/ceil() ARE the JS operations, like floor).
  trunc: { fn: "math.trunc", arity: 1 },
  ceil: { fn: "math.ceil", arity: 1 },
  min: { fn: "math.min", arity: 2 },
  max: { fn: "math.max", arity: 2 },
  random: { fn: "math.random", arity: 0 },
  sin: { fn: "math.sin", arity: 1 },
  sinh: { fn: "math.sinh", arity: 1 },
  cos: { fn: "math.cos", arity: 1 },
  cosh: { fn: "math.cosh", arity: 1 },
  tan: { fn: "math.tan", arity: 1 },
  tanh: { fn: "math.tanh", arity: 1 },
  asin: { fn: "math.asin", arity: 1 },
  asinh: { fn: "math.asinh", arity: 1 },
  acos: { fn: "math.acos", arity: 1 },
  acosh: { fn: "math.acosh", arity: 1 },
  atan: { fn: "math.atan", arity: 1 },
  atanh: { fn: "math.atanh", arity: 1 },
  cbrt: { fn: "math.cbrt", arity: 1 },
  clz32: { fn: "math.clz32", arity: 1 },
  sign: { fn: "math.sign", arity: 1 },
  exp: { fn: "math.exp", arity: 1 },
  expm1: { fn: "math.expm1", arity: 1 },
  f16round: { fn: "math.f16round", arity: 1 },
  fround: { fn: "math.fround", arity: 1 },
  sqrt: { fn: "math.sqrt", arity: 1 },
  log: { fn: "math.log", arity: 1 },
  log1p: { fn: "math.log1p", arity: 1 },
  log2: { fn: "math.log2", arity: 1 },
  log10: { fn: "math.log10", arity: 1 },
  atan2: { fn: "math.atan2", arity: 2 },
  pow: { fn: "math.pow", arity: 2 },
  imul: { fn: "math.imul", arity: 2 },
  hypot: { fn: "math.hypotArr", arity: 2 },
};

/** Number prototype methods with dedicated STATIC lowering paths. The
 * libCall spellings are also the compiled-graph witnesses used by library
 * fences, while the arity range is the surface manifest's support claim. */
export const STATIC_NUMBER_METHODS: Record<
  string,
  { fns: readonly IrLibFn[]; minArgs: number; maxArgs: number } | undefined
> = {
  toFixed: { fns: ["num.toFixed0", "num.toFixed"], minArgs: 0, maxArgs: 1 },
  toPrecision: { fns: ["num.toPrecision"], minArgs: 0, maxArgs: 1 },
};

/** One lowerable builtin-module FUNCTION: `fn`'s libCall with `params`
 * completed exactly. `variadicPack` marks Node's rest-parameter functions
 * (path.join/resolve): every argument lowers as a string and the frontend
 * packs them into ONE string[] array-literal argument, so the C ABI stays
 * fixed-arity. `defaults` completes omitted TRAILING arguments with string
 * literals (path.basename's suffix → "", a Node no-op). */
export interface BuiltinModuleFn {
  fn: IrLibFn;
  params: IrType[];
  result: IrType;
  variadicPack?: boolean;
  defaults?: string[];
  /** The source-level function-value signature. Each admitted entry
   * materializes as an interned zero-capture adapter over the fixed runtime
   * libCall ABI. Optional parameters name the scalar or checked-undefined default selected for
   * omission or explicit undefined; rest parameters pack into one typed
   * array slot. Entries with call-site-specific validation remain absent. */
  valueParams?: BuiltinValueParam[];
  /** The libCall a function value's adapter makes when it differs from the
   * direct-call row's `fn` (a direct call picks an arity-specific entry
   * point; the value accepts every arity through one). */
  valueFn?: IrLibFn;
  /** The function value's `length` when it is not the count of its
   * required value parameters (`Math.max`'s 2 over its rest pack). */
  valueLength?: number;
  /** The order Node validates named value parameters in, when it is not
   * the parameter order (basename checks its suffix first). */
  valueOrder?: readonly number[];
  /** The runtime entry point an untyped caller's adapter calls with every
   * argument as given, when it validates them itself (resolve's last-first
   * walk) or the value has no typed form (`only`: parse's record result,
   * format's untyped pathObject). `leadingArgs` are constants passed before
   * the arguments (a shared entry point's mode flag); `args` are constants
   * passed after them (the win32 flag of an entry both path families
   * share). */
  checked?: {
    fn: IrLibFn;
    leadingArgs?: readonly boolean[];
    args: readonly boolean[];
    result?: IrType;
    only?: true;
  };
  /** The function value's `name` when it is not the member's
   * (`process.cwd` is Node's `wrappedCwd`). */
  valueName?: string;
  /** The function value carries `valueName` on the main thread only, and
   * the empty string inside a Worker, where Node hands out the unwrapped
   * function (`process.cwd`). */
  valueNameMainThreadOnly?: true;
}

/** `name` is the argument name Node's validator reports
 * (ERR_INVALID_ARG_TYPE's 'The "path" argument ...'): the adapter accepts
 * any value there and validates it, so a string parameter arrives checked
 * and a dyn one reaches its valueFn as given. */
export type BuiltinValueParam =
  | { mode: "required"; type: IrType; name?: string }
  | { mode: "optional"; type: IrType; defaultValue: string | number | undefined; name?: string }
  | { mode: "rest"; type: IrType; name?: string };

/** The common first-class shape for builtin functions whose supported
 * source signature is already exactly the fixed native ABI. Keeping the
 * opt-in on each table row is deliberate: dispatch sentinels and functions
 * with call-site validation must provide a real adapter instead. */
function exactValueParams(...types: IrType[]): BuiltinValueParam[] {
  return types.map((type) => ({ mode: "required", type }));
}

/** Object helpers whose checked-native ABI is also their stored value ABI.
 * These adapters operate on the live checked object/property table. */
export const OBJECT_CALLABLE_VALUES: Record<string, BuiltinModuleFn | undefined> = {
  is: {
    fn: "dyn.sameValue",
    params: [DYN, DYN],
    result: BOOL,
    valueParams: exactValueParams(DYN, DYN),
  },
  create: {
    fn: "dyn.objCreateWithProperties",
    params: [DYN, DYN],
    result: DYN,
    valueParams: exactValueParams(DYN, DYN),
  },
  defineProperty: {
    fn: "dyn.defineProperty",
    params: [DYN, DYN, DYN],
    result: DYN,
    valueParams: exactValueParams(DYN, DYN, DYN),
  },
  getOwnPropertyDescriptor: {
    fn: "dyn.getOwnPropertyDescriptor",
    params: [DYN, DYN],
    result: DYN,
    valueParams: exactValueParams(DYN, DYN),
  },
  getOwnPropertyDescriptors: {
    fn: "dyn.getOwnPropertyDescriptors",
    params: [DYN],
    result: DYN,
    valueParams: exactValueParams(DYN),
  },
  defineProperties: {
    fn: "dyn.defineProps",
    params: [DYN, DYN],
    result: DYN,
    valueParams: exactValueParams(DYN, DYN),
  },
  hasOwn: {
    fn: "dyn.hasOwnComputed",
    params: [DYN, DYN],
    result: BOOL,
    valueParams: exactValueParams(DYN, DYN),
  },
  keys: { fn: "dyn.objKeys", params: [DYN], result: DYN, valueParams: exactValueParams(DYN) },
  values: { fn: "dyn.objValues", params: [DYN], result: DYN, valueParams: exactValueParams(DYN) },
  entries: { fn: "dyn.objEntries", params: [DYN], result: DYN, valueParams: exactValueParams(DYN) },
  fromEntries: {
    fn: "dyn.fromEntries",
    params: [DYN],
    result: DYN,
    valueParams: exactValueParams(DYN),
  },
  getOwnPropertySymbols: {
    fn: "dyn.getOwnPropertySymbols",
    params: [DYN],
    result: DYN,
    valueParams: exactValueParams(DYN),
  },
  getOwnPropertyNames: {
    fn: "dyn.getOwnPropertyNames",
    params: [DYN],
    result: DYN,
    valueParams: exactValueParams(DYN),
  },
  getPrototypeOf: {
    fn: "dyn.getPrototype",
    params: [DYN],
    result: DYN,
    valueParams: exactValueParams(DYN),
  },
};

/** The lowerable surface of the supported node builtin modules, keyed by
 * CANONICAL module name (both "fs" and "node:fs" land on "fs" — see
 * canonicalBuiltinModule). Like STR_METHODS, membership is only half the
 * check — the identifier must be an IMPORT BINDING from that module's
 * specifier (see builtinImportOf), so a user function named `readFileSync`
 * can never smuggle itself in. Members @types/node declares beyond these
 * tables typecheck and hit the SC2020-family fence at their use site. */
/** node:path's POSIX members — the bare-module table on posix targets and
 * "path/posix" everywhere (Node's own aliasing: bare `path` IS the
 * target platform's implementation, and each named namespace answers ITS
 * platform's rules on any host). toNamespacedPath is the posix identity
 * (Node: a non-op on posix systems). */
const PATH_MODULE_FNS: Record<string, BuiltinModuleFn | undefined> = {
  join: {
    fn: "path.join",
    params: [STRING],
    result: STRING,
    variadicPack: true,
    valueParams: [{ mode: "rest", type: STRING, name: "path" }],
  },
  resolve: {
    fn: "path.resolve",
    params: [STRING],
    result: STRING,
    variadicPack: true,
    valueParams: [{ mode: "rest", type: STRING, name: "paths" }],
    checked: { fn: "path.resolveValue", args: [false] },
  },
  normalize: {
    fn: "path.normalize",
    params: [STRING],
    result: STRING,
    valueParams: [{ mode: "required", type: STRING, name: "path" }],
  },
  dirname: {
    fn: "path.dirname",
    params: [STRING],
    result: STRING,
    valueParams: [{ mode: "required", type: STRING, name: "path" }],
  },
  basename: {
    fn: "path.basename",
    params: [STRING, STRING],
    result: STRING,
    defaults: [""],
    valueParams: [
      { mode: "required", type: STRING, name: "path" },
      { mode: "optional", type: STRING, defaultValue: "", name: "suffix" },
    ],
    valueOrder: [1, 0],
  },
  extname: {
    fn: "path.extname",
    params: [STRING],
    result: STRING,
    valueParams: [{ mode: "required", type: STRING, name: "path" }],
  },
  isAbsolute: {
    fn: "path.isAbsolute",
    params: [STRING],
    result: BOOL,
    valueParams: [{ mode: "required", type: STRING, name: "path" }],
  },
  relative: {
    fn: "path.relative",
    params: [STRING, STRING],
    result: STRING,
    valueParams: [
      { mode: "required", type: STRING, name: "from" },
      { mode: "required", type: STRING, name: "to" },
    ],
  },
  toNamespacedPath: {
    fn: "path.toNamespacedPath",
    params: [STRING],
    result: STRING,
    valueParams: [{ mode: "required", type: STRING, name: "path" }],
    checked: { fn: "path.toNamespacedValue", args: [false], result: DYN },
  },
  // Node's deprecated alias of toNamespacedPath (the same function object).
  _makeLong: {
    fn: "path.toNamespacedPath",
    params: [STRING],
    result: STRING,
    valueParams: [{ mode: "required", type: STRING, name: "path" }],
    checked: { fn: "path.toNamespacedValue", args: [false], result: DYN },
  },
  matchesGlob: {
    fn: "path.matchesGlob",
    params: [STRING, STRING],
    result: BOOL,
    valueParams: [
      { mode: "required", type: STRING, name: "path" },
      { mode: "required", type: STRING, name: "pattern" },
    ],
  },
  // Special-cased (lowerPathParseCall / lowerPathFormatCall): the
  // ParsedPath record and the pathObject argument follow the call site's
  // mapped shapes.
  parse: {
    fn: "path.parse",
    params: [STRING],
    result: VOID,
    valueParams: [{ mode: "required", type: STRING, name: "path" }],
    checked: { fn: "path.parseValue", args: [false], result: DYN, only: true },
  },
  format: {
    fn: "path.format",
    params: [],
    result: STRING,
    valueParams: [{ mode: "required", type: DYN, name: "pathObject" }],
    checked: { fn: "path.formatValue", args: [false], result: DYN, only: true },
  },
};

/** The win32 twins (scr_path.c's exact port of Node-v24 path.win32):
 * "path/win32" everywhere, and the bare-module table when the build
 * TARGETS win32 — Node on Windows is path.win32. */
const PATH_WIN32_MODULE_FNS: Record<string, BuiltinModuleFn | undefined> = {
  join: {
    fn: "path.win32Join",
    params: [STRING],
    result: STRING,
    variadicPack: true,
    valueParams: [{ mode: "rest", type: STRING, name: "path" }],
  },
  resolve: {
    fn: "path.win32Resolve",
    params: [STRING],
    result: STRING,
    variadicPack: true,
    valueParams: [{ mode: "rest", type: STRING, name: "paths" }],
    checked: { fn: "path.resolveValue", args: [true] },
  },
  normalize: {
    fn: "path.win32Normalize",
    params: [STRING],
    result: STRING,
    valueParams: [{ mode: "required", type: STRING, name: "path" }],
  },
  dirname: {
    fn: "path.win32Dirname",
    params: [STRING],
    result: STRING,
    valueParams: [{ mode: "required", type: STRING, name: "path" }],
  },
  basename: {
    fn: "path.win32Basename",
    params: [STRING, STRING],
    result: STRING,
    defaults: [""],
    valueParams: [
      { mode: "required", type: STRING, name: "path" },
      { mode: "optional", type: STRING, defaultValue: "", name: "suffix" },
    ],
    valueOrder: [1, 0],
  },
  extname: {
    fn: "path.win32Extname",
    params: [STRING],
    result: STRING,
    valueParams: [{ mode: "required", type: STRING, name: "path" }],
  },
  isAbsolute: {
    fn: "path.win32IsAbsolute",
    params: [STRING],
    result: BOOL,
    valueParams: [{ mode: "required", type: STRING, name: "path" }],
  },
  relative: {
    fn: "path.win32Relative",
    params: [STRING, STRING],
    result: STRING,
    valueParams: [
      { mode: "required", type: STRING, name: "from" },
      { mode: "required", type: STRING, name: "to" },
    ],
  },
  toNamespacedPath: {
    fn: "path.win32ToNamespacedPath",
    params: [STRING],
    result: STRING,
    valueParams: [{ mode: "required", type: STRING, name: "path" }],
    checked: { fn: "path.toNamespacedValue", args: [true], result: DYN },
  },
  // Node's deprecated alias of toNamespacedPath (the same function object).
  _makeLong: {
    fn: "path.win32ToNamespacedPath",
    params: [STRING],
    result: STRING,
    valueParams: [{ mode: "required", type: STRING, name: "path" }],
    checked: { fn: "path.toNamespacedValue", args: [true], result: DYN },
  },
  matchesGlob: {
    fn: "path.win32MatchesGlob",
    params: [STRING, STRING],
    result: BOOL,
    valueParams: [
      { mode: "required", type: STRING, name: "path" },
      { mode: "required", type: STRING, name: "pattern" },
    ],
  },
  // Special-cased (lowerPathParseCall / lowerPathFormatCall): the
  // ParsedPath record and the pathObject argument follow the call site's
  // mapped shapes.
  parse: {
    fn: "path.win32Parse",
    params: [STRING],
    result: VOID,
    valueParams: [{ mode: "required", type: STRING, name: "path" }],
    checked: { fn: "path.parseValue", args: [true], result: DYN, only: true },
  },
  format: {
    fn: "path.win32Format",
    params: [],
    result: STRING,
    valueParams: [{ mode: "required", type: DYN, name: "pathObject" }],
    checked: { fn: "path.formatValue", args: [true], result: DYN, only: true },
  },
};

/** util.types's own keys in Node's order (Node 24.22.1). The table is the
 * key census for Object.keys over util.types and node:util/types, including
 * the members that do not compile yet; the corpus checks it against Node. */
export const UTIL_TYPES_KEYS: readonly string[] = [
  "isArgumentsObject",
  "isArrayBuffer",
  "isAsyncFunction",
  "isBigIntObject",
  "isBooleanObject",
  "isDate",
  "isExternal",
  "isGeneratorFunction",
  "isGeneratorObject",
  "isMap",
  "isMapIterator",
  "isModuleNamespaceObject",
  "isNativeError",
  "isNumberObject",
  "isPromise",
  "isProxy",
  "isRegExp",
  "isSet",
  "isSetIterator",
  "isSharedArrayBuffer",
  "isStringObject",
  "isSymbolObject",
  "isWeakMap",
  "isWeakSet",
  "isAnyArrayBuffer",
  "isBoxedPrimitive",
  "isArrayBufferView",
  "isDataView",
  "isTypedArray",
  "isUint8Array",
  "isUint8ClampedArray",
  "isUint16Array",
  "isUint32Array",
  "isInt8Array",
  "isInt16Array",
  "isInt32Array",
  "isFloat16Array",
  "isFloat32Array",
  "isFloat64Array",
  "isBigInt64Array",
  "isBigUint64Array",
  "isKeyObject",
  "isCryptoKey",
];

type BuiltinModuleFnTable = Record<string, Record<string, BuiltinModuleFn | undefined> | undefined>;

let builtinModuleFnTable: BuiltinModuleFnTable | undefined;

/** Every builtin module's lowered function members, keyed by module and
 * member. The table is built on the first call, so runs that do not lower
 * a module do not construct it. */
export function builtinModuleFns(): BuiltinModuleFnTable {
  builtinModuleFnTable ??= buildBuiltinModuleFns();
  return builtinModuleFnTable;
}

function buildBuiltinModuleFns(): BuiltinModuleFnTable {
  return {
    fs: {
      readFileSync: { fn: "fs.readFileSync", params: [STRING, STRING], result: STRING },
      // The exact-API subset is first-class. A fixed native ABI is not enough:
      // rows whose Node function has behavior-bearing trailing options remain
      // call-only, or function-width adaptation could discard those options
      // without a diagnostic before entering the fixed runtime call.
      writeFileSync: { fn: "fs.writeFileSync", params: [STRING, STRING], result: VOID },
      appendFileSync: { fn: "fs.appendFileSync", params: [STRING, STRING], result: VOID },
      existsSync: {
        fn: "fs.existsSync",
        params: [STRING],
        result: BOOL,
        // A Buffer or `any` path answers through the value form, so a stored
        // function value passes its argument as given.
        valueParams: exactValueParams(DYN),
        valueFn: "fs.existsSyncValue",
      },
      mkdirSync: { fn: "fs.mkdirSync", params: [STRING], result: VOID },
      rmSync: { fn: "fs.rmSync", params: [STRING], result: VOID },
      rmdirSync: { fn: "fs.rmdirSync", params: [STRING], result: VOID },
      readdirSync: { fn: "fs.readdirSync", params: [STRING], result: arrayOf(STRING) },
      // Pattern and options are checked by the runtime (lowerFsGlobSyncCall).
      globSync: { fn: "fs.globSync", params: [DYN, DYN], result: arrayOf(STRING) },
      statSync: { fn: "fs.statSync", params: [STRING], result: STATS_T },
      mkdtempSync: { fn: "fs.mkdtempSync", params: [STRING], result: STRING },
      // accessSync's omitted mode completes to 0 (F_OK) in the special case
      // in lowerBuiltinModuleCall — string `defaults` can't spell a number.
      accessSync: { fn: "fs.accessSync", params: [STRING, F64], result: VOID },
      unlinkSync: {
        fn: "fs.unlinkSync",
        params: [STRING],
        result: VOID,
        valueParams: exactValueParams(STRING),
      },
      chmodSync: {
        fn: "fs.chmodSync",
        params: [STRING, F64],
        result: VOID,
        valueParams: exactValueParams(STRING, F64),
      },
      chownSync: {
        fn: "fs.chownSync",
        params: [STRING, F64, F64],
        result: VOID,
        valueParams: exactValueParams(STRING, F64, F64),
      },
      lchownSync: {
        fn: "fs.lchownSync",
        params: [STRING, F64, F64],
        result: VOID,
        valueParams: exactValueParams(STRING, F64, F64),
      },
      fchownSync: {
        fn: "fs.fchownSync",
        params: [F64, F64, F64],
        result: VOID,
        valueParams: exactValueParams(F64, F64, F64),
      },
      // truncateSync's omitted len completes to 0 in lowerBuiltinModuleCall,
      // like accessSync's mode.
      truncateSync: { fn: "fs.truncateSync", params: [STRING, F64], result: VOID },
      // The mode is libuv's copyfile flag bits (COPYFILE_EXCL, ...); the
      // 2- and 3-argument forms lower in lowerBuiltinModuleCall.
      copyFileSync: { fn: "fs.copyFileSync", params: [STRING, STRING, F64], result: VOID },
      // The callback form is special-cased in lowerBuiltinModuleCall: its
      // Error | null parameter is program-shaped and needs an emitted
      // adapter. The row still projects the static surface and routes the
      // dispatch.
      rename: { fn: "fs.renameCb", params: [], result: VOID },
      renameSync: {
        fn: "fs.renameSync",
        params: [STRING, STRING],
        result: VOID,
        valueParams: exactValueParams(STRING, STRING),
      },
      // statSync's no-follow sibling; stats.isSymbolicLink answers what the
      // follow-free snapshot saw.
      // opendirSync's options (a literal { bufferSize, encoding: "utf8" })
      // lower in lowerBuiltinModuleCall; the row routes the dispatch.
      opendirSync: { fn: "fs.opendirSync", params: [STRING, F64], result: DIR_T },
      // createReadStream/createWriteStream lower in lowerBuiltinModuleCall
      // (path and options cross as dyn values); the rows route the dispatch.
      createReadStream: {
        fn: "fs.createReadStream",
        params: [DYN, DYN],
        result: { kind: "object", className: "%Readable" },
      },
      createWriteStream: {
        fn: "fs.createWriteStream",
        params: [DYN, DYN],
        result: { kind: "object", className: "%Writable" },
      },
      lstatSync: { fn: "fs.lstatSync", params: [STRING], result: STATS_T },
      fstatSync: {
        fn: "fs.fstatSync",
        params: [F64],
        result: STATS_T,
        valueParams: exactValueParams(F64),
      },
      fchmodSync: {
        fn: "fs.fchmodSync",
        params: [F64, F64],
        result: VOID,
        valueParams: exactValueParams(F64, F64),
      },
      fsyncSync: {
        fn: "fs.fsyncSync",
        params: [F64],
        result: VOID,
        valueParams: exactValueParams(F64),
      },
      fdatasyncSync: {
        fn: "fs.fdatasyncSync",
        params: [F64],
        result: VOID,
        valueParams: exactValueParams(F64),
      },
      ftruncateSync: { fn: "fs.ftruncateSync", params: [F64, F64], result: VOID },
      utimesSync: { fn: "fs.utimesSync", params: [DYN, DYN, DYN], result: VOID },
      futimesSync: { fn: "fs.futimesSync", params: [DYN, DYN, DYN], result: VOID },
      lutimesSync: { fn: "fs.lutimesSync", params: [DYN, DYN, DYN], result: VOID },
      readvSync: { fn: "fs.readvSync", params: [F64, arrayOf(BYTES_U8), F64], result: F64 },
      writevSync: { fn: "fs.writevSync", params: [F64, arrayOf(BYTES_U8), F64], result: F64 },
      linkSync: {
        fn: "fs.linkSync",
        params: [DYN, DYN],
        result: VOID,
        valueParams: exactValueParams(DYN, DYN),
      },
      // Options and paths are checked by the runtime (scr_fs_cp_begin).
      cpSync: {
        fn: "fs.cpSync",
        params: [DYN, DYN, DYN],
        result: VOID,
        valueParams: [
          ...exactValueParams(DYN, DYN),
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      symlinkSync: {
        fn: "fs.symlinkSync",
        params: [DYN, DYN, DYN],
        result: VOID,
        valueParams: [
          ...exactValueParams(DYN, DYN),
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      readlinkSync: {
        fn: "fs.readlinkSync",
        params: [DYN, DYN],
        result: DYN,
        valueParams: [
          ...exactValueParams(DYN),
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      statfsSync: {
        fn: "fs.statfsSync",
        params: [DYN, DYN],
        result: DYN,
        valueParams: [
          ...exactValueParams(DYN),
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      // realpath(3) — Node's realpathSync (failures spell syscall "lstat",
      // Node's own message shape).
      realpathSync: { fn: "fs.realpathSync", params: [STRING], result: STRING },
      "realpathSync.native": { fn: "fs.realpathNativeSync", params: [STRING], result: STRING },
      // fs.realpath.native is Node's same realpath binding as fs.realpath
      // (the native spelling just skips JS normalization); the callback
      // lowering maps both onto the one dispatcher op.
      "realpath.native": { fn: "fs.callbackCall", params: [], result: DYN },
      // The fd pair behind spawn's fd-stdio form (the daemon-log idiom:
      // openSync(logPath, "a") → spawn stdio ["ignore", fd, fd] →
      // closeSync). Both forms take an optional creation mode as the third
      // argument; inline numeric O_* expressions route through
      // openNumericSync.
      openSync: { fn: "fs.openSync", params: [STRING, STRING, F64], result: F64 },
      // The buffer forms (fd, buffer, offset, length[, position]). The
      // lowering completes an omitted or literal-null position to -1 (the
      // runtime's current-offset sentinel); numeric positions read without
      // advancing the fd. The options-object and bigint forms still fence.
      readSync: { fn: "fs.readSync", params: [F64, BYTES_U8, F64, F64, F64], result: F64 },
      // Entirely special-cased: the classic Buffer window and utf8 string
      // overloads lower to separate fixed-width runtime ABIs. As with
      // readSync, -1 is the current-offset sentinel.
      writeSync: { fn: "fs.writeSync", params: [F64, BYTES_U8, F64, F64, F64], result: F64 },
      closeSync: {
        fn: "fs.closeSync",
        params: [F64],
        result: VOID,
        valueParams: exactValueParams(F64),
      },
      // Entirely special-cased (lowerFsWatchCall — the callback needs an
      // adapter per listener shape); this entry only routes the dispatch.
      watch: { fn: "fs.watch", params: [], result: VOID },
    },
    "fs/promises": {
      // The sync operations behind already-settled promises: failures
      // REJECT (catchable at the await) instead of throwing. readFile is
      // utf8-fenced exactly like readFileSync (same special case below).
      readFile: {
        fn: "fsp.readFile",
        params: [STRING, STRING],
        result: { kind: "promise", inner: STRING },
      },
      writeFile: {
        fn: "fsp.writeFile",
        params: [STRING, STRING],
        result: { kind: "promise", inner: VOID },
      },
      mkdir: { fn: "fsp.mkdir", params: [STRING], result: { kind: "promise", inner: VOID } },
      readdir: {
        fn: "fsp.readdir",
        params: [STRING],
        result: { kind: "promise", inner: arrayOf(STRING) },
      },
      rm: { fn: "fsp.rm", params: [STRING], result: { kind: "promise", inner: VOID } },
      // The async iterator lowers only as a for await head (lowerFspGlobCall).
      glob: { fn: "fsp.globStrings", params: [DYN, DYN], result: arrayOf(STRING) },
      stat: { fn: "fsp.stat", params: [STRING], result: { kind: "promise", inner: STATS_T } },
      realpath: {
        fn: "fsp.realpath",
        params: [STRING],
        result: { kind: "promise", inner: STRING },
      },
      lstat: { fn: "fsp.lstat", params: [STRING], result: { kind: "promise", inner: STATS_T } },
      opendir: {
        fn: "fsp.opendir",
        params: [STRING, F64],
        result: { kind: "promise", inner: DIR_T },
      },
      unlink: {
        fn: "fsp.unlink",
        params: [STRING],
        result: { kind: "promise", inner: VOID },
        valueParams: exactValueParams(STRING),
      },
      chmod: {
        fn: "fsp.chmod",
        params: [STRING, F64],
        result: { kind: "promise", inner: VOID },
        valueParams: exactValueParams(STRING, F64),
      },
      chown: {
        fn: "fsp.chown",
        params: [STRING, F64, F64],
        result: { kind: "promise", inner: VOID },
        valueParams: exactValueParams(STRING, F64, F64),
      },
      lchown: {
        fn: "fsp.lchown",
        params: [STRING, F64, F64],
        result: { kind: "promise", inner: VOID },
        valueParams: exactValueParams(STRING, F64, F64),
      },
      // The promise form exists on every platform and rejects with Node's
      // ERR_METHOD_NOT_IMPLEMENTED where lchmod(2) does not exist (Linux);
      // macOS runs the validation ladder and lchmod(2) through the runtime.
      lchmod: {
        fn: "fsp.lchmod",
        params: [DYN, DYN],
        result: { kind: "promise", inner: VOID },
        valueParams: exactValueParams(DYN, DYN),
      },
      // access' omitted mode and truncate's omitted len complete to 0 in
      // lowerBuiltinModuleCall, like their sync spellings. Both signatures are
      // fixed (path plus one optional number), so they box as function values
      // too: the bounded builtin namespace box serves them, and an omitted
      // mode/len completes to the same 0 through the value adapter.
      access: {
        fn: "fsp.access",
        params: [STRING, F64],
        result: { kind: "promise", inner: VOID },
        valueParams: [
          { mode: "required", type: STRING },
          { mode: "optional", type: F64, defaultValue: 0 },
        ],
      },
      truncate: {
        fn: "fsp.truncate",
        params: [STRING, F64],
        result: { kind: "promise", inner: VOID },
        valueParams: [
          { mode: "required", type: STRING },
          { mode: "optional", type: F64, defaultValue: 0 },
        ],
      },
      // String data; Uint8Array/Buffer data routes to fsp.appendFileBytes in
      // lowerBuiltinModuleCall.
      appendFile: {
        fn: "fsp.appendFile",
        params: [STRING, STRING],
        result: { kind: "promise", inner: VOID },
      },
      // The 2- and 3-argument forms, like copyFileSync.
      copyFile: {
        fn: "fsp.copyFile",
        params: [STRING, STRING, F64],
        result: { kind: "promise", inner: VOID },
      },
      mkdtemp: { fn: "fsp.mkdtemp", params: [STRING], result: { kind: "promise", inner: STRING } },
      rmdir: { fn: "fsp.rmdir", params: [STRING], result: { kind: "promise", inner: VOID } },
      link: {
        fn: "fsp.link",
        params: [DYN, DYN],
        result: { kind: "promise", inner: VOID },
        valueParams: exactValueParams(DYN, DYN),
      },
      cp: {
        fn: "fsp.cp",
        params: [DYN, DYN, DYN],
        result: { kind: "promise", inner: VOID },
        valueParams: [
          ...exactValueParams(DYN, DYN),
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      symlink: {
        fn: "fsp.symlink",
        params: [DYN, DYN, DYN],
        result: { kind: "promise", inner: VOID },
        valueParams: [
          ...exactValueParams(DYN, DYN),
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      readlink: {
        fn: "fsp.readlink",
        params: [DYN, DYN],
        result: { kind: "promise", inner: DYN },
        valueParams: [
          ...exactValueParams(DYN),
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      statfs: {
        fn: "fsp.statfs",
        params: [DYN, DYN],
        result: { kind: "promise", inner: DYN },
        valueParams: [
          ...exactValueParams(DYN),
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      utimes: {
        fn: "fsp.utimes",
        params: [DYN, DYN, DYN],
        result: { kind: "promise", inner: VOID },
      },
      lutimes: {
        fn: "fsp.lutimes",
        params: [DYN, DYN, DYN],
        result: { kind: "promise", inner: VOID },
      },
      rename: {
        fn: "fsp.rename",
        params: [STRING, STRING],
        result: { kind: "promise", inner: VOID },
        valueParams: exactValueParams(STRING, STRING),
      },
      // open's optional flags/mode completion is special-cased in
      // lowerBuiltinModuleCall; this row routes all import spellings and
      // gives coverage the static member.
      open: {
        fn: "fsp.open",
        params: [STRING, STRING, F64],
        result: { kind: "promise", inner: FILEHANDLE_T },
        valueParams: [
          { mode: "required", type: STRING },
          { mode: "optional", type: STRING, defaultValue: "r" },
          { mode: "optional", type: F64, defaultValue: 0o666 },
        ],
      },
    },
    // The bare module's POSIX-target binding; a win32 target rebinds it to
    // the win32 table (builtinModuleFnsOf — Node on Windows IS path.win32).
    path: PATH_MODULE_FNS,
    // Real Node modules ("node:path/posix" resolves), and the receivers of
    // `path.posix.<member>` / `path.win32.<member>` through the namespace
    // chain (builtinNamespaceModuleOf composes "path" + ".posix" to these
    // keys). Both namespaces carry the FULL surface on every platform,
    // Node's own rule: each answers its own platform's semantics anywhere.
    "path/posix": PATH_MODULE_FNS,
    "path/win32": PATH_WIN32_MODULE_FNS,
    os: {
      // One platform implementation: os.platform() === process.platform.
      platform: { fn: "process.platform", params: [], result: STRING, valueParams: [] },
      homedir: { fn: "os.homedir", params: [], result: STRING, valueParams: [] },
      tmpdir: { fn: "os.tmpdir", params: [], result: STRING, valueParams: [] },
      // uname(2)'s release field — Node's own implementation.
      release: { fn: "os.release", params: [], result: STRING, valueParams: [] },
      // uname(2)'s sysname field ("Darwin", "Linux", "Windows_NT") — the
      // libFn/runtime pair predates this entry (the portless surface used
      // them); this row makes the MODULE call reach them (test/common's
      // isAIX/isIBMi getters are the canonical callers).
      type: { fn: "os.type", params: [], result: STRING, valueParams: [] },
      // Total physical memory in bytes — same predating-pair story.
      totalmem: { fn: "os.totalmem", params: [], result: F64, valueParams: [] },
      // uv_available_parallelism: the CPUs this process may use (affinity,
      // then cgroup quota on Linux), at least 1.
      availableParallelism: {
        fn: "os.availableParallelism",
        params: [],
        result: F64,
        valueParams: [],
      },
      // os.arch() IS process.arch, like platform().
      arch: { fn: "process.arch", params: [], result: STRING, valueParams: [] },
      hostname: { fn: "os.hostname", params: [], result: STRING, valueParams: [] },
      // uv_os_uname's machine and version fields, read once at module load
      // in Node (they never change while a process runs).
      machine: { fn: "os.machine", params: [], result: STRING, valueParams: [] },
      version: { fn: "os.version", params: [], result: STRING, valueParams: [] },
      endianness: { fn: "os.endianness", params: [], result: STRING, valueParams: [] },
      freemem: { fn: "os.freemem", params: [], result: F64, valueParams: [] },
      uptime: { fn: "os.uptime", params: [], result: F64, valueParams: [] },
      loadavg: { fn: "os.loadavg", params: [], result: arrayOf(F64), valueParams: [] },
      // An omitted (or undefined) pid is 0, the current process
      // (lowerOsGetPriorityCall completes it).
      getPriority: {
        fn: "os.getPriority",
        params: [F64],
        result: F64,
        valueParams: [{ mode: "optional", type: F64, defaultValue: 0, name: "pid" }],
        // Untyped callers' adapter: Node's default pid and validateInteger's
        // type error, rendered from the value itself.
        checked: { fn: "os.getPriorityChk", args: [] },
      },
      // A one-argument call is setPriority(0, priority)
      // (lowerOsSetPriorityCall completes it). Untyped callers' adapter
      // keeps Node's one-argument shift and argument checks.
      setPriority: {
        fn: "os.setPriority",
        params: [F64, F64],
        result: VOID,
        valueParams: [
          { mode: "required", type: F64, name: "pid" },
          { mode: "required", type: F64, name: "priority" },
        ],
        checked: { fn: "os.setPriorityChk", args: [] },
      },
      // Special-cased (lowerOsCpusCall): the call site's CpuInfo[] assembles
      // from one uv_cpu_info snapshot.
      cpus: { fn: "os.cpusTake", params: [], result: VOID },
      // Entirely special-cased (lowerOsNetworkInterfacesCall): the result is
      // the call site's mapped Dict<NetworkInterfaceInfo[]> shape, verified
      // structurally there — this entry only routes the dispatch.
      networkInterfaces: { fn: "os.networkInterfaces", params: [], result: VOID },
      // Special-cased too (lowerOsUserInfoCall): the call site's mapped
      // UserInfo record assembles field-by-field from scalar libCalls.
      userInfo: { fn: "os.userName", params: [], result: VOID },
    },
    crypto: {
      randomUUID: {
        fn: "crypto.randomUUID",
        params: [],
        result: STRING,
        // As a value (uuid's `export default { randomUUID }`), the optional
        // options argument goes through the validating entry point.
        valueFn: "crypto.randomUUIDOpts",
        valueParams: [{ mode: "optional", type: DYN, defaultValue: undefined }],
      },
      // A real Buffer result. The composed randomBytes(n).toString(enc)
      // form KEEPS its one-libCall lowering (lowerCryptoComposedCall runs
      // first and the Buffer never materializes there); this entry covers
      // the bare calls and non-composed uses.
      randomBytes: {
        fn: "crypto.randomBytes",
        params: [F64],
        result: BYTES_U8,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.randomBytesAnyCb",
          args: [],
          result: DYN,
          only: true,
        },
        valueLength: 2,
      },
      // The crypto utility surface is special-cased for overloads and
      // string/Buffer splits in lowerCryptoModuleCall. These rows carry the
      // canonical signatures for manifest projection and fallback dispatch.
      createHash: {
        fn: "crypto.hashNew",
        params: [STRING],
        result: CRYPTOHASH_T,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.hashNewAny",
          args: [],
          only: true,
        },
        valueLength: 2,
      },
      createHmac: {
        fn: "crypto.hmacNewStr",
        params: [STRING, STRING],
        result: CRYPTOHMAC_T,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.hmacNewAny",
          args: [],
          only: true,
        },
        valueLength: 3,
      },
      // createMac is special-cased in lowerCryptoModuleCall (any-value
      // key and options); this row carries its canonical signature.
      createMac: {
        fn: "crypto.macNewDyn",
        params: [DYN, DYN, DYN],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.macNewDyn",
          args: [],
          only: true,
        },
        valueLength: 3,
      },
      secureHeapUsed: {
        fn: "crypto.secureHeapUsed",
        params: [],
        result: DYN,
        valueParams: [],
        checked: {
          fn: "crypto.secureHeapUsed",
          args: [],
          only: true,
        },
        valueLength: 0,
      },
      hash: {
        fn: "crypto.hashDigestStr",
        params: [STRING, STRING, STRING],
        result: STRING,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.hashOneshotAny",
          args: [],
          result: DYN,
          only: true,
        },
        valueLength: 3,
      },
      timingSafeEqual: {
        fn: "crypto.timingSafeEqual",
        params: [BYTES_U8, BYTES_U8],
        result: BOOL,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
        ],
        checked: {
          fn: "crypto.timingSafeEqualDyn",
          args: [],
          only: true,
        },
        valueName: "",
        valueLength: 0,
      },
      randomFillSync: {
        fn: "crypto.randomFill",
        params: [BYTES_U8, F64, F64],
        result: BYTES_U8,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.randomFillSyncDyn",
          args: [],
          result: DYN,
          only: true,
        },
        valueLength: 1,
      },
      getRandomValues: {
        fn: "crypto.getRandomValues",
        params: [BYTES_U8],
        result: BYTES_U8,
        valueParams: [{ mode: "required", type: DYN }],
        checked: {
          fn: "crypto.getRandomValuesDyn",
          args: [],
          result: DYN,
          only: true,
        },
        valueLength: 1,
      },
      randomInt: {
        fn: "crypto.randomInt",
        params: [F64, F64],
        result: F64,
        valueParams: [
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.randomIntAnyCb",
          args: [],
          result: DYN,
          only: true,
        },
        valueLength: 3,
      },
      randomFill: { fn: "crypto.randomFillCb", params: [], result: VOID },
      randomUUIDv7: {
        fn: "crypto.randomUUIDv7",
        params: [DYN],
        result: STRING,
        valueParams: [{ mode: "optional", type: DYN, defaultValue: undefined }],
      },
      createSecretKey: {
        fn: "crypto.createSecretKey",
        params: [DYN, DYN],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.createSecretKey",
          args: [],
          only: true,
        },
        valueLength: 2,
      },
      generateKeySync: {
        fn: "crypto.generateKeySync",
        params: [DYN, DYN],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.generateKeySync",
          args: [],
          only: true,
        },
        valueLength: 2,
      },
      generateKey: { fn: "crypto.generateKeyCb", params: [], result: VOID },
      // Asymmetric keys and signatures (lowerPkiCall): checked-dynamic
      // arguments, results converted to the call site's type.
      createPrivateKey: {
        fn: "crypto.createPrivateKey",
        params: [DYN],
        result: DYN,
        valueParams: [{ mode: "required", type: DYN }],
        checked: {
          fn: "crypto.createPrivateKey",
          args: [],
          only: true,
        },
        valueLength: 1,
      },
      createPublicKey: {
        fn: "crypto.createPublicKey",
        params: [DYN],
        result: DYN,
        valueParams: [{ mode: "required", type: DYN }],
        checked: {
          fn: "crypto.createPublicKey",
          args: [],
          only: true,
        },
        valueLength: 1,
      },
      // Special-cased (lowerParsePKCS12): the parsed bundle's parts compose
      // the result record, whose X509Certificate members are records built
      // from the certificates' DER.
      parsePKCS12: { fn: "crypto.parsePKCS12", params: [], result: VOID },
      createSign: {
        fn: "crypto.createSign",
        params: [DYN, DYN],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.createSign",
          args: [],
          only: true,
        },
        valueLength: 2,
      },
      createVerify: {
        fn: "crypto.createVerify",
        params: [DYN, DYN],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.createVerify",
          args: [],
          only: true,
        },
        valueLength: 2,
      },
      generateKeyPairSync: {
        fn: "crypto.generateKeyPairSync",
        params: [],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.generateKeyPairSync",
          args: [],
          only: true,
        },
        valueLength: 2,
      },
      generateKeyPair: {
        fn: "crypto.generateKeyPairCb",
        params: [],
        result: VOID,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.generateKeyPairCb",
          args: [],
          only: true,
        },
        valueLength: 3,
      },
      sign: {
        fn: "crypto.signOneshot",
        params: [],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.signOneshotMaybe",
          args: [],
          only: true,
        },
        valueName: "signOneShot",
        valueLength: 4,
      },
      verify: {
        fn: "crypto.verifyOneshot",
        params: [],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.verifyOneshotMaybe",
          args: [],
          only: true,
        },
        valueName: "verifyOneShot",
        valueLength: 5,
      },
      publicEncrypt: {
        fn: "crypto.publicEncrypt",
        params: [],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
        ],
        checked: {
          fn: "crypto.publicEncrypt",
          args: [],
          only: true,
        },
        valueName: "",
        valueLength: 2,
      },
      privateDecrypt: {
        fn: "crypto.privateDecrypt",
        params: [],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
        ],
        checked: {
          fn: "crypto.privateDecrypt",
          args: [],
          only: true,
        },
        valueName: "",
        valueLength: 2,
      },
      privateEncrypt: {
        fn: "crypto.privateEncrypt",
        params: [],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
        ],
        checked: {
          fn: "crypto.privateEncrypt",
          args: [],
          only: true,
        },
        valueName: "",
        valueLength: 2,
      },
      publicDecrypt: {
        fn: "crypto.publicDecrypt",
        params: [],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
        ],
        checked: {
          fn: "crypto.publicDecrypt",
          args: [],
          only: true,
        },
        valueName: "",
        valueLength: 2,
      },
      diffieHellman: {
        fn: "crypto.diffieHellman",
        params: [],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.diffieHellman",
          args: [],
          only: true,
        },
        valueLength: 2,
      },
      encapsulate: {
        fn: "crypto.encapsulate",
        params: [],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.encapsulate",
          args: [],
          only: true,
        },
        valueLength: 2,
      },
      decapsulate: {
        fn: "crypto.decapsulate",
        params: [],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.decapsulate",
          args: [],
          only: true,
        },
        valueLength: 3,
      },
      pbkdf2Sync: {
        fn: "crypto.pbkdf2",
        params: [BYTES_U8, BYTES_U8, F64, F64, STRING],
        result: BYTES_U8,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
        ],
        checked: {
          fn: "crypto.pbkdf2Any",
          args: [],
          only: true,
        },
        valueLength: 5,
      },
      pbkdf2: {
        fn: "crypto.pbkdf2Cb",
        params: [],
        result: VOID,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
        ],
        checked: {
          fn: "crypto.pbkdf2AnyCb",
          args: [],
          only: true,
        },
        valueLength: 6,
      },
      hkdfSync: {
        fn: "crypto.hkdf",
        params: [STRING, BYTES_U8, BYTES_U8, BYTES_U8, F64],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
        ],
        checked: {
          fn: "crypto.hkdfAny",
          args: [],
          only: true,
        },
        valueLength: 5,
      },
      hkdf: {
        fn: "crypto.hkdfCb",
        params: [],
        result: VOID,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
        ],
        checked: {
          fn: "crypto.hkdfAnyCb",
          args: [],
          only: true,
        },
        valueLength: 6,
      },
      scryptSync: {
        fn: "crypto.scrypt",
        params: [BYTES_U8, BYTES_U8, F64, DYN],
        result: BYTES_U8,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.scryptAny",
          args: [],
          only: true,
        },
        valueLength: 3,
      },
      scrypt: {
        fn: "crypto.scryptCb",
        params: [],
        result: VOID,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "required", type: DYN },
        ],
        checked: {
          fn: "crypto.scryptAnyCb",
          args: [],
          only: true,
        },
        valueLength: 4,
      },
      // Checked-dynamic arguments; the result is a native Cipheriv or
      // Decipheriv handle (lowerCryptoModuleCall).
      createCipheriv: {
        fn: "crypto.cipherNew",
        params: [BOOL, DYN, DYN, DYN, DYN],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.cipherNew",
          leadingArgs: [false],
          args: [],
          only: true,
        },
        valueLength: 4,
      },
      createDecipheriv: {
        fn: "crypto.cipherNew",
        params: [BOOL, DYN, DYN, DYN, DYN],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.cipherNew",
          leadingArgs: [true],
          args: [],
          only: true,
        },
        valueLength: 4,
      },
      // A checked-dynamic curve name; the result is a native ECDH handle
      // (lowerCreateEcdh).
      createECDH: {
        fn: "crypto.ecdhNew",
        params: [DYN],
        result: DYN,
        valueParams: [{ mode: "required", type: DYN }],
        checked: {
          fn: "crypto.ecdhNew",
          args: [],
          only: true,
        },
        valueLength: 1,
      },
      // Checked-dynamic arguments; the result is a native DiffieHellman or
      // DiffieHellmanGroup handle (lowerCreateDiffieHellman and
      // lowerGetDiffieHellman).
      createDiffieHellman: {
        fn: "crypto.dhNew",
        params: [DYN, DYN, DYN, DYN],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.dhNew",
          args: [],
          only: true,
        },
        valueLength: 4,
      },
      getDiffieHellman: {
        fn: "crypto.dhGroupNew",
        params: [DYN],
        result: DYN,
        valueParams: [{ mode: "required", type: DYN }],
        checked: {
          fn: "crypto.dhGroupNew",
          args: [],
          only: true,
        },
        valueName: "createDiffieHellmanGroup",
        valueLength: 1,
      },
      createDiffieHellmanGroup: {
        fn: "crypto.dhGroupNew",
        params: [DYN],
        result: DYN,
        valueParams: [{ mode: "required", type: DYN }],
        checked: {
          fn: "crypto.dhGroupNew",
          args: [],
          only: true,
        },
        valueName: "createDiffieHellmanGroup",
        valueLength: 1,
      },
      // Prime checks and generation (lowerPrimeCall): checked-dynamic
      // arguments, results converted to the call site's type.
      checkPrimeSync: {
        fn: "crypto.checkPrimeSync",
        params: [],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.checkPrimeSync",
          args: [],
          only: true,
        },
        valueLength: 1,
      },
      // Checked-dynamic arguments, the result converted to the call site's
      // type (lowerPrimeCall).
      getCipherInfo: {
        fn: "crypto.getCipherInfo",
        params: [],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.getCipherInfo",
          args: [],
          only: true,
        },
        valueLength: 2,
      },
      // Node's message and error for every engine but "dynamic".
      setEngine: {
        fn: "crypto.setEngine",
        params: [],
        result: VOID,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.setEngine",
          args: [],
          only: true,
        },
        valueLength: 2,
      },
      checkPrime: { fn: "crypto.checkPrimeCb", params: [], result: VOID },
      generatePrimeSync: {
        fn: "crypto.generatePrimeSync",
        params: [],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        checked: {
          fn: "crypto.generatePrimeSync",
          args: [],
          only: true,
        },
        valueLength: 1,
      },
      generatePrime: { fn: "crypto.generatePrimeCb", params: [], result: VOID },
    },
    zlib: {
      // The default-options convenience family is special-cased in
      // lowerBuiltinModuleCall: string inputs UTF-8 encode, callback forms
      // carry program-shaped closures, and explicit options fence per site.
      // native-toolchain.ts links libz only when these appear on the IR.
      deflate: { fn: "zlib.deflateCb", params: [], result: VOID },
      deflateSync: { fn: "zlib.deflateSync", params: [BYTES_U8], result: BYTES_U8 },
      inflate: { fn: "zlib.inflateCb", params: [], result: VOID },
      inflateSync: { fn: "zlib.inflateSync", params: [BYTES_U8], result: BYTES_U8 },
      deflateRaw: { fn: "zlib.deflateRawCb", params: [], result: VOID },
      deflateRawSync: { fn: "zlib.deflateRawSync", params: [BYTES_U8], result: BYTES_U8 },
      inflateRaw: { fn: "zlib.inflateRawCb", params: [], result: VOID },
      inflateRawSync: { fn: "zlib.inflateRawSync", params: [BYTES_U8], result: BYTES_U8 },
      gzip: { fn: "zlib.gzipCb", params: [], result: VOID },
      gzipSync: { fn: "zlib.gzipSync", params: [BYTES_U8], result: BYTES_U8 },
      gunzip: { fn: "zlib.gunzipCb", params: [], result: VOID },
      gunzipSync: { fn: "zlib.gunzipSync", params: [BYTES_U8], result: BYTES_U8 },
      unzip: { fn: "zlib.unzipCb", params: [], result: VOID },
      unzipSync: { fn: "zlib.unzipSync", params: [BYTES_U8], result: BYTES_U8 },
      crc32: { fn: "zlib.crc32", params: [], result: F64 },
      // Brotli (special-cased in lowerZlibModuleCall): every form takes the
      // options entries with Node's BROTLI_ENCODE or BROTLI_DECODE mode.
      brotliCompress: { fn: "zlib.cbOpts", params: [], result: VOID },
      brotliCompressSync: { fn: "zlib.syncOpts", params: [], result: BYTES_U8 },
      brotliDecompress: { fn: "zlib.cbOpts", params: [], result: VOID },
      brotliDecompressSync: { fn: "zlib.syncOpts", params: [], result: BYTES_U8 },
      // zstd, the same shape with Node's ZSTD_COMPRESS or ZSTD_DECOMPRESS
      // mode (special-cased in lowerZlibModuleCall).
      zstdCompress: { fn: "zlib.cbOpts", params: [], result: VOID },
      zstdCompressSync: { fn: "zlib.syncOpts", params: [], result: BYTES_U8 },
      zstdDecompress: { fn: "zlib.cbOpts", params: [], result: VOID },
      zstdDecompressSync: { fn: "zlib.syncOpts", params: [], result: BYTES_U8 },
      // The stream factories (special-cased in lowerZlibModuleCall): each
      // answers a runtime Transform stream over the zlib engine.
      createDeflate: { fn: "zlib.streamNew", params: [], result: ZLIB_STREAM },
      createInflate: { fn: "zlib.streamNew", params: [], result: ZLIB_STREAM },
      createGzip: { fn: "zlib.streamNew", params: [], result: ZLIB_STREAM },
      createGunzip: { fn: "zlib.streamNew", params: [], result: ZLIB_STREAM },
      createDeflateRaw: { fn: "zlib.streamNew", params: [], result: ZLIB_STREAM },
      createInflateRaw: { fn: "zlib.streamNew", params: [], result: ZLIB_STREAM },
      createUnzip: { fn: "zlib.streamNew", params: [], result: ZLIB_STREAM },
      createBrotliCompress: { fn: "zlib.streamNew", params: [], result: ZLIB_STREAM },
      createBrotliDecompress: { fn: "zlib.streamNew", params: [], result: ZLIB_STREAM },
      createZstdCompress: { fn: "zlib.streamNew", params: [], result: ZLIB_STREAM },
      createZstdDecompress: { fn: "zlib.streamNew", params: [], result: ZLIB_STREAM },
    },
    url: {
      fileURLToPath: {
        fn: "url.fileURLToPathOptions",
        params: [DYN, DYN],
        result: STRING,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      fileURLToPathBuffer: {
        fn: "url.fileURLToPathBuffer",
        params: [DYN, DYN],
        result: BYTES_U8,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      pathToFileURL: {
        fn: "url.pathToFileURLChecked",
        params: [DYN, DYN],
        result: URL_T,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      // The legacy API and the domain pair (lowerLegacyUrlCall): arguments
      // cross as dyn values for Node's own validators; url.parse() answers
      // the checked-dynamic Url instance.
      parse: { fn: "url.legacyParse", params: [DYN, DYN, DYN], result: DYN },
      format: { fn: "url.legacyFormat", params: [DYN, DYN], result: STRING },
      resolve: { fn: "url.legacyResolve", params: [DYN, DYN], result: STRING },
      domainToASCII: { fn: "url.domainToASCII", params: [DYN], result: STRING },
      domainToUnicode: { fn: "url.domainToUnicode", params: [DYN], result: STRING },
      urlToHttpOptions: { fn: "url.toHttpOptions", params: [DYN], result: DYN },
    },
    child_process: {
      // spawnSync's and spawn's call completions are entirely special-cased
      // (an omitted args list completes to an empty string[]; spawnSync
      // accepts its documented literal options, while spawn supports the
      // stdio/detached/env/cwd/windowsHide/shell subset — see
      // lowerBuiltinModuleCall); the
      // entries carry the canonical shapes.
      spawnSync: { fn: "cp.spawnSync", params: [STRING, arrayOf(STRING)], result: SPAWNRES_T },
      spawn: { fn: "cp.spawn", params: [STRING, arrayOf(STRING)], result: CHILD_T },
      fork: { fn: "cp.fork", params: [STRING, arrayOf(STRING)], result: CHILD_T },
      // execFileSync(file, args?, options?) and execSync(command, options?)
      // share the cp.execSync runtime entry (execSync sets the shell flag);
      // both call completions are special-cased in lowerBuiltinModuleCall.
      // The entries carry canonical shapes for the coverage/fence machinery.
      execFileSync: { fn: "cp.execSync", params: [STRING, arrayOf(STRING)], result: STRING },
      execSync: { fn: "cp.execSync", params: [STRING], result: STRING },
    },
    // node:util lowers through dedicated paths: promisify
    // only in the const-binding-over-execFile shape — recognized in
    // lowerVarDecl / collectGlobals BEFORE any call lowering runs — and
    // inspect/format/formatWithOptions plus parseArgs through the util spoke
    // (lower-inspect.ts: per-type synthesized traversal helpers,
    // compile-time format strings and the runtime formatter for the others,
    // checked-dynamic config/result for
    // parseArgs), which both dispatch paths try before the generic table.
    // parseArgs is tabled as well so the generated surface manifest records
    // the dedicated static member; the spoke owns its optional arity and
    // call-site-specific result type before this canonical signature is used.
    util: {
      styleText: {
        fn: "util.styleText",
        params: [DYN, DYN, DYN],
        result: STRING,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      isDeepStrictEqual: {
        fn: "util.isDeepStrictEqual",
        params: [DYN, DYN, DYN],
        result: BOOL,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      // The argument is checked at runtime: a promise marks its rejection
      // handled, anything else throws ERR_INVALID_ARG_TYPE (the lowering in
      // the util spoke supplies the missing-argument undefined).
      markPromiseAsHandled: {
        fn: "util.markPromiseAsHandled",
        params: [DYN],
        result: VOID,
        valueParams: exactValueParams(DYN),
      },
      // The argument is checked at runtime and the same signal answers
      // (a non-signal throws ERR_INVALID_ARG_TYPE); the controller is an
      // ordinary AbortController whose signal is marked the same way.
      transferableAbortSignal: {
        fn: "util.transferableAbortSignal",
        params: [DYN],
        result: DYN,
        valueParams: exactValueParams(DYN),
      },
      transferableAbortController: {
        fn: "util.transferableAbortController",
        params: [],
        result: DYN,
        valueParams: exactValueParams(),
      },
      // Node reads no argument and answers undefined; the argument (and any
      // surplus) is still evaluated.
      setTraceSigInt: {
        fn: "util.setTraceSigInt",
        params: [DYN],
        result: VOID,
        valueParams: exactValueParams(DYN),
      },
      parseArgs: { fn: "util.parseArgs", params: [DYN], result: DYN },
      aborted: {
        fn: "util.aborted",
        params: [DYN, DYN],
        result: DYN,
        valueParams: [
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      diff: {
        fn: "util.diff",
        params: [DYN, DYN],
        result: DYN,
        valueParams: [
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      debounce: {
        fn: "util.debounce",
        params: [DYN, DYN, DYN],
        result: DYN,
        valueLength: 2,
        valueParams: [
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      throttle: {
        fn: "util.throttle",
        params: [DYN, DYN, DYN, DYN],
        result: DYN,
        valueLength: 3,
        valueParams: [
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      convertProcessSignalToExitCode: {
        fn: "util.signalExitCode",
        params: [DYN],
        result: F64,
        valueParams: [{ mode: "optional", type: DYN, defaultValue: undefined }],
      },
      // The deprecated helpers report DEP0044 and DEP0060 on their first call.
      isArray: {
        fn: "util.isArrayDeprecated",
        params: [DYN],
        result: BOOL,
        valueParams: [{ mode: "optional", type: DYN, defaultValue: undefined }],
      },
      _extend: {
        fn: "util.extend",
        params: [DYN, DYN],
        result: DYN,
        valueParams: [
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      parseEnv: { fn: "util.parseEnv", params: [DYN], result: DYN },
      getSystemErrorName: {
        fn: "util.getSystemErrorName",
        params: [DYN],
        result: STRING,
        valueParams: exactValueParams(DYN),
      },
      getSystemErrorMessage: {
        fn: "util.getSystemErrorMessage",
        params: [DYN],
        result: STRING,
        valueParams: exactValueParams(DYN),
      },
      getSystemErrorMap: { fn: "util.systemErrorEntries", params: [], result: DYN },
      stripVTControlCharacters: {
        fn: "util.stripVTControlCharacters",
        params: [DYN],
        result: STRING,
        valueParams: exactValueParams(DYN),
      },
      toUSVString: {
        fn: "util.toUSVString",
        params: [DYN],
        result: STRING,
        valueParams: exactValueParams(DYN),
      },
      // The function helpers take checked-dynamic arguments and answer native
      // dyn functions, which a static function slot checks when it receives
      // one (lowerUtilCallableCall in the util spoke).
      inherits: {
        fn: "util.inherits",
        params: [DYN, DYN],
        result: VOID,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
        ],
      },
      deprecate: {
        fn: "util.deprecate",
        params: [DYN, DYN, DYN, DYN],
        result: DYN,
        valueLength: 3,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      callbackify: {
        fn: "util.callbackify",
        params: [DYN],
        result: DYN,
        valueParams: [{ mode: "required", type: DYN }],
      },
      debuglog: {
        fn: "util.debuglog",
        params: [DYN, DYN],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
      },
      // util.debug is util.debuglog, under its name.
      debug: {
        fn: "util.debuglog",
        params: [DYN, DYN],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        valueName: "debuglog",
      },
    },
    // The util/types spoke supplies the probe name to the shared brand check.
    "util/types": {
      isArgumentsObject: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isModuleNamespaceObject: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isAnyArrayBuffer: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isArrayBuffer: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isArrayBufferView: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isDataView: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isTypedArray: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isUint8Array: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isUint8ClampedArray: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isUint16Array: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isUint32Array: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isInt8Array: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isInt16Array: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isInt32Array: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isFloat32Array: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isFloat64Array: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isMap: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isSet: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isWeakMap: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isWeakSet: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isRegExp: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isNativeError: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isPromise: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isProxy: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isAsyncFunction: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isGeneratorFunction: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isGeneratorObject: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isDate: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isSharedArrayBuffer: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isMapIterator: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isSetIterator: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isKeyObject: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isNumberObject: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isStringObject: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isBooleanObject: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isBigIntObject: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isSymbolObject: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isBoxedPrimitive: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isBigInt64Array: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isBigUint64Array: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isFloat16Array: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isCryptoKey: { fn: "util.typeIs", params: [DYN], result: BOOL },
      isExternal: { fn: "util.typeIs", params: [DYN], result: BOOL },
    },
    buffer: {
      // Node 24's deprecate(SlowBuffer): DEP0030 on the first call, then
      // allocUnsafeSlow's validation and an unpooled Buffer.
      SlowBuffer: {
        fn: "buffer.slowBuffer",
        params: [DYN],
        result: BYTES_U8,
        valueParams: [{ mode: "optional", type: DYN, defaultValue: undefined }],
        valueLength: 1,
        valueName: "deprecated",
      },
      isAscii: { fn: "buffer.isAscii", params: [DYN], result: BOOL },
      isUtf8: { fn: "buffer.isUtf8", params: [DYN], result: BOOL },
      transcode: { fn: "buffer.transcode", params: [DYN, DYN, DYN], result: BYTES_U8 },
    },
    tty: {
      isatty: {
        fn: "process.isTTY",
        params: [F64],
        result: BOOL,
        // As a value (loggers store `tty.isatty`), the adapter takes any
        // argument: a value that is not an integral fd answers false, and is
        // never coerced.
        valueFn: "process.isTTYValue",
        valueParams: [{ mode: "optional", type: DYN, defaultValue: undefined }],
        valueLength: 1,
      },
    },
    process: {
      loadEnvFile: { fn: "process.loadEnvFile", params: [DYN], result: VOID },
      execve: {
        fn: "process.execve",
        params: [DYN, DYN, DYN],
        result: VOID,
        valueParams: [
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        valueLength: 1,
      },
      // Every spelling of process.cwd as a value is this one function, which
      // reads the directory when it is called. Node's main thread wraps it
      // under the name "wrappedCwd"; a worker sees the unwrapped function,
      // whose name is "".
      cwd: {
        fn: "process.cwd",
        params: [],
        result: STRING,
        valueParams: [],
        valueName: "wrappedCwd",
        valueNameMainThreadOnly: true,
      },
    },
    // node:string_decoder's surface is the StringDecoder CLASS — new/write/
    // end are special-cased (lowerNew + lowerStringDecoderMethodCall); no
    // function members exist to table.
    string_decoder: {},
    // node:querystring — the legacy query-string codec (NOT URLSearchParams;
    // the escaping and '+' rules differ). escape/unescape ride the table
    // path directly; parse and stringify are special-cased in
    // lowerBuiltinModuleCall (parse's result is the call site's mapped
    // ParsedUrlQuery dictionary — the networkInterfaces verification stance
    // — and its sep/eq/options complete there; stringify's object argument
    // crosses as a dyn value). decode/encode are Node's own aliases of
    // parse/stringify (`const decode = parse` in lib/querystring.js) and
    // route to the same special cases; the entries carry canonical shapes.
    querystring: {
      parse: { fn: "qs.parse", params: [STRING], result: VOID },
      decode: { fn: "qs.parse", params: [STRING], result: VOID },
      stringify: { fn: "qs.stringify", params: [DYN], result: STRING },
      encode: { fn: "qs.stringify", params: [DYN], result: STRING },
      escape: {
        fn: "qs.escape",
        params: [STRING],
        result: STRING,
        valueParams: [{ mode: "required", type: STRING }],
      },
      unescape: {
        fn: "qs.unescape",
        params: [STRING],
        result: STRING,
        valueParams: [{ mode: "required", type: STRING }],
      },
      unescapeBuffer: { fn: "qs.unescapeBuffer", params: [STRING, BOOL], result: BYTES_U8 },
    },
    // node:punycode (deprecated): punycode.js 2.1.0's conversions over
    // strings (scr_url.c). ucs2.decode/encode are members of the module's
    // ucs2 object, dispatched as module members (builtinMemberOf). The
    // DEP0040 report rides the module's load sites (punycodeLoadWarning).
    punycode: {
      decode: { fn: "punycode.decode", params: [STRING], result: STRING },
      encode: { fn: "punycode.encode", params: [STRING], result: STRING },
      toASCII: { fn: "punycode.toASCII", params: [STRING], result: STRING },
      toUnicode: { fn: "punycode.toUnicode", params: [STRING], result: STRING },
      "ucs2.decode": { fn: "punycode.ucs2Decode", params: [STRING], result: arrayOf(F64) },
      "ucs2.encode": { fn: "punycode.ucs2Encode", params: [arrayOf(F64)], result: STRING },
    },
    // node:constants (deprecated) is one frozen object (Object.assign of
    // os.constants' groups, fs.constants and crypto.constants): bindings of
    // the module read it as a checked-dynamic value (builtinConstantsObject).
    constants: {},
    // node:sea: a compiled program is not a Node single-executable
    // application and holds no injected assets, so the module answers what
    // Node answers outside one. isSea() is false; the asset readers check
    // their arguments in lib/sea.js's order (getAsset's encoding when given,
    // then the key) and throw ERR_NOT_IN_SINGLE_EXECUTABLE_APPLICATION. The
    // rows are in Node's key order, which the module object reports.
    sea: {
      isSea: { fn: "sea.isSea", params: [], result: BOOL, valueParams: [] },
      getAsset: {
        fn: "sea.getAsset",
        params: [STRING, STRING],
        result: DYN,
        defaults: [""],
        valueParams: [
          { mode: "required", type: STRING, name: "key" },
          { mode: "optional", type: STRING, defaultValue: "", name: "encoding" },
        ],
        valueOrder: [1, 0],
        valueLength: 2,
      },
      getRawAsset: {
        fn: "sea.getRawAsset",
        params: [STRING],
        result: DYN,
        valueParams: [{ mode: "required", type: STRING, name: "key" }],
      },
      getAssetAsBlob: {
        fn: "sea.getAssetAsBlob",
        params: [STRING, DYN],
        result: DYN,
        valueParams: [
          { mode: "required", type: STRING, name: "key" },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        valueLength: 2,
      },
      getAssetKeys: { fn: "sea.getAssetKeys", params: [], result: DYN, valueParams: [] },
    },
    // node:readline: createInterface's options are entirely special-cased
    // (exactly { input: process.stdin, output?: process.stdout } — see
    // lowerBuiltinModuleCall); the entry carries the canonical shape. The
    // interface's question/close/on lower through
    // lowerReadlineMethodCall.
    readline: {
      createInterface: { fn: "rl.create", params: [], result: F64 },
    },
    // node:readline/promises: the same Interface with the promise question
    // (lowerReadlineMethodCall tells the forms apart by the call's result).
    "readline/promises": {
      createInterface: { fn: "rl.create", params: [], result: F64 },
    },
    // node:net and node:http lower ENTIRELY through the server spoke
    // (lower-server.ts — every call shape is special-cased: closures, the
    // optional connect host, writeHead's literal headers); the member list
    // is the lower-server dispatch there. The modules still need keys here so future
    // table entries have a home, and so the "recognized module, unlowered
    // member" fence wording applies.
    net: {
      // The process-wide autoSelectFamily setting and its attempt-timeout
      // budget: runtime state in the core unit (never links scr_net.c by
      // itself), true and 250ms by default like Node's.
      getDefaultAutoSelectFamily: { fn: "net.getDefaultAutoSel", params: [], result: BOOL },
      setDefaultAutoSelectFamily: { fn: "net.setDefaultAutoSel", params: [DYN], result: VOID },
      getDefaultAutoSelectFamilyAttemptTimeout: {
        fn: "net.getAutoSelTimeout",
        params: [],
        result: F64,
      },
      setDefaultAutoSelectFamilyAttemptTimeout: {
        fn: "net.setAutoSelTimeout",
        params: [DYN],
        result: VOID,
      },
      // Node's IPv4Reg / IPv6Reg tests over String(input).
      isIP: { fn: "net.isIP", params: [DYN], result: F64 },
      isIPv4: { fn: "net.isIPv4", params: [DYN], result: BOOL },
      isIPv6: { fn: "net.isIPv6", params: [DYN], result: BOOL },
    },
    http: {},
    // node:tls and node:https ride the same spoke (tls.createServer's
    // options + secureConnection handler, https.createServer, and the
    // https client's rejectUnauthorized/ca options are all special-cased
    // in lower-server.ts).
    tls: {},
    https: {},
    // node:dgram and node:dns lower ENTIRELY through the dgram spoke
    // (lower-dgram.ts — createSocket's option literal, dns.lookup's
    // options + callback, and the Socket method surface are all
    // special-cased); the keys exist for the same reason net/http's do.
    dgram: {},
    dns: {},
    // node:dns/promises rides the same spoke (lookup's promise form).
    "dns/promises": {},
    // node:v8: getHeapStatistics answers allocator-derived figures in
    // Node's shape (builtins/v8.ts — the entry carries the canonical
    // shape); every other member fences with the by-design reason
    // (builtinFenceHintOf).
    v8: {
      getHeapStatistics: { fn: "process.memoryUsageTake", params: [], result: VOID },
    },
    // node:module's compile cache family (lowerCompileCacheCall in
    // builtins/module-resolution.ts completes a call; these rows carry the
    // function values). A compiled program loads no JavaScript to cache:
    // enableCompileCache validates its argument as Node does and answers the
    // DISABLED status, getCompileCacheDir answers undefined and
    // flushCompileCache writes nothing. The module's other members keep
    // their own lowerings (createRequire, isBuiltin, builtinModules,
    // syncBuiltinESMExports).
    module: {
      enableCompileCache: {
        fn: "module.compileCacheEnable",
        params: [DYN],
        result: DYN,
        valueParams: [{ mode: "optional", type: DYN, defaultValue: undefined }],
        valueLength: 1,
      },
      getCompileCacheDir: {
        fn: "module.compileCacheDir",
        params: [],
        result: DYN,
        valueParams: [],
      },
      flushCompileCache: {
        fn: "module.compileCacheFlush",
        params: [DYN],
        result: DYN,
        valueParams: [{ mode: "optional", type: DYN, defaultValue: undefined }],
        valueLength: 0,
      },
      // node:module's source-map support (lowerSourceMapsCall in
      // builtins/module-resolution.ts completes a call; these rows carry the
      // function values). A compiled program registers no source map: the
      // record answers the flags the program set, exactly as Node's frozen
      // { enabled, nodeModules, generatedCode } answers them, and
      // findSourceMap answers undefined.
      getSourceMapsSupport: {
        fn: "module.sourceMapsSupport",
        params: [],
        result: DYN,
        valueParams: [],
      },
      setSourceMapsSupport: {
        fn: "module.setSourceMapsSupport",
        params: [DYN, DYN],
        result: VOID,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        // Node's options parameter is defaulted, so the function's length is
        // one even though the adapter takes two.
        valueLength: 1,
      },
      findSourceMap: {
        fn: "module.findSourceMap",
        params: [DYN],
        result: DYN,
        valueParams: [{ mode: "required", type: DYN }],
      },
    },
    // node:stream/web re-exports the web stream globals (the same objects);
    // its members lower through the globals' own paths. ReadableStreamTee is
    // the one function beside them (webstream.tee), the default tee with an
    // optional structuredClone of the second branch's chunks.
    "stream/web": {
      ReadableStreamTee: {
        fn: "webstream.tee",
        params: [DYN, DYN],
        result: DYN,
        valueParams: [
          { mode: "required", type: DYN },
          { mode: "optional", type: DYN, defaultValue: undefined },
        ],
        valueLength: 1,
      },
    },
    // node:assert lowers ENTIRELY through the assert spoke (lower-assert.ts
    // — every call shape is special-cased: optional messages complete, the
    // comparisons pick per-type libCalls, deep equality synthesizes
    // helpers); the keys exist so unlowered members fence module-qualified
    // with the hints below.
    assert: {},
    "assert/strict": {},
    // node:test lowers ENTIRELY through the test spoke (lower-test.ts —
    // registrations, suites, hooks, the TestContext surface); the key
    // exists so unlowered members fence module-qualified.
    test: {},
    // node:stream/promises lowers through the stream spoke too
    // (lower-stream.ts — finished/pipeline's promise forms special-case
    // their stream arguments exactly like the callback forms); the key
    // exists so unlowered members fence module-qualified.
    "stream/promises": {},
    // node:stream/consumers rides the stream spoke as well (text/json/
    // buffer/arrayBuffer special-case their stream argument); blob fences
    // module-qualified with the pointed hint below.
    "stream/consumers": {},
    // node:timers/promises — the delay-only setTimeout and bare setImmediate
    // (void promises the shared timer heap settles), and scheduler.wait /
    // scheduler.yield, which Node defines as setTimeout(delay, undefined,
    // options) and setImmediate(). The arity completion (omitted delay =
    // Node's 1ms) and the value/options fences are special-cased in
    // lowerBuiltinModuleCall; these entries carry the canonical shapes and
    // route the dispatch.
    "timers/promises": {
      setTimeout: { fn: "tp.setTimeout", params: [F64], result: { kind: "promise", inner: VOID } },
      setImmediate: { fn: "tp.setImmediate", params: [], result: { kind: "promise", inner: VOID } },
      "scheduler.wait": {
        fn: "tp.setTimeout",
        params: [F64],
        result: { kind: "promise", inner: VOID },
      },
      "scheduler.yield": {
        fn: "tp.setImmediate",
        params: [],
        result: { kind: "promise", inner: VOID },
      },
    },
    // node:diagnostics_channel — the pub/sub core. channel() answers an f64
    // handle (type-mapper.ts maps Channel to F64); the subscriber arguments box
    // into the checked-dynamic tree (special-cased in lowerBuiltinModuleCall — the entries
    // carry canonical shapes and route the dispatch). The Channel method
    // surface lowers through lowerDiagnosticsChannelMethodCall/lowerDiagnosticsChannelProperty.
    // node:async_hooks — the hook registry and the execution-id reads. The
    // callbacks object crosses as a dyn value and AsyncHook values are
    // checked-dynamic handles (type-mapper.ts), so the members lower in
    // lowerAsyncHooksMethodCall/lowerAsyncHooksCall.
    async_hooks: {
      createHook: { fn: "ah.createHook", params: [DYN], result: DYN },
      executionAsyncId: { fn: "ah.executionId", params: [], result: F64 },
      triggerAsyncId: { fn: "ah.triggerId", params: [], result: F64 },
      executionAsyncResource: { fn: "ah.executionResource", params: [], result: DYN },
    },
    diagnostics_channel: {
      channel: { fn: "dc.channel", params: [STRING], result: F64 },
      subscribe: { fn: "dc.subscribe", params: [STRING, DYN], result: VOID },
      unsubscribe: { fn: "dc.unsubscribe", params: [STRING, DYN], result: BOOL },
      hasSubscribers: { fn: "dc.hasSubscribers", params: [STRING], result: BOOL },
      // The string form's canonical shape; the collection form (an object
      // literal of five Channels) is special-cased in lowerBuiltinModuleCall.
      tracingChannel: { fn: "dc.tracingChannel", params: [STRING], result: F64 },
    },
    // node:trace_events — createTracing answers a native Tracing handle
    // (type-mapper.ts maps Tracing to the checked-dynamic value, so member
    // reads and enable()/disable() ride the dyn tree); the options object
    // crosses as a dyn value (special-cased in lowerBuiltinModuleCall).
    trace_events: {
      createTracing: { fn: "te.createTracing", params: [DYN], result: DYN },
      getEnabledCategories: { fn: "te.getEnabledCategories", params: [], result: DYN },
    },
  };
}

/** node:dns's DNS error-code constants: the `code` a resolver failure
 * carries, exported by node:dns and node:dns/promises alike. */
const DNS_ERROR_CODES: Record<string, string> = {
  NODATA: "ENODATA",
  FORMERR: "EFORMERR",
  SERVFAIL: "ESERVFAIL",
  NOTFOUND: "ENOTFOUND",
  NOTIMP: "ENOTIMP",
  REFUSED: "EREFUSED",
  BADQUERY: "EBADQUERY",
  BADNAME: "EBADNAME",
  BADFAMILY: "EBADFAMILY",
  BADRESP: "EBADRESP",
  CONNREFUSED: "ECONNREFUSED",
  TIMEOUT: "ETIMEOUT",
  EOF: "EOF",
  FILE: "EFILE",
  NOMEM: "ENOMEM",
  DESTRUCTION: "EDESTRUCTION",
  BADSTR: "EBADSTR",
  BADFLAGS: "EBADFLAGS",
  NONAME: "ENONAME",
  BADHINTS: "EBADHINTS",
  NOTINITIALIZED: "ENOTINITIALIZED",
  LOADIPHLPAPI: "ELOADIPHLPAPI",
  ADDRGETNETWORKPARAMS: "EADDRGETNETWORKPARAMS",
  CANCELLED: "ECANCELLED",
};

/** node:dns's getaddrinfo hint flags per TARGET libc. Node re-exports the
 * three values its c-ares binding compiled against (src/cares_wrap.cc's
 * NODE_DEFINE_CONSTANT of AI_ADDRCONFIG/AI_ALL/AI_V4MAPPED), so they are
 * the target's <netdb.h> macros, not a portable libuv normalization:
 * glibc and musl number them 0x20/0x10/0x8, while the BSD headers (macOS)
 * and Windows' ws2tcpip.h use 0x400/0x100/0x800. Node:dns's own values
 * follow the platform the program runs on, which is why the differential
 * corpus sees 32 16 8 on Linux and 1024 256 2048 on macOS. */
const DNS_HINT_CONSTS: Record<string, Record<string, number> | undefined> = {
  // AI_ADDRCONFIG, AI_ALL, AI_V4MAPPED (glibc netdb.h; musl matches).
  linux: { ADDRCONFIG: 0x0020, ALL: 0x0010, V4MAPPED: 0x0008 },
  // BSD netdb.h (macOS/iOS) and ws2tcpip.h (win32) agree.
  darwin: { ADDRCONFIG: 0x0400, ALL: 0x0100, V4MAPPED: 0x0800 },
  win32: { ADDRCONFIG: 0x0400, ALL: 0x0100, V4MAPPED: 0x0800 },
};

/** Builtin-module CONSTANTS (value reads of named imports): each lowers to
 * a literal of its value's kind. The bare-module values are the TARGET
 * platform's (builtinModuleConstOf swaps the win32 values in under a win32
 * triple — Node's own platform conditionals); the named namespaces answer
 * THEIR platform's constants everywhere. Worker metadata uses these names
 * for inventory but reads the current runtime context in its dedicated
 * lowering. Cluster metadata describes a directly-run native executable. */
export const BUILTIN_MODULE_CONSTS: Record<
  string,
  Record<string, string | number | boolean | undefined> | undefined
> = {
  http: { maxHeaderSize: 16384 },
  // Node's default protocol range, the TLS 1.2 to 1.3 range the bundled
  // mbedTLS negotiates
  tls: {
    DEFAULT_MIN_VERSION: "TLSv1.2",
    DEFAULT_MAX_VERSION: "TLSv1.3",
    DEFAULT_ECDH_CURVE: "auto",
  },
  path: { sep: "/", delimiter: ":" },
  "path/posix": { sep: "/", delimiter: ":" },
  "path/win32": { sep: "\\", delimiter: ";" },
  os: { EOL: "\n", devNull: "/dev/null" },
  // SHARE_ENV is a symbol, not a constant value: its entry keeps the member
  // in the namespace inventory, and the worker lowering supplies the value.
  worker_threads: { isMainThread: true, threadId: 0, SHARE_ENV: undefined },
  // The boolean members are RUNTIME reads (a compiled program can be
  // either a primary or a worker): their rows stay here for the namespace
  // inventory, and lower-cluster.ts claims every read before this table.
  cluster: {
    isPrimary: true,
    isMaster: true,
    isWorker: false,
    SCHED_NONE: 1,
    SCHED_RR: 2,
  },
  punycode: { version: "2.1.0" },
  // The largest Buffer length, the bound the allocation checks use; V8's
  // string length limit (code units), and the inspect preview width.
  buffer: {
    kMaxLength: 9007199254740991,
    kStringMaxLength: 536870888,
    INSPECT_MAX_BYTES: 50,
  },
  // zlib's module-level copies of its constants (every member outside
  // BROTLI_*, Node's own loop over zlib.constants).
  zlib: Object.fromEntries(
    Object.entries(ZLIB_CONSTANTS).filter(([name]) => !name.startsWith("BROTLI")),
  ),
  // node:dns's getaddrinfo hints are the target libc's AI_* values
  // (builtinModuleConstOf selects them from DNS_HINT_CONSTS); the names
  // live here so the inventory, fence and manifest walks see them, and
  // the glibc numbers are the fallback for a target with no entry. The
  // error codes are the module's exported strings; node:dns/promises
  // exports the same ones.
  dns: { ADDRCONFIG: 32, ALL: 16, V4MAPPED: 8, ...DNS_ERROR_CODES },
  "dns/promises": { ...DNS_ERROR_CODES },
};

/** ALTERNATE libCall spellings of tabled builtin members: lowerings the
 * dispatch special-cases around the table row (Buffer/fd/options forms,
 * the JS checked-validation variants) still ARE the member's surface —
 * the sidecar's determinism attestation demotes on them by prefix, so the
 * member's fence detector must witness them too (fencing one spelling
 * fences the operation, the trimLeft/trimStart rule). Keyed like
 * builtinModuleFns(); consumed by the fence taxonomy
 * (library/fence-eval.ts) and the attestation-parity test. */
export const BUILTIN_MODULE_FN_ALIASES: Record<
  string,
  Record<string, readonly IrLibFn[] | undefined> | undefined
> = {
  url: {
    fileURLToPath: ["url.fileURLToPathStr", "url.fileURLToPathUrl", "url.fileURLToPathChecked"],
    pathToFileURL: ["url.pathToFileURL", "url.pathToFileURLPlatform", "url.pathToFileURLWin32"],
  },
  fs: {
    openAsBlob: ["fs.openAsBlob"],
    // Every flag and mode spelling the lowering selects: inline numeric O_*
    // flags (the target-neutral mask), raw open(2) bits, the octal-string
    // creation mode, and the forms whose flags or mode only the runtime
    // knows.
    openSync: [
      "fs.openNumericSync",
      "fs.openStrModeSync",
      "fs.openNativeSync",
      "fs.openDynSync",
      "fs.openModeDynSync",
      "fs.openNativeStrSync",
      "fs.openNativeDynSync",
      "fs.openNumericStrSync",
      "fs.openNumericDynSync",
    ],
    // The Buffer path: the typed entry point for a statically typed one
    // (fs.existsSyncBytes), and the value form when only the runtime knows
    // the arm (fs.existsSyncValue, which reports DEP0187 for other values).
    existsSync: ["fs.existsSyncValue", "fs.existsSyncBytes"],
    // The Buffer form (no encoding), the fd forms (readFileSync(fd[,
    // "utf8"])), and the checked-dynamic encoding form.
    readFileSync: [
      "fs.readFileSyncBuf",
      "fs.readFileSyncBytes",
      "fs.readFileSyncDyn",
      "fs.readFileSyncStrOpts",
      "fs.readFileSyncBytesOpts",
      "fs.readFileEncoded",
      "fs.readFdEncoded",
      "fs.readFdSync",
      "fs.readFdSyncBytes",
      "fs.readFdDyn",
      "fs.readFdBytesDyn",
      // The runtime encoding's check before a URL path converts
      // (fs-paths.ts).
      "fs.checkReadEncoding",
    ],
    // The string source's check before a URL destination converts
    // (fs-paths.ts).
    copyFileSync: ["fs.checkPath", "fs.copyFileFlagsSync"],
    renameSync: ["fs.checkPath"],
    copyFile: ["fs.checkPath", "fsp.copyFileFlags"],
    rename: ["fs.checkPath"],
    readlinkSync: ["fs.readlinkSyncStr", "fs.readlinkSyncBuffer"],
    // The bytes-data form, the { mode } options form, the file-descriptor
    // data form, and the { encoding, mode, flag } option-record forms over
    // string and bytes data.
    writeFileSync: [
      "fs.writeFileSyncBytes",
      "fs.writeFileSyncBytesFlags",
      "fs.writeFileSyncData",
      "fs.writeFileSyncDataFlags",
      "fs.writeFileModeSync",
      "fs.writeFileFlagsSync",
      "fs.writeFileSyncFd",
      "fs.writeFileSyncFdData",
      "fs.writeFileOptionsSync",
      "fs.writeFileBytesOptionsSync",
      "fs.writeFileDataOptionsSync",
      "fs.writeFileOptionsDynModeSync",
      "fs.writeFileBytesOptionsDynModeSync",
      "fs.writeFileDataOptionsDynModeSync",
      "fs.writeFdDyn",
      "fs.writeFdOptionsDyn",
    ],
    // The data forms (bytes, and the checked argument whose type the call
    // site did not pin down) and the { encoding, mode, flag } option-record
    // forms over them.
    appendFileSync: [
      "fs.appendFileSyncBytes",
      "fs.appendFileSyncData",
      "fs.appendFileOptionsSync",
      "fs.appendFileBytesOptionsSync",
      "fs.appendFileDataOptionsSync",
      "fs.appendFileOptionsDynModeSync",
      "fs.appendFileBytesOptionsDynModeSync",
      "fs.appendFileDataOptionsDynModeSync",
      "fs.writeFdDyn",
      "fs.writeFdOptionsDyn",
    ],
    // The fs stream members (bytesRead/bytesWritten, pending, path, close),
    // and the constructor's spelling for options that can hold a signal.
    createReadStream: [
      "fs.createReadStreamSignal",
      "fs.fsStreamBytes",
      "fs.fsStreamPending",
      "fs.fsStreamPath",
      "fs.fsStreamPropDyn",
      "fs.fsStreamClose",
      "fs.fsStreamCloseCb",
    ],
    createWriteStream: [
      "fs.createWriteStreamSignal",
      "fs.fsStreamBytes",
      "fs.fsStreamPending",
      "fs.fsStreamPath",
      "fs.fsStreamPropDyn",
      "fs.fsStreamClose",
      "fs.fsStreamCloseCb",
    ],
    // The utf8 string overload and the run-time-checked argument forms;
    // the table row is the Buffer-window form.
    writeSync: ["fs.writeStrSync", "fs.writeSyncArgs"],
    // The form whose arguments Node checks at run time.
    readSync: ["fs.readSyncArgs"],
    // The same run-time ladder over a descriptor the call site did not pin
    // down.
    readvSync: ["fs.readvSyncDyn"],
    writevSync: ["fs.writevSyncDyn"],
    ftruncateSync: ["fs.ftruncateSyncDyn"],
    closeSync: ["fs.closeSyncDyn"],
    fsyncSync: ["fs.fsyncSyncDyn"],
    fdatasyncSync: ["fs.fdatasyncSyncDyn"],
    fchownSync: ["fs.fchownSyncDyn"],
    // The bare mode, the { recursive, mode } option lowerings, the forms
    // keeping Node's first-created-directory answer, and the runtime-ladder
    // form for an options value the compiler cannot read.
    mkdirSync: [
      "fs.mkdirModeSync",
      "fs.mkdirModeStrSync",
      "fs.mkdirRecursiveSync",
      "fs.mkdirRecursiveModeSync",
      "fs.mkdirObjSync",
      "fs.mkdirObjStrSync",
      "fs.mkdirObjVoidSync",
      "fs.mkdirObjStrVoidSync",
      "fs.mkdirModeValueSync",
      "fs.mkdirModeStrValueSync",
      "fs.mkdirDynSync",
      "fs.mkdirDynVoidSync",
    ],
    // The { recursive, force } and maxRetries/retryDelay option lowerings.
    rmSync: ["fs.rmOptsSync", "fs.rmRetrySync"],
    // The { withFileTypes: true } Dirent form, the { recursive: true } walk,
    // and the { encoding: "buffer" } name form.
    readdirSync: [
      "fs.readdirTypesSync",
      "fs.readdirTypesRecursiveSync",
      "fs.readdirRecursiveSync",
      "fs.readdirBytesSync",
      "fs.readdirEncodedSync",
    ],
    // The { throwIfNoEntry } probe form and the run-time option ladder
    // (bigint and throwIfNoEntry read off a value only the runtime knows).
    statSync: ["fs.statProbeSync", "fs.statSyncDyn"],
    // realpathSync and realpathSync.native read as function values.
    realpathSync: ["fs.realpathValue"],
    "realpathSync.native": ["fs.realpathValue"],
    lstatSync: ["fs.lstatProbeSync", "fs.lstatSyncDyn"],
    // The run-time option ladder over options the compiler cannot read.
    fstatSync: ["fs.fstatSyncDyn"],
    globSync: ["fs.globTypesSync"],
    // The JS-source validation-ladder variant (lowerFsLadderCall): the
    // real mkdtemp runs when the options leave utf8 semantics.
    mkdtempSync: ["fs.mkdtempSyncChk"],
    // lchmodSync is chmod's no-follow spelling, JS-ladder only (TypeScript
    // callers fence per site); the ladder runs the REAL lchmod on APPLE,
    // so the chmod fence witnesses it — fencing one spelling fences the
    // operation.
    // The octal-string and run-time-checked mode forms (lowerFsModeSyncCall).
    chmodSync: ["fs.lchmodSyncChk", "fs.chmodSyncStr", "fs.chmodSyncDyn"],
    fchmodSync: ["fs.fchmodSyncStr", "fs.fchmodSyncDyn"],
    // The two-argument listener form.
    watch: ["fs.watchCb"],
  },
  "fs/promises": {
    // The Buffer form (no encoding) and the runtime-encoding forms.
    readFile: ["fsp.readFileBytes", "fsp.readFileEncoded"],
    readlink: ["fsp.readlinkStr", "fsp.readlinkBuffer"],
    // The string-data and Uint8Array/Buffer-data { mode, flag } options
    // forms (and the Buffer-data two-argument write).
    writeFile: [
      "fsp.writeFileMode",
      "fsp.writeFileFlags",
      "fsp.writeFileBytes",
      "fsp.writeFileBytesFlags",
      "fsp.writeFileData",
      "fsp.writeFileDataFlags",
    ],
    // The { withFileTypes: true } Dirent form and the { encoding: "buffer" } names.
    readdir: [
      "fsp.readdirTypes",
      "fsp.readdirTypesRecursive",
      "fsp.readdirRecursive",
      "fsp.readdirBytes",
      "fsp.readdirEncoded",
    ],
    glob: ["fsp.globTypes"],
    // The bytes-data form and the checked-data-argument form.
    appendFile: ["fsp.appendFileBytes", "fsp.appendFileData"],
    // The options forms.
    rm: ["fsp.rmOpts", "fsp.rmRetry"],
  },
  crypto: {
    // The composed randomBytes(n).toString(enc) chain keeps its one-libCall
    // lowering (lowerCryptoComposedCall), while the callback overload has
    // its own adapter spelling. Both remain the randomBytes surface, as does
    // the util.promisify form.
    randomBytes: [
      "crypto.randomBytesToString",
      "crypto.randomBytesCb",
      "crypto.randomBytesPromise",
      // Node's own argument checks for the sizes, callbacks and surplus
      // arguments the declared overloads do not describe.
      "crypto.randomBytesAny",
      "crypto.randomBytesAnyCb",
    ],
    // Omitting size fills from offset through the rest of the Buffer and
    // uses a separate runtime entry point for Node's exact bounds checks.
    // Views of every kind return themselves; other buffers take the Dyn form.
    randomFillSync: [
      "crypto.randomFillRest",
      "crypto.randomFillView",
      "crypto.randomFillViewRest",
      "crypto.randomFillSyncDyn",
    ],
    randomFill: [
      "crypto.randomFillCbDyn",
      "crypto.randomFillPromise",
      "crypto.randomFillPromiseDyn",
    ],
    timingSafeEqual: ["crypto.timingSafeEqualDyn"],
    getRandomValues: ["crypto.getRandomValuesDyn"],
    randomInt: [
      "crypto.randomIntMax",
      "crypto.randomIntCb",
      "crypto.randomIntPromise",
      // Node's own checks for the bounds and callback forms the declared
      // overloads do not describe.
      "crypto.randomIntAny",
      "crypto.randomIntAnyCb",
    ],
    randomUUID: ["crypto.randomUUIDOpts"],
    // A callback only the dynamic checker can see takes the function gate
    // before the deferred call.
    generateKey: ["crypto.checkCallback"],
    // A sign or verify callback of a type the checker cannot prove is a
    // function may be undefined at run time, where Node answers
    // synchronously; a function takes the asynchronous entry point.
    sign: ["crypto.signOneshotCb", "crypto.signOneshotMaybe"],
    verify: ["crypto.verifyOneshotCb", "crypto.verifyOneshotMaybe"],
  },
  tty: {
    isatty: ["process.isTTYValue"],
  },
  os: {
    // lowerOsUserInfoCall assembles the record from scalar libCalls: one
    // snapshot call and the passwd fields, as text and as Buffers.
    userInfo: [
      "os.userInfoBegin",
      "os.userHomedir",
      "os.userHomedirBuf",
      "os.userShell",
      "os.userShellBuf",
      "os.userNameBuf",
      "os.userUid",
      "os.userGid",
    ],
    // lowerOsCpusCall reads the cpusTake snapshot through its accessors.
    cpus: ["os.cpusModel", "os.cpusField"],
    // The untyped callers' validating adapters (the JavaScript lane and the
    // untyped arm of the typed lane) read and set the same scheduling
    // priority: same surface, same fence.
    getPriority: ["os.getPriorityChk"],
    setPriority: ["os.setPriorityChk"],
  },
};

/** Ambient surfaces lowered through DEDICATED code paths (no lowering-table
 * row): the Date compositions, perf_hooks' performance.now, and the process
 * global's ambient reads and authority calls. These are the determinism
 * attestation's ground (library/ir-policy.ts's LIB_NONDETERMINISTIC_PREFIXES), so
 * each row projects one surface-manifest entry — a permanent, fenceable id
 * — and carries the libCall spellings that witness the surface's reach in
 * a compiled graph (the fence detector and the attestation must agree; the
 * parity test in tests/harness/surface-manifest.test.ts holds them to it). */
export interface AmbientSurfaceRow {
  /** The manifest entry id (stable diff key — permanent API). */
  id: string;
  kind: "stdlib" | "node-builtin";
  /** Human-readable surface name (the manifest's `name`). */
  name: string;
  /** The IrLibFn spellings whose reach witnesses the surface. */
  fns: readonly IrLibFn[];
  note?: string;
}

let ambientSurfaceRows: readonly AmbientSurfaceRow[] | undefined;

/** The ambient surface rows, built on the first call. */
export function ambientSurfaceFns(): readonly AmbientSurfaceRow[] {
  ambientSurfaceRows ??= buildAmbientSurfaceFns();
  return ambientSurfaceRows;
}

function buildAmbientSurfaceFns(): readonly AmbientSurfaceRow[] {
  return [
    {
      id: "node-builtin.worker_threads.Worker",
      kind: "node-builtin",
      name: "worker_threads.Worker",
      fns: ["worker.new"],
      note: "native threads with statically compiled entry points, workerData, argv and message events",
    },
    {
      id: "node-builtin.worker_threads.metadata",
      kind: "node-builtin",
      name: "worker_threads metadata",
      fns: [
        "worker.isMainThread",
        "worker.threadId",
        "worker.data",
        "worker.parentPort",
        "worker.resourceLimits",
        "worker.threadName",
        "worker.performance",
      ],
      note: "current-thread metadata and the worker's parent message port",
    },
    {
      id: "stdlib.sharedArrayBuffer",
      kind: "stdlib",
      name: "SharedArrayBuffer",
      fns: ["sharedArrayBuffer.new"],
      note: "fixed shared storage with context-local typed-array and DataView wrappers",
    },
    {
      id: "stdlib.blob",
      kind: "stdlib",
      name: "Blob",
      fns: ["blob.new", "blob.slice", "blob.text", "blob.bytes", "blob.arrayBuffer", "blob.is"],
      note: "immutable bytes with size, type, slice(), text(), bytes(), arrayBuffer() and structured cloning",
    },
    {
      id: "stdlib.file",
      kind: "stdlib",
      name: "File",
      fns: ["blob.fileNew"],
      note: "a Blob with name and lastModified (Date.now() when absent)",
    },
    {
      id: "stdlib.webcrypto.subtle",
      kind: "stdlib",
      name: "globalThis.crypto.subtle",
      fns: [
        "webcrypto.generateKey",
        "webcrypto.importKey",
        "webcrypto.exportKey",
        "webcrypto.encrypt",
        "webcrypto.decrypt",
        "webcrypto.wrapKey",
        "webcrypto.unwrapKey",
        "webcrypto.encapsulateBits",
        "webcrypto.encapsulateKey",
        "webcrypto.decapsulateBits",
        "webcrypto.decapsulateKey",
        "webcrypto.deriveBits",
        "webcrypto.deriveKey",
        "webcrypto.sign",
        "webcrypto.verify",
        "webcrypto.digest",
      ],
      note: "importKey, generateKey and exportKey (raw and jwk) for HMAC and AES keys, importKey for PBKDF2 and HKDF keys, AES-GCM, AES-CBC and AES-CTR encrypt and decrypt, wrapKey and unwrapKey of secret keys with AES-KW or those ciphers, PBKDF2 and HKDF deriveBits and deriveKey, HMAC sign and verify, generateKey, importKey, exportKey, sign and verify for ECDSA, Ed25519, RSASSA-PKCS1-v1_5 and RSA-PSS, ML-KEM encapsulateBits and decapsulateBits with their *Key forms, and SHA-1/SHA-2 digest; other methods, algorithms and key formats are refused",
    },
    {
      id: "stdlib.webcrypto.CryptoKey",
      kind: "stdlib",
      name: "CryptoKey",
      fns: ["webcrypto.isCryptoKey"],
      note: "secret HMAC, AES, PBKDF2 and HKDF keys with type, extractable, algorithm and usages, and instanceof CryptoKey",
    },
    {
      id: "stdlib.atomics",
      kind: "stdlib",
      name: "Atomics",
      fns: ["atomics.op", "atomics.wait", "atomics.waitAsync", "atomics.notify"],
      note: "8-, 16- and 32-bit integer operations, plus Int32Array wait, waitAsync and notify",
    },
    {
      id: "node-builtin.fs.callbacks",
      kind: "node-builtin",
      name: "fs callbacks and function values",
      fns: ["fs.callbackValue", "fs.callbackCall", "fs.callbackGlob"],
      note: "native filesystem callbacks and stored function values (statSync, lstatSync, readFileSync, writeFileSync, readdirSync, openSync, existsSync, rmSync, mkdirSync and mkdtempSync), including stored platform adapter functions",
    },
    {
      id: "node-builtin.fs.streamTest",
      kind: "node-builtin",
      name: "fs stream class tests",
      fns: ["fs.streamIs", "fs.streamIsDyn"],
      note: "instanceof and class tests over the runtime's stdio and file stream handles",
    },
    // fs.Utf8Stream lowers in lowerUtf8StreamNew, ahead of the module
    // table (the ambient declaration's constructor value).
    {
      id: "node-builtin.fs.utf8Stream",
      kind: "node-builtin",
      name: "fs.Utf8Stream",
      fns: ["fs.utf8StreamNew"],
      note: "Node's buffered file writer: write/end/flush/flushSync/destroy/reopen, the ready/write/drop/drain/finish/close events, and its option and property surface",
    },
    // fs.watchFile/fs.unwatchFile lower in lowerFsWatchFileCall, ahead of
    // the module table.
    {
      id: "node-builtin.fs.watchFile",
      kind: "node-builtin",
      name: "fs.watchFile",
      fns: ["fs.watchFile", "statWatcher.ref", "statWatcher.unref"],
      note: "stat polling of a resolved path with Stats listeners, answering the StatWatcher whose ref()/unref() move that registration's loop liveness; bigint: true is refused",
    },
    {
      id: "node-builtin.fs.openAsBlob",
      kind: "node-builtin",
      name: "fs.openAsBlob",
      fns: ["fs.openAsBlob"],
      note: "a Blob over a file's bytes, read on demand: the open and fstat happen at the call, and every read re-checks the file's size and modification time",
    },
    {
      id: "node-builtin.fs.unwatchFile",
      kind: "node-builtin",
      name: "fs.unwatchFile",
      fns: ["fs.unwatchFile"],
      note: "removes one listener, or every listener, from a resolved path's poller",
    },
    {
      id: "node-builtin.fs.mkdtempDisposable",
      kind: "node-builtin",
      name: "fs.mkdtempDisposableSync / fsPromises.mkdtempDisposable",
      fns: [
        "fsp.mkdtempDisposable",
        "fs.mkdtempDisposableSync",
        "mkdtempResult.path",
        "mkdtempResult.remove",
        "mkdtempResult.removeSync",
        "mkdtempResult.asyncDispose",
        "mkdtempResult.dispose",
      ],
      note: "the created temp directory plus its path, remove() and disposal hooks; the path is a string, so only the utf8 encoding is accepted",
    },
    // @scriptc/fs-dir lowers in lowerFsDirCall: descriptor-relative opens,
    // listings and kind reads behind an internal module whose Node body never
    // runs, so the surface is the four runtime calls themselves.
    {
      id: "node-builtin.fs.promisesOptions",
      kind: "node-builtin",
      name: "fs/promises option and flag forms",
      fns: [
        "fsp.globError",
        "fsp.watch",
        "fsp.lchmodChk",
        "fsp.copyFileFlags",
        "fsp.mkdirMode",
        "fsp.mkdirRecursive",
        "fsp.mkdirRecursiveMode",
        "fsp.realpathDyn",
        "fsp.statOpts",
        "fsp.lstatOpts",
      ],
      note: "the option-bearing and deferred fs/promises spellings: open, watch, glob, chmod and truncate ladders, mkdir modes, realpath with a resolver, and the stat/lstat option forms",
    },
    {
      id: "node-builtin.timers.hostClock",
      kind: "node-builtin",
      name: "timers (host-clock scheduling)",
      fns: [
        "timers.setTimeout",
        "timers.userDelay",
        "timers.thisCallback",
        "timers.setInterval",
        "timers.clearInterval",
        "timers.setTimeoutHandle",
        "timers.clearTimeout",
        "timers.close",
        "timers.immediateClose",
        "timers.dispose",
        "timers.immediateDispose",
        "timers.unref",
        "timers.ref",
        "timers.hasRef",
        "timers.refresh",
        "timers.setImmediate",
        "timers.queueMicrotask",
        "timers.queueMicrotaskDyn",
        "timers.checkCallback",
        "timers.clearImmediate",
        "timers.immediateUnref",
        "timers.immediateRef",
        "timers.immediateHasRef",
        "timers.clearNoop",
        "timers.setImmediateFnValue",
        "timers.immediatePromise",
      ],
      note: "the node:timers surface the host loop owns: timeout and interval registration, clearing, ref/unref, disposal and the immediate handles",
    },
    {
      id: "node-builtin.timers.promises.hostClock",
      kind: "node-builtin",
      name: "timers/promises (host-clock scheduling)",
      fns: [
        "tp.setTimeout",
        "tp.schedulerWait",
        "tp.setImmediate",
        "tp.setTimeoutValue",
        "tp.setImmediateValue",
        "tp.setTimeoutSignal",
        "tp.setImmediateSignal",
        "tp.schedulerWaitValue",
        "tp.schedulerWaitSignal",
      ],
      note: "the node:timers/promises surface: delay-only setTimeout, setImmediate and scheduler.wait/yield, with their value and signal forms",
    },
    {
      id: "node-builtin.process.nextTickScheduling",
      kind: "node-builtin",
      name: "process.nextTick (scheduling)",
      fns: ["process.nextTick"],
      note: "process.nextTick resumption",
    },
    {
      id: "node-builtin.fs.dirDescriptors",
      kind: "node-builtin",
      name: "@scriptc/fs-dir descriptor operations",
      fns: ["fs.dirOpenNoFollow", "fs.dirOpenChild", "fs.dirNames", "fs.dirChildKind"],
      note: "descriptor-relative open, child open, name listing and entry-kind read",
    },
    // ── the Date slice (lowerDateCall/lowerNew): statics, construction,
    // stored read-only values, calendar getters, and ISO formatting.
    {
      id: "stdlib.date.now",
      kind: "stdlib",
      name: "Date.now",
      fns: ["date.now"],
      note: "the live clock",
    },
    {
      id: "stdlib.date.parse",
      kind: "stdlib",
      name: "Date.parse",
      fns: ["date.parse"],
      note: "one date string, using V8's date parser shared with new Date(dateString)",
    },
    {
      id: "stdlib.date.constructor",
      kind: "stdlib",
      name: "Date constructor",
      fns: [
        "date.newNow",
        "date.newMs",
        "date.newString",
        "date.nativeNew",
        "date.newLocal",
        "date.nativeNewFields",
        "date.nativeNewValue",
        "date.argumentsTime",
        "date.classOperation",
      ],
      note: "zero arguments, one milliseconds/date-string argument, or local-time year/month fields; values are the read-only TimeClip scalar slice",
    },
    {
      id: "stdlib.date.setters",
      kind: "stdlib",
      name: "Date.prototype setters",
      fns: ["date.setFields", "date.timeClip", "date.store"],
      note: "setTime and the local and UTC field setters, with their optional arguments",
    },
    {
      id: "stdlib.date.UTC",
      kind: "stdlib",
      name: "Date.UTC",
      fns: ["date.utc"],
      note: "the lowered call form takes 1 to 7 number arguments",
    },
    {
      id: "stdlib.date.getTime",
      kind: "stdlib",
      name: "Date.prototype.getTime",
      fns: ["date.getTime", "date.parseGetTime"],
      note: "the millisecond value of a stored Date",
    },
    {
      id: "stdlib.date.valueOf",
      kind: "stdlib",
      name: "Date.prototype.valueOf",
      fns: ["date.valueOf"],
      note: "the same millisecond read as getTime()",
    },
    {
      id: "stdlib.date.toISOString",
      kind: "stdlib",
      name: "Date.prototype.toISOString",
      fns: ["date.toISOString", "date.toISOStringValue"],
      note: "UTC ISO formatting over constructed and stored Date values",
    },
    {
      id: "stdlib.date.toUTCString",
      kind: "stdlib",
      name: "Date.prototype.toUTCString",
      fns: ["date.toUTCString"],
      note: "RFC 7231 IMF-fixdate formatting over stored Date values",
    },
    {
      id: "stdlib.date.getFullYear",
      kind: "stdlib",
      name: "Date.prototype.getFullYear",
      fns: ["date.getFullYear"],
    },
    {
      id: "stdlib.date.getUTCFullYear",
      kind: "stdlib",
      name: "Date.prototype.getUTCFullYear",
      fns: ["date.getUTCFullYear"],
    },
    {
      id: "stdlib.date.getMonth",
      kind: "stdlib",
      name: "Date.prototype.getMonth",
      fns: ["date.getMonth"],
    },
    {
      id: "stdlib.date.getUTCMonth",
      kind: "stdlib",
      name: "Date.prototype.getUTCMonth",
      fns: ["date.getUTCMonth"],
    },
    {
      id: "stdlib.date.getDate",
      kind: "stdlib",
      name: "Date.prototype.getDate",
      fns: ["date.getDate"],
    },
    {
      id: "stdlib.date.getUTCDate",
      kind: "stdlib",
      name: "Date.prototype.getUTCDate",
      fns: ["date.getUTCDate"],
    },
    {
      id: "stdlib.date.getDay",
      kind: "stdlib",
      name: "Date.prototype.getDay",
      fns: ["date.getDay"],
    },
    {
      id: "stdlib.date.getUTCDay",
      kind: "stdlib",
      name: "Date.prototype.getUTCDay",
      fns: ["date.getUTCDay"],
    },
    {
      id: "stdlib.date.getHours",
      kind: "stdlib",
      name: "Date.prototype.getHours",
      fns: ["date.getHours"],
    },
    {
      id: "stdlib.date.getUTCHours",
      kind: "stdlib",
      name: "Date.prototype.getUTCHours",
      fns: ["date.getUTCHours"],
    },
    {
      id: "stdlib.date.getMinutes",
      kind: "stdlib",
      name: "Date.prototype.getMinutes",
      fns: ["date.getMinutes"],
    },
    {
      id: "stdlib.date.getUTCMinutes",
      kind: "stdlib",
      name: "Date.prototype.getUTCMinutes",
      fns: ["date.getUTCMinutes"],
    },
    {
      id: "stdlib.date.getSeconds",
      kind: "stdlib",
      name: "Date.prototype.getSeconds",
      fns: ["date.getSeconds"],
    },
    {
      id: "stdlib.date.getUTCSeconds",
      kind: "stdlib",
      name: "Date.prototype.getUTCSeconds",
      fns: ["date.getUTCSeconds"],
    },
    {
      id: "stdlib.date.getMilliseconds",
      kind: "stdlib",
      name: "Date.prototype.getMilliseconds",
      fns: ["date.getMilliseconds"],
    },
    {
      id: "stdlib.date.getUTCMilliseconds",
      kind: "stdlib",
      name: "Date.prototype.getUTCMilliseconds",
      fns: ["date.getUTCMilliseconds"],
    },
    {
      id: "stdlib.date.getTimezoneOffset",
      kind: "stdlib",
      name: "Date.prototype.getTimezoneOffset",
      fns: ["date.getTimezoneOffset"],
    },
    {
      id: "stdlib.date.toString",
      kind: "stdlib",
      name: "Date.prototype.toString",
      fns: ["date.toString"],
      note: "local time with the host zone's long English name; String(date) and template literals use it",
    },
    {
      id: "stdlib.date.toDateString",
      kind: "stdlib",
      name: "Date.prototype.toDateString",
      fns: ["date.toDateString"],
    },
    {
      id: "stdlib.date.toTimeString",
      kind: "stdlib",
      name: "Date.prototype.toTimeString",
      fns: ["date.toTimeString"],
    },
    // ── perf_hooks (lowerPerfHooksCall): the monotonic clock.
    {
      id: "node-builtin.perf_hooks.performance.now",
      kind: "node-builtin",
      name: "perf_hooks.performance.now",
      fns: ["perf.now"],
      note: "the global performance object and the performance.now.bind(performance) function value reach the same clock",
    },
    {
      id: "node-builtin.perf_hooks.performance.mark",
      kind: "node-builtin",
      name: "perf_hooks.performance.mark",
      fns: [
        "perf.mark",
        "perf.entryName",
        "perf.entryType",
        "perf.entryStart",
        "perf.entryDuration",
        "perf.entryDetail",
        "perf.entryKeep",
        "perf.entryRef",
      ],
      note: "records a mark in the thread's performance timeline at the live clock or the given startTime",
    },
    {
      id: "node-builtin.perf_hooks.performance.measure",
      kind: "node-builtin",
      name: "perf_hooks.performance.measure",
      fns: ["perf.measure"],
      note: "the mark-name, timestamp, and options forms are one surface",
    },
    {
      id: "node-builtin.perf_hooks.performance.getEntries",
      kind: "node-builtin",
      name: "perf_hooks.performance.getEntries",
      fns: ["perf.entries"],
      note: "getEntries, getEntriesByName, and getEntriesByType read the same timeline",
    },
    {
      id: "node-builtin.perf_hooks.performance.clearMarks",
      kind: "node-builtin",
      name: "perf_hooks.performance.clearMarks",
      fns: ["perf.clearMarks"],
    },
    {
      id: "node-builtin.perf_hooks.performance.clearMeasures",
      kind: "node-builtin",
      name: "perf_hooks.performance.clearMeasures",
      fns: ["perf.clearMeasures"],
    },
    {
      id: "node-builtin.perf_hooks.PerformanceMark",
      kind: "node-builtin",
      name: "perf_hooks.PerformanceMark",
      fns: ["perf.markNew", "perf.entryIs"],
      note: "new PerformanceMark(name, options?) and the PerformanceMark global; the mark updates the mark timings but is not added to the marks buffer",
    },
    {
      id: "node-builtin.perf_hooks.PerformanceObserver",
      kind: "node-builtin",
      name: "perf_hooks.PerformanceObserver",
      fns: [
        "perf.observerNew",
        "perf.observerObserve",
        "perf.observerDisconnect",
        "perf.observerTake",
        "perf.listEntries",
        "perf.observerIs",
      ],
      note: "the observer construct, observe, disconnect and takeRecords, the entry-list getEntries family, and instanceof for the observer and entry classes",
    },
    {
      id: "node-builtin.perf_hooks.performance.markResourceTiming",
      kind: "node-builtin",
      name: "perf_hooks.performance.markResourceTiming",
      fns: [
        "perf.resourceMark",
        "perf.resourceClear",
        "perf.resourceBufferSize",
        "perf.addListener",
        "perf.onHandlerSet",
        "perf.entryResourceNum",
        "perf.entryResourceHas",
        "perf.entryResourceStr",
        "perf.entryName",
        "perf.entryType",
        "perf.entryStart",
        "perf.entryDuration",
        "perf.entryDetail",
        "perf.entryKeep",
        "perf.entryRef",
      ],
      note: "the PerformanceResourceTiming entries markResourceTiming builds from fetch timing info, clearResourceTimings and setResourceTimingBufferSize, and the resourcetimingbufferfull event with the listeners addEventListener and onresourcetimingbufferfull give it; the resource fields and toJSON",
    },
    {
      id: "node-builtin.perf_hooks.performance.eventLoopUtilization",
      kind: "node-builtin",
      name: "perf_hooks.performance.eventLoopUtilization",
      fns: ["perf.loopStart", "perf.loopExit", "perf.loopCount", "perf.idleTime"],
      note: "active time is the main thread's CPU time since the loop started; the one- and two-argument difference forms are supported",
    },
    {
      id: "node-builtin.perf_hooks.monitorEventLoopDelay",
      kind: "node-builtin",
      name: "perf_hooks.monitorEventLoopDelay",
      fns: [
        "perf.eldNew",
        "perf.eldEnable",
        "perf.eldDisable",
        "perf.eldReset",
        "perf.eldPercentile",
        "perf.eldStat",
        "perf.histoEwma",
        "perf.histoBurnRate",
      ],
      note: "an unref'd sampling interval records the delay histogram; enable, disable, reset, percentile, burnRate, the min, max, mean, stddev, count, exceeds, skewness, kurtosis and EWMA readings, and the distribution comparisons are supported",
    },
    {
      id: "node-builtin.perf_hooks.createHistogram",
      kind: "node-builtin",
      name: "perf_hooks.createHistogram",
      fns: [
        "perf.histoNew",
        "perf.histoRecord",
        "perf.histoRecordBig",
        "perf.histoRecordCorrected",
        "perf.histoRecordDelta",
        "perf.histoReset",
        "perf.histoAdd",
        "perf.histoSubtract",
        "perf.histoStat",
        "perf.histoStatBig",
        "perf.histoEwma",
        "perf.histoBurnRate",
        "perf.histoPercentile",
        "perf.histoPercentileBig",
        "perf.histoCountAt",
        "perf.histoCdf",
        "perf.histoCcdf",
        "perf.histoPercentilesCount",
        "perf.histoPercentilesKey",
        "perf.histoPercentilesValue",
        "perf.histoBucketArg",
        "perf.histoLinearBucketsCount",
        "perf.histoLogBucketsCount",
        "perf.histoBucketsKey",
        "perf.histoBucketsValue",
        "perf.histoPercentilesValueBig",
        "perf.histoLinearView",
        "perf.histoLogView",
        "perf.histoPercentilesAtView",
        "perf.histoDispose",
        "perf.histoKsTest",
        "perf.histoCohensD",
        "perf.histoCliffsD",
        "perf.histoMannWhitneyU",
        "perf.histoMannWhitneyZ",
        "perf.histoMannWhitneyP",
        "perf.histoConfidence",
        "perf.histoPercentileArg",
        "perf.histoOther",
        "perf.histoMeanCI",
        "perf.histoWelch",
        "perf.histoPercentileCI",
      ],
      note: "a RecordableHistogram over an HdrHistogram bucket layout set by the options; record, recordDelta, recordCorrected, reset, add, subtract, the readings (numeric and BigInt), percentile, countAt, cdf/ccdf, the percentiles Map, the linearBuckets/logBuckets maps and the ksTest, cohensD, cliffsD and mannWhitneyTest comparisons (both histogram kinds)",
    },
    {
      id: "node-builtin.perf_hooks.createSlidingWindowHistogram",
      kind: "node-builtin",
      name: "perf_hooks.createSlidingWindowHistogram",
      fns: [
        "perf.slidingNew",
        "perf.slidingRecord",
        "perf.slidingRecordBig",
        "perf.slidingReset",
        "perf.slidingSnapshot",
        "perf.histoStat",
        "perf.histoStatBig",
        "perf.histoPercentile",
        "perf.histoPercentileBig",
        "perf.histoCountAt",
        "perf.histoCdf",
        "perf.histoCcdf",
        "perf.histoPercentilesCount",
        "perf.histoPercentilesKey",
        "perf.histoPercentilesValue",
      ],
      note: "a SlidingWindowHistogram rotated by chunkDuration (milliseconds) or recordsPerChunk; record, reset and snapshot, whose Histogram answers the same readings as createHistogram's",
    },
    {
      id: "node-builtin.perf_hooks.timerify",
      kind: "node-builtin",
      name: "perf_hooks.timerify",
      fns: ["perf.timerify"],
      note: "performance.timerify and perf_hooks.timerify are the same wrapper: a timed call records a 'function' entry, delivered to the observers watching that type",
    },
    // ── the process global's ambient reads and authority calls
    // (lowerProcessProperty/lowerProcessMethodCall — process is a
    // provenance-checked global here, not an importable module).
    {
      id: "node-builtin.process.env",
      kind: "node-builtin",
      name: "process.env",
      fns: [
        "process.envGet",
        "process.envGetDyn",
        "process.envSet",
        "process.envSetDyn",
        "process.envSetKeyDyn",
        "process.envUnset",
        "process.envUnsetDyn",
        "process.envPairs",
      ],
      note: "reads, writes, deletes, and enumeration of the process environment (the process global)",
    },
    {
      id: "node-builtin.process.argv",
      kind: "node-builtin",
      name: "process.argv",
      fns: ["process.argv"],
    },
    {
      id: "node-builtin.process.hrtime",
      kind: "node-builtin",
      name: "process.hrtime",
      fns: ["process.hrtimeValue", "process.hrtimeBigInt"],
      note: "native monotonic tuple clock and bigint member; direct calls and stored JavaScript callable values",
    },
    {
      id: "node-builtin.process.getBuiltinModule",
      kind: "node-builtin",
      name: "process.getBuiltinModule",
      fns: [
        "process.builtinId",
        "process.builtinModule",
        "process.builtinObject",
        "process.builtinUnsupported",
      ],
      note: "a literal id of a supported module answers its namespace; a computed id serves the path families, os, util/types, node:sea and current-thread worker_threads metadata, answers undefined for an id Node does not have, and throws SC2020 for Node's other modules",
    },
    {
      id: "node-builtin.process.versions",
      kind: "node-builtin",
      name: "process.versions",
      fns: ["process.versions"],
      note: "shared version dictionary containing node and openssl; other components are absent unless defined by the program",
    },
    {
      id: "node-builtin.process.release",
      kind: "node-builtin",
      name: "process.release",
      fns: ["process.release"],
      note: "the compatibility target's release metadata as one stable read-only object",
    },
    {
      id: "node-builtin.process.features",
      kind: "node-builtin",
      name: "process.features",
      fns: ["process.features"],
      note: "Node's feature flags as the mutable object Node exposes: inspector, debug, uv, tls_ocsp, cached_builtins, quic and typescript are false, the others match Node",
    },
    {
      id: "node-builtin.process.chdir",
      kind: "node-builtin",
      name: "process.chdir",
      fns: ["process.chdir", "process.chdirDyn"],
    },
    {
      id: "node-builtin.process.pid",
      kind: "node-builtin",
      name: "process.pid",
      fns: ["process.pid"],
    },
    {
      id: "node-builtin.process.getuid",
      kind: "node-builtin",
      name: "process.getuid",
      fns: ["process.getuid"],
    },
    {
      id: "node-builtin.process.getgid",
      kind: "node-builtin",
      name: "process.getgid",
      fns: ["process.getgid"],
    },
    {
      id: "node-builtin.process.geteuid",
      kind: "node-builtin",
      name: "process.geteuid",
      fns: ["process.geteuid"],
    },
    {
      id: "node-builtin.process.getegid",
      kind: "node-builtin",
      name: "process.getegid",
      fns: ["process.getegid"],
    },
    {
      id: "node-builtin.process.getgroups",
      kind: "node-builtin",
      name: "process.getgroups",
      fns: ["process.getgroups"],
    },
    {
      id: "node-builtin.process.setuid",
      kind: "node-builtin",
      name: "process.setuid",
      fns: ["process.setuid"],
      note: "selects the process's user id with Node's id ladder (a uint32 number or a name string, ERR_UNKNOWN_CREDENTIAL and the kernel's ErrnoException); absent on Windows",
    },
    {
      id: "node-builtin.process.seteuid",
      kind: "node-builtin",
      name: "process.seteuid",
      fns: ["process.seteuid"],
      note: "selects the effective user id with Node's id ladder; absent on Windows",
    },
    {
      id: "node-builtin.process.setgid",
      kind: "node-builtin",
      name: "process.setgid",
      fns: ["process.setgid"],
      note: "selects the process's group id with Node's id ladder; absent on Windows",
    },
    {
      id: "node-builtin.process.setegid",
      kind: "node-builtin",
      name: "process.setegid",
      fns: ["process.setegid"],
      note: "selects the effective group id with Node's id ladder; absent on Windows",
    },
    {
      id: "node-builtin.process.setgroups",
      kind: "node-builtin",
      name: "process.setgroups",
      fns: ["process.setgroups"],
      note: "takes an array of ids, validates every element by index, and answers the first unknown group; absent on Windows",
    },
    {
      id: "node-builtin.process.initgroups",
      kind: "node-builtin",
      name: "process.initgroups",
      fns: ["process.initgroups"],
      note: "validates the user and extra group, then calls initgroups(3); absent on Windows",
    },
    {
      id: "node-builtin.process.ppid",
      kind: "node-builtin",
      name: "process.ppid",
      fns: ["process.ppid"],
    },
    {
      id: "node-builtin.process.title",
      kind: "node-builtin",
      name: "process.title",
      fns: ["process.title", "process.setTitle", "process.setTitleDyn"],
      note: "reads and writes of the process title are one surface",
    },
    {
      id: "node-builtin.process.argv0",
      kind: "node-builtin",
      name: "process.argv0",
      fns: ["process.argv0"],
    },
    {
      id: "node-builtin.process.execArgv",
      kind: "node-builtin",
      name: "process.execArgv",
      fns: ["process.execArgv"],
    },
    {
      id: "node-builtin.process.execPath",
      kind: "node-builtin",
      name: "process.execPath",
      fns: ["process.execPath"],
    },
    {
      id: "node-builtin.process.allowedNodeEnvironmentFlags",
      kind: "node-builtin",
      name: "process.allowedNodeEnvironmentFlags",
      fns: ["process.allowedEnvFlags"],
      note: "one stable set of the option names the compatibility target accepts in NODE_OPTIONS",
    },
    {
      id: "node-builtin.process.uptime",
      kind: "node-builtin",
      name: "process.uptime",
      fns: ["process.uptime"],
    },
    {
      id: "node-builtin.process.availableMemory",
      kind: "node-builtin",
      name: "process.availableMemory",
      fns: ["process.availableMemory"],
    },
    {
      id: "node-builtin.process.constrainedMemory",
      kind: "node-builtin",
      name: "process.constrainedMemory",
      fns: ["process.constrainedMemory"],
    },
    {
      id: "node-builtin.process.memoryUsage",
      kind: "node-builtin",
      name: "process.memoryUsage",
      fns: ["process.memoryUsageTake", "process.memoryUsageField", "process.rss"],
      note: "the record and memoryUsage.rss() read live memory state; external and arrayBuffers are 0",
    },
    {
      id: "node-builtin.process.resourceUsage",
      kind: "node-builtin",
      name: "process.resourceUsage",
      fns: ["process.rusage"],
      note: "getrusage's 16 fields — every field read samples live machine state",
    },
    {
      id: "node-builtin.process.cpuUsage",
      kind: "node-builtin",
      name: "process.cpuUsage",
      fns: [
        "process.cpuUser",
        "process.cpuSystem",
        "process.cpuUserDiff",
        "process.cpuSystemDiff",
        "process.cpuPrevValidate",
        "process.cpuDynPrepare",
        "process.cpuDynField",
      ],
      note: "the plain-sample and previous-value diff forms are one surface",
    },
    {
      id: "node-builtin.process.threadCpuUsage",
      kind: "node-builtin",
      name: "process.threadCpuUsage",
      fns: [
        "process.threadCpuUser",
        "process.threadCpuSystem",
        "process.threadCpuUserDiff",
        "process.threadCpuSystemDiff",
        "process.cpuDynPrepare",
        "process.cpuDynField",
      ],
      note: "the plain-sample and previous-value diff forms are one surface",
    },
    {
      id: "node-builtin.process.isTTY",
      kind: "node-builtin",
      name: "process.isTTY",
      fns: ["process.isTTY", "process.isTTYValue", "process.isTTYOf"],
      note: "the isTTY read on process.stdin/stdout/stderr — one surface across the three streams",
    },
    {
      id: "node-builtin.process.columns",
      kind: "node-builtin",
      name: "process.columns",
      fns: ["process.columns", "process.columnsOf"],
      note: "the columns read on the process stdio streams (terminal geometry)",
    },
    {
      id: "node-builtin.process.rows",
      kind: "node-builtin",
      name: "process.rows",
      fns: ["process.rows", "process.rowsOf"],
      note: "the rows read on process.stdout/stderr (terminal geometry)",
    },
    {
      id: "node-builtin.process.kill",
      kind: "node-builtin",
      name: "process.kill",
      fns: ["process.kill", "process.killNum", "process.killSigDyn", "process.killDyn"],
      note: "the signal-name and signal-number forms are one surface",
    },
    {
      id: "node-builtin.process.umask",
      kind: "node-builtin",
      name: "process.umask",
      fns: ["process.umask", "process.umaskChk", "process.umaskDyn"],
    },
    {
      id: "node-builtin.process.exit",
      kind: "node-builtin",
      name: "process.exit",
      fns: ["process.exit", "process.exitDyn", "process.exiting"],
      note: "process.exit and the process._exiting flag read are one surface",
    },
    {
      id: "node-builtin.process.abort",
      kind: "node-builtin",
      name: "process.abort",
      fns: ["process.abort"],
      note: "flushes stdout and stderr and raises SIGABRT; without Node's native and JavaScript stack dumps",
    },
    {
      id: "node-builtin.process.finalization",
      kind: "node-builtin",
      name: "process.finalization",
      fns: ["process.finalization"],
      note: "register, registerBeforeExit and unregister on one stable object; the callbacks run from process 'exit'/'beforeExit' listeners installed at the first registration",
    },
    {
      id: "node-builtin.process.exitCode",
      kind: "node-builtin",
      name: "process.exitCode",
      fns: [
        "process.setExitCode",
        "process.setExitCodeDyn",
        "process.setExitCodeTracked",
        "process.setExitCodeDynTracked",
        "process.hasExitCode",
      ],
      note: "numeric writes in statement position set the implicit exit status; reads answer the assigned code or undefined; process.exit() reads it",
    },
    {
      id: "node-builtin.process.hasUncaughtExceptionCaptureCallback",
      kind: "node-builtin",
      name: "process.hasUncaughtExceptionCaptureCallback",
      fns: ["process.hasUncaughtCapture"],
      note: "whether a capture callback is installed",
    },
    {
      id: "node-builtin.process.setUncaughtExceptionCaptureCallback",
      kind: "node-builtin",
      name: "process.setUncaughtExceptionCaptureCallback",
      fns: ["process.setUncaughtCapture"],
      note: "installs a function or null; the callback takes precedence over uncaughtException listeners and a second install throws ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET",
    },
    {
      id: "node-builtin.process.debugPort",
      kind: "node-builtin",
      name: "process.debugPort",
      fns: ["process.debugPort", "process.setDebugPort"],
      note: "9229 until written; writes convert with ToInt32, accept 0 or 1024 to 65535, and keep the previous value on a refused write",
    },
    {
      id: "node-builtin.process.sourceMapsEnabled",
      kind: "node-builtin",
      name: "process.sourceMapsEnabled",
      fns: ["process.sourceMapsEnabled", "process.setSourceMapsEnabled"],
      note: "false until setSourceMapsEnabled stores a validated boolean",
    },
    {
      id: "node-builtin.process.ref",
      kind: "node-builtin",
      name: "process.ref",
      fns: ["process.ref"],
      note: "reads the nodejs.ref symbol (else the ref member) and calls a callable with the argument as receiver",
    },
    {
      id: "node-builtin.process.unref",
      kind: "node-builtin",
      name: "process.unref",
      fns: ["process.unref"],
      note: "reads the nodejs.unref symbol (else the unref member) and calls a callable with the argument as receiver",
    },
    // ── the tls CA store (lowerTlsCaCall / lowerTlsRootCertificates): the
    // host's trust anchors, read and replaced. Dedicated paths, and
    // rootCertificates is a VALUE read with no call form at all, so none of
    // the three can hang off a lowering-table row. Split three ways rather
    // than folded into one "CA store" surface: a library author who denies
    // REPLACING the trust anchors is making a different decision from one
    // who denies reading them, and each Node spelling is the name they will
    // reach for when writing the fence.
    {
      id: "node-builtin.tls.getCACertificates",
      kind: "node-builtin",
      name: "tls.getCACertificates",
      fns: ["tlsca.get"],
      note: "the per-type cached PEM bundle: 'default' and 'extra' additionally read NODE_EXTRA_CA_CERTS, 'system' the platform store",
    },
    {
      id: "node-builtin.tls.rootCertificates",
      kind: "node-builtin",
      name: "tls.rootCertificates",
      fns: ["tlsca.root"],
      note: "the value read; answers the same bundled array as getCACertificates('bundled'), but fenced under its own id — the spelling an author writes",
    },
    {
      id: "node-builtin.tls.setDefaultCACertificates",
      kind: "node-builtin",
      name: "tls.setDefaultCACertificates",
      fns: ["tlsca.set"],
      note: "replaces the default set and the client trust anchors for the rest of the process",
    },
    // os.constants is a VALUE read (lowerNamespaceBuiltinProperty and the
    // named-import path): the platform's null-prototype constants object.
    {
      id: "node-builtin.os.constants",
      kind: "node-builtin",
      name: "os.constants",
      fns: ["os.constants"],
      note: "the platform's dlopen, errno, signals and priority groups; members a platform lacks read as undefined",
    },
    // module.constants is a VALUE read too: the frozen null-prototype object
    // that holds compileCacheStatus.
    {
      id: "node-builtin.module.constants",
      kind: "node-builtin",
      name: "module.constants",
      fns: ["module.compileCacheConstants"],
      note: "compileCacheStatus with Node's four values; a compiled program's enableCompileCache() answers DISABLED",
    },
    // fs.constants as a value, and its members beyond the baked access-mode
    // bits: the target libc's null-prototype constants object.
    {
      id: "node-builtin.fs.constants",
      kind: "node-builtin",
      name: "fs.constants",
      fns: ["fs.constants"],
      note: "node_constants.cc's fs group under the target libc's macros; members a platform lacks read as undefined",
    },
  ];
}

/** The win32-target overrides of the bare modules' constants: path's
 * constants ARE the path/win32 namespace's, and os.EOL is CRLF (Node's
 * `isWindows ? '\r\n' : '\n'`). */
const WIN32_TARGET_CONSTS: Record<
  string,
  Record<string, string | number | boolean | undefined> | undefined
> = {
  path: BUILTIN_MODULE_CONSTS["path/win32"],
  os: { EOL: "\r\n", devNull: "\\\\.\\nul" },
};

/** builtinModuleFns() with the platform-conditional modules bound per
 * TARGET: a win32 triple compiles Node-on-Windows semantics — `path` is
 * path.win32 and url's bridge selects the Windows runtime behavior. Fence wording is
 * unaffected — callers keep naming the module the source spelled. */
function builtinModuleFnsOf(
  lowerer: Lowerer,
  module: string,
): Record<string, BuiltinModuleFn | undefined> | undefined {
  if (lowerer.targetPlatform === "win32") {
    if (module === "path") return builtinModuleFns()["path/win32"];
  }
  return ownEntry(builtinModuleFns(), module);
}

/** Own-property lookup — lowerer.ts's own(), duplicated locally because
 * lowerer.ts already imports surfaces.ts (a value import back would
 * cycle). The tables here are plain object literals keyed by USER-written
 * module/member names, so a bare index would also find Object.prototype
 * members ("toString", "constructor", "__proto__"). */
function ownEntry<T>(table: Record<string, T | undefined>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** One MEMBER's table entry, own-property-safe (`path.toString` must not
 * answer Object.prototype.toString as a BuiltinModuleFn). */
export function builtinModuleFnOf(
  lowerer: Lowerer,
  module: string,
  member: string,
): BuiltinModuleFn | undefined {
  if (module === "fs" && FS_CALLBACK_MEMBERS.has(member))
    return { fn: "fs.callbackCall", params: [], result: DYN };
  const mod = builtinModuleFnsOf(lowerer, module);
  return mod ? ownEntry(mod, member) : undefined;
}

/** Native error-first function values used by platform service adapters. */
export const FS_CALLBACK_MEMBERS = new Set([
  "access",
  "cp",
  "copyFile",
  "chmod",
  "chown",
  "lchown",
  "fchown",
  "glob",
  "link",
  "mkdir",
  "mkdtemp",
  "rm",
  "rmdir",
  "unlink",
  "open",
  "opendir",
  "close",
  "fstat",
  "ftruncate",
  "fsync",
  "fdatasync",
  "fchmod",
  "read",
  "write",
  "readv",
  "writev",
  "readlink",
  "realpath",
  "rename",
  "stat",
  "lstat",
  "symlink",
  "statfs",
  "truncate",
  "utimes",
  "futimes",
  "lutimes",
  "readFile",
  "writeFile",
  "appendFile",
  "readdir",
]);

/** Members of one builtin module that the lowering tables answer as VALUES:
 * its lowered functions and its constants, sorted. Used by the checked-
 * dynamic namespace box (a bounded dynamic import of a builtin) to name the
 * keys it can serve; a member outside the tables is left out of the box. */
export function builtinModuleMemberNames(lowerer: Lowerer, module: string): string[] {
  const names = new Set<string>();
  const fns = builtinModuleFnsOf(lowerer, module);
  if (fns !== undefined) {
    for (const name of Object.keys(fns)) if (fns[name] !== undefined) names.add(name);
  }
  const consts = ownEntry(BUILTIN_MODULE_CONSTS, module);
  if (consts !== undefined) {
    for (const name of Object.keys(consts)) if (consts[name] !== undefined) names.add(name);
  }
  return [...names].sort();
}
/** The `length` Node's filesystem callback functions carry
 * (`fs.readFile.length` is 3). The value adapter reports it through
 * Function.length; the direct call accepts the arguments it always did. */
export const FS_CALLBACK_VALUE_LENGTHS: Readonly<Record<string, number | undefined>> = {
  access: 3,
  cp: 4,
  copyFile: 4,
  chmod: 3,
  chown: 4,
  lchown: 4,
  fchown: 4,
  glob: 3,
  link: 3,
  mkdir: 3,
  mkdtemp: 3,
  rm: 3,
  rmdir: 3,
  unlink: 2,
  open: 4,
  close: 1,
  fstat: 1,
  ftruncate: 1,
  fsync: 2,
  fdatasync: 2,
  fchmod: 3,
  read: 6,
  write: 6,
  readv: 4,
  writev: 4,
  readlink: 3,
  realpath: 3,
  "realpath.native": 3,
  rename: 3,
  stat: 1,
  lstat: 1,
  symlink: 4,
  statfs: 1,
  truncate: 3,
  utimes: 4,
  futimes: 4,
  lutimes: 4,
  readFile: 3,
  writeFile: 4,
  appendFile: 4,
  readdir: 3,
};

/** The `length` Node's synchronous filesystem functions carry
 * (`fs.writeFileSync.length` is 3). The value adapters report it through
 * Function.length and their name through Function.name. */
export const FS_SYNC_VALUE_LENGTHS: Readonly<Record<string, number | undefined>> = {
  statSync: 1,
  lstatSync: 1,
  readFileSync: 2,
  writeFileSync: 3,
  readdirSync: 2,
  openSync: 3,
  existsSync: 1,
  rmSync: 2,
  mkdirSync: 2,
  mkdtempSync: 2,
  createReadStream: 2,
  createWriteStream: 2,
};

/** The synchronous members whose value is the checked-dynamic function the
 * fs.callbackValue entry dispatches (the stream factories and existsSync
 * keep lifted adapters of their own). */
export const FS_SYNC_VALUE_MEMBERS: ReadonlySet<string> = new Set([
  "statSync",
  "lstatSync",
  "readFileSync",
  "writeFileSync",
  "readdirSync",
  "openSync",
  "rmSync",
  "mkdirSync",
  "mkdtempSync",
]);

/** One member's fence hint, own-property-safe (a collision would print an
 * inherited function into the diagnostic text). */
export function builtinFenceHintOf(module: string, member: string): string | undefined {
  const mod = ownEntry(BUILTIN_MODULE_FENCE_HINTS, module);
  const hint = mod ? ownEntry(mod, member) : undefined;
  // node:v8's unlowered members observe the engine itself: the by-design
  // reason, not a pending-surface hint (kept out of the hint table so the
  // compatibility rows stay by-design rather than refused).
  return hint === undefined && module === "v8" ? V8_MEMBER_REASON : hint;
}

/** BUILTIN_MODULE_CONSTS with the win32-target overrides applied — the
 * constants twin of builtinModuleFnsOf. */
export function builtinModuleConstOf(
  lowerer: Lowerer,
  module: string,
  member: string,
): string | number | boolean | undefined {
  // node:dns's hint flags are the TARGET's libc macros, so they are
  // selected per platform rather than taken from the shared table.
  if (module === "dns") {
    const hints = ownEntry(DNS_HINT_CONSTS, lowerer.targetPlatform);
    const hint = hints ? ownEntry(hints, member) : undefined;
    if (hint !== undefined) return hint;
  }
  if (lowerer.targetPlatform === "win32") {
    const mod = ownEntry(WIN32_TARGET_CONSTS, module);
    const w = mod ? ownEntry(mod, member) : undefined;
    if (w !== undefined) return w;
  }
  const mod = ownEntry(BUILTIN_MODULE_CONSTS, module);
  return mod ? ownEntry(mod, member) : undefined;
}

/** The IR literal of a builtin-module constant — one place so both value
 * paths (named-import bindings and namespace member reads) emit the same
 * kinds. */
export function builtinConstLit(
  value: string | number | boolean,
  loc: { file: string; start: number; end: number },
): IrExpr {
  if (typeof value === "string") return { kind: "strLit", value, type: STRING, loc };
  if (typeof value === "number") return { kind: "numLit", value, type: F64, loc };
  return { kind: "boolLit", value, type: BOOL, loc };
}

/** The array-literal read of module.builtinModules — both value paths
 * (the named-import binding and the namespace member read) mint the
 * same fresh string[]. */
export function builtinModulesArrayLit(loc: { file: string; start: number; end: number }): IrExpr {
  return {
    kind: "arrayLit",
    elems: NODE_BUILTIN_MODULES_V24.map((m): IrExpr => ({
      kind: "strLit",
      value: m,
      type: STRING,
      loc,
    })),
    type: arrayOf(STRING),
    loc,
  };
}

const ASSERT_MODULE_HINTS: Record<string, string | undefined> = {
  ifError:
    "test explicitly instead: assert.strictEqual(err, null) / " +
    "assert.strictEqual(err, undefined)",
  rejects:
    "await the promise inside assert.throws's callback story instead: " +
    'try { await p; assert.fail("expected rejection") } catch { ... }',
  doesNotReject: "await the promise directly — an unexpected rejection already fails the test",
};

export const BUILTIN_MODULE_FENCE_HINTS: Record<
  string,
  Record<string, string | undefined> | undefined
> = {
  assert: ASSERT_MODULE_HINTS,
  // The strict module's equal/notEqual/deepEqual/notDeepEqual ARE the
  // strict comparisons (aliased in the spoke) — only the members with no
  // lowering in either module fence here.
  "assert/strict": {
    ifError: ASSERT_MODULE_HINTS["ifError"],
    rejects: ASSERT_MODULE_HINTS["rejects"],
    doesNotReject: ASSERT_MODULE_HINTS["doesNotReject"],
  },
  util: {
    promisify:
      "the lowered shapes are const bindings over child_process.execFile, child_process.exec, setTimeout, setImmediate, stream.finished, stream.pipeline, the zlib callback one-shots, the crypto callback functions, dns.lookup, dns.lookupService and the fs callback functions with an fs/promises counterpart, plus typed callback-last function values whose callback takes (error?: Error | null, value?); call the bound function directly",
  },
  module: {
    createRequire:
      "the lowered shape is a const binding (or a proven stable top-level let/var) over createRequire(import.meta.url) (or __filename) " +
      "whose require calls take STATIC string literals — builtins, project modules (including #imports), " +
      "relative .json documents and natively compiled npm packages resolve at build time; " +
      "dynamic specifiers cannot exist in a compiled binary's fixed module graph",
    isBuiltin:
      "the lowered call checks a string against the baked Node v24 list, including bare/node: aliases and prefix-only builtins",
    findPackageJSON:
      "the lowered call resolves a string-literal specifier against a static base (import.meta.url, __filename, or a path or file: URL literal) at build time and answers Node's nearest package.json; a runtime-computed specifier or base cannot exist in a compiled binary's fixed module graph",
    syncBuiltinESMExports:
      "the direct zero-argument call statement refreshes the ES module namespace copy of events.defaultMaxListeners, the one builtin export a program can change",
  },
  child_process: {
    execFile:
      "the callback forms execFile(file, callback), execFile(file, args, callback), and execFile(file, args, { encoding: 'utf8', maxBuffer: N }, callback) lower; " +
      "maxBuffer limits each stream as in Node; other options and reached no-callback calls remain fenced, while util.promisify(execFile) retains its wider options slice",
  },
  crypto: {
    setFips:
      "a compiled binary has no OpenSSL property query to switch: on a build without a FIPS provider, " +
      "Node's setFips(true) succeeds, getFips() answers 1, and later crypto fetches fail with " +
      "ERR_OSSL_EVP_UNSUPPORTED, so this runtime cannot match it — getFips() answers 0 here",
  },
  tls: {
    createSecureContext:
      "the lowered form is createSecureContext({ cert, key }) — an opaque SecureContext handle " +
      "for SNI callbacks (http2.createSecureServer accepts SNICallback); other options fence by name",
  },
};

/** The MEMBER chokepoint of the lib fence: called from the property-read
 * and method-call fallbacks after every lowering has passed. When the
 * accessed member is stdlib-declared, the use is standard-library surface
 * with no lowering — report SC2020 naming `<container>.<member>` (the
 * receiver's global name when it IS a stdlib global like Math or Promise,
 * its widened type text otherwise). Returns without reporting for
 * non-stdlib members so the caller's generic rejection applies. */
export function stdlibMemberFence(lowerer: Lowerer, access: ts.PropertyAccessExpression): void {
  const sym = lowerer.checker.getSymbolAtLocation(access.name);
  if (!sym || !lowerer.isStdlibSymbol(sym)) return;
  const member = access.name.text;
  const recv = access.expression;
  // A CHECKED-DYNAMIC receiver whose checker type is a concrete stdlib
  // class mapped to dyn (the http Agent handle): its members dispatch
  // at runtime through the dyn/handle machinery — the keyed-read claim
  // below this fence answers, member-or-refusal ladder, so no compile
  // fence belongs here.
  // The global console is such a receiver too, but a direct call of a
  // member with no lowering (`console.trace()`) has nothing to dispatch
  // to: it keeps this fence and its hint in both type worlds.
  if (
    lowerer.mapTypeOf(lowerer.typeOf(recv))?.kind === "dyn" &&
    !(lowerer.isStdlibGlobal(recv, "console") && !isLoweredConsoleMember(member))
  )
    return;
  // A JavaScript read off a value the lowering BUILT as a record (os.cpus()'s
  // rows, os.userInfo()'s record, a stdlib data interface filled field by
  // field): the checker's property symbol is the stdlib declaration, but the
  // value on hand is the record, so the field read the property lowering
  // performs below is the honest one. Only a record answers here: the
  // receiver must still be a value the checker reads as data, not a stdlib
  // global or constructor whose members keep their fence (`globalThis.Set
  // .prototype` is not a record field).
  {
    const lowered = tryLowerExpression(lowerer, recv);
    // The checker spells a data interface whose record the lowering never
    // materialized (os.cpus()'s rows read through a binding in JavaScript,
    // where the value on hand is checked-dynamic): the boxed member read is
    // the honest one, so the keyed-read claim below this fence applies
    // exactly as for a checker-dyn receiver. The interface's shape must
    // carry the member, which keeps stdlib globals and constructors
    // (`globalThis.Set.prototype`) and non-record types (`any[]`'s
    // methods) behind the fence.
    const mapped = lowerer.mapTypeOf(lowerer.typeOf(recv));
    const declared =
      mapped?.kind === "record"
        ? lowerer.shapes.get(mapped.shapeId)
        : lowered?.type.kind === "record"
          ? lowerer.shapes.get(lowered.type.shapeId)
          : undefined;
    if (
      declared !== undefined &&
      !declared.tuple &&
      declared.fields.some((f) => f.name === member) &&
      (lowered?.type.kind === "dyn" || lowered?.type.kind === "record")
    )
      return;
  }
  // JavaScript reads web stream values (read results, sources, strategies)
  // as checked-dynamic objects (web-streams-dyn.ts).
  if (isWebStreamMemberInJavaScript(lowerer, access)) return;
  // Name the container the way the source reads: the global's name when
  // the receiver IS a stdlib global (Math, process), the dotted path for
  // a member of one (process.stdout — its TYPE text would be the useless
  // 'WriteStream & { fd: 1; }'), the receiver's widened type text
  // otherwise.
  const globalPathOf = (e: ts.Expression): string | null => {
    if (ts.isIdentifier(e) && lowerer.isStdlibSymbol(lowerer.checker.getSymbolAtLocation(e))) {
      return e.text;
    }
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) {
      const base = globalPathOf(e.expression);
      if (base !== null) return `${base}.${e.name.text}`;
    }
    return null;
  };
  const container =
    globalPathOf(recv) ??
    lowerer.checker.typeToString(lowerer.checker.getBaseTypeOfLiteralType(lowerer.typeOf(recv)));
  let hint: string | undefined;
  const recvIr = lowerer.mapTypeOf(lowerer.typeOf(recv));
  if (
    recvIr?.kind === "promise" &&
    (member === "then" || member === "catch" || member === "finally")
  ) {
    hint =
      "'await' is the supported way to chain (p.then(f) with one fulfillment handler, p.catch " +
      "with an INLINE handler, and p.finally(cb) compile) — try { await p } catch (e) is the general form";
  } else if (recvIr?.kind === "f64" && member === "toString") {
    hint =
      "radix-free conversion is a template literal away: `${x}`; toString(radix) is unsupported";
  } else if (container === "Math" && (member === "min" || member === "max")) {
    hint =
      `Math.${member} lowers with number arguments and spreads of number[] values ` +
      `(Math.${member}(...xs, y))`;
  } else if (
    recvIr?.kind === "array" &&
    member === "index" &&
    (container === "RegExpExecArray" || container === "RegExpMatchArray")
  ) {
    hint =
      "'.index' is supported on the const binding of a for-of over a DIRECT matchAll call " +
      "(for (const m of s.matchAll(re)) { ... m.index ... }); stored rows are honest " +
      "string[] slices without it";
  } else if (
    recvIr?.kind === "array" &&
    member === "groups" &&
    (container === "RegExpExecArray" || container === "RegExpMatchArray")
  ) {
    hint =
      "'.groups' reads the match result's own named-groups object: a statically known regex " +
      "projects it at compile time, and a pattern built at run time reads the object the " +
      "runtime's match produced (undefined for a pattern without names)";
  } else if (recvIr?.kind === "array" && member === "flat") {
    hint =
      "flat has no lowering (flatMap does) — flatten into an accumulator instead: " +
      "for (const x of xs) for (const y of x) out.push(y)";
  } else if (container === "process.stdin" || (container === "process" && member === "stdin")) {
    hint =
      "isTTY, destroy(), on/once of the data/end/error/readable events, " +
      "pause/resume/isPaused/read/readableLength, and " +
      "`for await (const chunk of process.stdin)` are the supported stdin surface " +
      '(or read everything at once: readFileSync(0, "utf8") from node:fs)';
  } else if (
    (container === "process" && (member === "stdout" || member === "stderr")) ||
    container === "process.stdout" ||
    container === "process.stderr"
  ) {
    // @types/node territory: the fallback declarations don't have these
    // members at all (a type error), so this fence only fires with the
    // project's real Node types adopted.
    hint =
      "console.log is the supported way to write a line to stdout; " +
      "the stdout/stderr stream objects have no lowering";
  } else if (container === "console") {
    hint =
      "console.log/info/debug (stdout), console.error/warn (stderr), assert, count, " +
      "countReset, dir, dirxml, group, groupCollapsed, groupEnd, table, time, timeEnd, " +
      "timeLog, clear, trace, profile, profileEnd, and timeStamp are the supported " +
      "console surface " +
      "(arguments render with Node's console semantics: strings verbatim, everything else " +
      "through the static util.inspect)";
  } else if (container === "TextEncoder") {
    hint =
      "TextEncoder instances can be stored, passed, and captured; encode(), encodeInto(string, Uint8Array), and encoding compile";
  } else if (container === "TextDecoder") {
    hint =
      "TextDecoder instances support recognized labels, encoding/fatal/ignoreBOM properties, literal constructor options, and streaming UTF-8/UTF-16/single-byte decode; runtime option objects remain unsupported";
  } else if (member === "prototype") {
    hint =
      "prototype objects are not values here (method lookup is static) — call the method on an instance instead";
  } else if (
    recvIr?.kind === "func" &&
    (member === "call" || member === "apply" || member === "bind")
  ) {
    hint =
      "call the function directly — plain and arrow functions here never read `this`, so " +
      "f.call(thisArg, ...args) is f(...args), and bind's partial application is an arrow: (...rest) => f(a, ...rest)";
  } else if (
    recvIr?.kind === "string" &&
    (member === "match" || member === "matchAll" || member === "search")
  ) {
    hint =
      "the regex-LITERAL argument forms lower (s.match(/re/)); a string pattern constructs " +
      "a RegExp at runtime, which has no lowering";
  } else if (container === "ArrayBuffer" || container.startsWith("ArrayBuffer<")) {
    hint =
      "native ArrayBuffer storage is fixed-length; resize and transfer are unsupported — " +
      "allocate a new buffer and copy through typed-array views instead";
  } else if (container === "SharedArrayBuffer" || container.startsWith("SharedArrayBuffer<")) {
    hint =
      "native SharedArrayBuffer storage is fixed-length; growable shared buffers are unsupported";
  } else if (
    container === "Intl" ||
    container.startsWith("Intl.") ||
    [
      "NumberFormat",
      "DateTimeFormat",
      "DurationFormat",
      "PluralRules",
      "Collator",
      "Locale",
      "RelativeTimeFormat",
      "ListFormat",
      "Segmenter",
      "DisplayNames",
    ].includes(container) ||
    member === "toLocaleString" ||
    member === "toLocaleDateString" ||
    member === "toLocaleTimeString" ||
    member === "toLocaleLowerCase" ||
    member === "toLocaleUpperCase"
  ) {
    hint =
      "collation and the remaining Intl surfaces stay outside the static runtime (the " +
      "localeCompare stance: code-unit order, no collation) — what lowers: Intl.NumberFormat " +
      "and Intl.DateTimeFormat objects with format(), the toLocaleString(), " +
      "toLocaleDateString() and toLocaleTimeString() forms with a locale and options (the " +
      "default locale, or one string tag validated and negotiated as Node does), " +
      "Intl.NumberFormat's resolvedOptions(), and Intl.Segmenter over a locale list or " +
      "options (grapheme, word and sentence granularity, with resolvedOptions()); " +
      "DateTimeFormat/ListFormat resolvedOptions, supportedLocalesOf and the remaining Intl " +
      "constructors remain unsupported";
  } else if (container === "Object" && member === "assign") {
    hint =
      "spread instead: { ...a, ...b } builds the merged record; what lowers: the empty-target " +
      "literal-source shape (Object.assign({}, { ... }) IS the source literal) and merges INTO " +
      "an index-signature record whose value slot every source value enters — " +
      "other aliased targets are real mutation, and a function target (Object.assign(fn, { prop })) " +
      "is a function-with-properties value the model cannot represent: bind the property separately";
  }
  lowerer.noLowering(`${container}.${member}`, access, hint, sym);
}

/** True iff the accessed member is declared by the standard library —
 * the same technique as isConsoleLog: trust declarations, not names. */
export function isStdlibMember(lowerer: Lowerer, access: ts.PropertyAccessExpression): boolean {
  const direct = lowerer.checker.getSymbolAtLocation(access.name);
  if (direct)
    return (
      lowerer.isStdlibSymbol(direct) ||
      lowerer.isStdlibSymbol(jsThisAssignedBaseMember(lowerer, direct, access.name.text))
    );
  // An IMPLICIT-ANY instance body (the checker sees an `any` receiver —
  // no member symbol resolves) or an ALIASED-TYPEOF narrow (the checker
  // sees the un-narrowed union — `val.length` on String|Number has no
  // property symbol): typeOf answers the bound/narrowed type — resolve
  // the member from it, the same provenance answer the checker would
  // give on a typed receiver (`path.startsWith` with path bound string
  // IS String.prototype.startsWith).
  if (lowerer.implicitParamTypes !== null || lowerer.aliasNarrowTypes.size > 0) {
    const viaType = lowerer.checker.getPropertyOfType(
      lowerer.typeOf(access.expression),
      access.name.text,
    );
    return lowerer.isStdlibSymbol(viaType ?? undefined);
  }
  return false;
}

/** The base member that a JavaScript class's `this.name = v` assignments
 * write when its base type declares `name` (`this.length = 0` in a class
 * that extends Array). checkJs binds the assignment as a declaration of the
 * class's own, but the write and every read reach the inherited property,
 * as in Node. Undefined when any declaration is something else. */
export function jsThisAssignedBaseMember(
  lowerer: Lowerer,
  symbol: ts.Symbol,
  name: string,
): ts.Symbol | undefined {
  let owner: ts.ClassLikeDeclaration | undefined;
  for (const decl of symbol.declarations ?? []) {
    if (!isJsSourceFile(ts.getSourceFileOfNode(decl))) return undefined;
    const target = ts.isBinaryExpression(decl) ? decl.left : decl;
    if (
      !(ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) ||
      target.expression.kind !== ts.SyntaxKind.ThisKeyword
    )
      return undefined;
    let node: ts.Node | undefined = target.parent;
    while (node && !ts.isClassLikeDeclaration(node)) node = node.parent;
    if (!node || (owner !== undefined && owner !== node)) return undefined;
    owner = node;
  }
  if (!owner) return undefined;
  const classSymbol = owner.name ? lowerer.checker.getSymbolAtLocation(owner.name) : undefined;
  // The class layout already decided (the JS field collector): a name the
  // class keeps as its own field is the class's member, not the base's.
  const info = classSymbol ? lowerer.classBySymbol.get(classSymbol) : undefined;
  if (info?.fields.has(name)) return undefined;
  const instance = classSymbol ? lowerer.checker.getDeclaredTypeOfSymbol(classSymbol) : undefined;
  if (!instance || (instance.flags & ts.TypeFlags.Object) === 0) return undefined;
  for (const base of lowerer.checker.getBaseTypes(instance as ts.InterfaceType)) {
    const inherited = lowerer.checker.getPropertyOfType(base, name);
    if (inherited) return inherited;
  }
  return undefined;
}

/** The provenance check the CHILD receiver lowerings use: a stdlib
 * member, OR a member the user's own child-shaped interface declares
 * (the NgrokChildProcess idiom — mapType's duck rule admits an
 * interface only when EVERY member names the lowered ChildProcess
 * surface, so accepting its members here cannot widen the surface;
 * the receiver-kind gate already proved the type maps to child). */
export function isChildSurfaceMember(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): boolean {
  if (isStdlibMember(lowerer, access)) return true;
  const sym = lowerer.checker.getSymbolAtLocation(access.name);
  const decl = sym ? sym.declarations[0] : undefined;
  const iface = decl?.parent;
  if (!decl || !iface || !ts.isInterfaceDeclaration(iface)) return false;
  if (lowerer.isStdlibFile(ts.getSourceFileOfNode(decl))) return false;
  return lowerer.mapTypeOf(lowerer.checker.getTypeAtLocation(iface.name))?.kind === "child";
}

/** The writer half of isChildSurfaceMember: a stdlib member, OR a member
 * the user's own writable-pipe interface declares (the hand-written
 * `Pipe { write; end }` idiom naming child.stdin — mapType's writer duck
 * rule admits an interface only when every member names the child writer
 * surface and `write` takes a written chunk and answers the backpressure
 * boolean, so accepting its members here cannot widen the surface). */
export function isChildWriterSurfaceMember(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): boolean {
  if (isStdlibMember(lowerer, access)) return true;
  const sym = lowerer.checker.getSymbolAtLocation(access.name);
  const decl = sym ? sym.declarations[0] : undefined;
  const iface = decl?.parent;
  if (!decl || !iface || !ts.isInterfaceDeclaration(iface)) return false;
  if (lowerer.isStdlibFile(ts.getSourceFileOfNode(decl))) return false;
  return lowerer.mapTypeOf(lowerer.checker.getTypeAtLocation(iface.name))?.kind === "childWriter";
}

/** True iff some declaration of the symbol lives in the standard library
 * (shipped ambient or default lib — the provenance half of every
 * supported-surface check). `some`, not `[0]`: divergence overrides merge
 * with lib interfaces, so a member can carry declarations from both. A
 * user's own declaration is in neither, so shadowing never matches. */
export function isStdlibSymbol(lowerer: Lowerer, symbol: ts.Symbol | undefined): boolean {
  return (
    !!symbol && symbol.declarations.some((d) => lowerer.isStdlibFile(ts.getSourceFileOfNode(d)))
  );
}

/** The canonical stdlib-global name `expr` denotes, or null. Three
 * spellings reach the same global (Node's own aliasing):
 *   - the bare identifier (`process`), name + provenance checked;
 *   - the default import from `process`/`node:process`, whose value is
 *     exactly the global process object;
 *   - the `global` identifier — Node's alias of globalThis — and
 *     `globalThis` itself both canonicalize to "globalThis";
 *   - a property read off globalThis (`globalThis.process`,
 *     `global.process`), optional or not (`globalThis?.process`): the
 *     global object is never nullish, so the guard cannot short-circuit
 *     and the read is the plain one — `declare var` globals ARE
 *     properties of `typeof globalThis`, same symbol either way;
 *   - a local alias binding (`const process = globalThis.process`, the
 *     tamper-guard prologue) registered in stdlibGlobalAliases;
 *   - a const binding of the Map or Set constructor (`const M = Map`,
 *     builtinClassAliasOf). */
/** The symbol an identifier reads. A shorthand property's name (`{ Date }`)
 * reads the binding of the same name, not the property it declares. */
export function identifierReadSymbol(lowerer: Lowerer, expr: ts.Identifier): ts.Symbol | undefined {
  if (expr.parent && ts.isShorthandPropertyAssignment(expr.parent) && expr.parent.name === expr)
    return (
      lowerer.checker.getShorthandAssignmentValueSymbol(expr.parent) ??
      lowerer.checker.getSymbolAtLocation(expr)
    );
  return lowerer.checker.getSymbolAtLocation(expr);
}

const HTTP_WEB_PLATFORM_GLOBALS: ReadonlySet<string> = new Set([
  "WebSocket",
  "CloseEvent",
  "MessageEvent",
]);

/** The static member name a dot or a literal-keyed bracket read names
 * (`mod.member`, `mod["member"]`), or null for every other key. */
function httpMemberNameOf(expr: ts.Expression): string | null {
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  if (!ts.isElementAccessExpression(expr) || expr.questionDotToken !== undefined) return null;
  const key = expr.argumentExpression;
  return ts.isStringLiteralLike(key) ? key.text : null;
}

/** Whether `module`'s member `member` is one of the web-platform globals
 * `node:http` re-exports in Node 24 (HTTP_WEB_PLATFORM_GLOBALS). */
export function isHttpWebPlatformMember(module: string | null, member: string): boolean {
  return module === "http" && HTTP_WEB_PLATFORM_GLOBALS.has(member);
}

/** The web-platform global a `node:http` member read names, or null. The
 * member is one of HTTP_WEB_PLATFORM_GLOBALS read through a binding of the
 * module (a namespace or default import, an import-equals, a require result),
 * by dot or by a literal bracket key, so every spelling the module offers
 * answers the global's lowering and the same value at each. */
export function httpWebPlatformGlobalOf(lowerer: Lowerer, expr: ts.Expression): string | null {
  const access = withoutParenthesesTypeWrappers(expr);
  const name = httpMemberNameOf(access);
  if (name === null || !HTTP_WEB_PLATFORM_GLOBALS.has(name)) return null;
  let module: string | null = null;
  if (ts.isPropertyAccessExpression(access)) {
    module = lowerer.builtinMemberOf(access)?.module ?? null;
  } else if (ts.isElementAccessExpression(access)) {
    const receiver: ts.Expression = access.expression;
    module = lowerer.builtinNamespaceModuleOf(receiver);
  }
  return isHttpWebPlatformMember(module, name) ? name : null;
}

export function stdlibGlobalNameOf(lowerer: Lowerer, expr: ts.Expression): string | null {
  if (ts.isParenthesizedExpression(expr)) return stdlibGlobalNameOf(lowerer, expr.expression);
  // The global-object detection chain (`typeof global < "u" ? global :
  // typeof window < "u" ? window : {}`): a condition with static typeof
  // answers selects one arm, and only that arm ever evaluates.
  if (ts.isConditionalExpression(expr)) {
    const taken = staticCondition(lowerer, expr.condition);
    if (taken === null) return null;
    return stdlibGlobalNameOf(lowerer, taken ? expr.whenTrue : expr.whenFalse);
  }
  if (ts.isIdentifier(expr)) {
    const symbol = identifierReadSymbol(lowerer, expr);
    // `globalThis` itself: a reserved intrinsic — tsc rejects user
    // global bindings, but local parameters can shadow it. Its special
    // symbol has no ordinary declarations for the provenance check.
    if (
      expr.text === "globalThis" &&
      (!symbol || symbol.declarations.length === 0 || lowerer.isStdlibSymbol(symbol))
    )
      return "globalThis";
    if (!symbol) return null;
    // A require binding the file reassigns owns checked-dynamic storage:
    // the checker models `var EE = require("events")` as an alias of the
    // module's export, but the binding holds whatever the file stored there.
    {
      const decl = symbol.declarations.find(ts.isVariableDeclaration);
      if (decl !== undefined && isRebindableRequireDecl(lowerer, decl)) return null;
    }
    const alias = lowerer.stdlibGlobalAliases.get(symbol);
    if (alias !== undefined) return alias;
    const classAlias = lowerer.builtinClassAliasOf(symbol);
    if (classAlias?.kind === "collection") return classAlias.which;
    const decl = symbol.declarations[0];
    if (decl !== undefined && ts.isImportClause(decl) && decl.name !== undefined) {
      const importDecl = decl.parent;
      if (ts.isImportDeclaration(importDecl) && ts.isStringLiteral(importDecl.moduleSpecifier)) {
        const spec = importDecl.moduleSpecifier.text;
        if (spec === "process" || spec === "node:process") return "process";
      }
    }
    // An IMPORTED binding of a builtin module's re-exported global
    // (`import { Buffer } from "node:buffer"` — Node's module spelling
    // of the same object) resolves through the alias to the fallback
    // file's own export, so provenance and name check out exactly like
    // the bare-global spelling. A user module re-exporting its own
    // `Buffer` resolves to a user-file declaration and still misses.
    const resolved =
      symbol.flags & ts.SymbolFlags.Alias ? lowerer.checker.getAliasedSymbol(symbol) : symbol;
    if (!lowerer.isStdlibSymbol(resolved)) {
      // A CommonJS binding of the buffer module's Buffer (`var Buffer =
      // require('buffer').Buffer`, `const { Buffer } = require('buffer')`
      // — safe-buffer and compression): the module member IS the global
      // constructor.
      if (
        decl !== undefined &&
        (ts.isVariableDeclaration(decl) || ts.isBindingElement(decl)) &&
        isJsSourceFile(ts.getSourceFileOfNode(decl))
      ) {
        const imported = lowerer.builtinImportOf(expr);
        if (imported?.module === "buffer" && imported.member === "Buffer") return "Buffer";
      }
      return null;
    }
    return ts.symbolName(resolved) === "global" ? "globalThis" : ts.symbolName(resolved);
  }
  if (ts.isPropertyAccessExpression(expr)) {
    // The buffer module's Buffer (`require("buffer").Buffer`, `buffer_1.Buffer`)
    // is the global constructor.
    if (bufferNamespaceMember(lowerer, expr)) return "Buffer";
    const httpGlobal = httpWebPlatformGlobalOf(lowerer, expr);
    if (httpGlobal !== null) return httpGlobal;
    // A cast of the global object (`(globalThis as { Buffer?: B }).Buffer`,
    // `(globalThis as any).Buffer`) changes only its static type: the
    // member is the global object's own.
    const uncast = withoutParenthesesTypeWrappers(expr.expression);
    if (uncast !== withoutParentheses(expr.expression)) {
      if (!ts.isIdentifier(uncast) || stdlibGlobalNameOf(lowerer, uncast) !== "globalThis")
        return null;
      const member = lowerer.checker.getPropertyOfType(lowerer.typeOf(uncast), expr.name.text);
      if (!member || !lowerer.isStdlibSymbol(member)) return null;
      return ts.symbolName(member) === "global" ? "globalThis" : ts.symbolName(member);
    }
    if (stdlibGlobalNameOf(lowerer, expr.expression) !== "globalThis") return null;
    // Through a detection chain the checker types the receiver as the
    // union of every arm; the selected arm (the global object) owns the
    // member.
    const selected = staticallySelected(lowerer, expr.expression);
    const symbol =
      (selected === expr.expression || ts.isIdentifier(withoutParentheses(expr.expression))
        ? lowerer.checker.getSymbolAtLocation(expr.name)
        : lowerer.checker.getPropertyOfType(lowerer.typeOf(selected), expr.name.text)) ??
      // A spelling whose static type names no such member (`const host: any
      // = globalThis; host.fetch`) is still the global object, as a cast of
      // it is: the member is the global object's own.
      globalObjectMember(lowerer, expr);
    if (!symbol || !lowerer.isStdlibSymbol(symbol)) return null;
    return ts.symbolName(symbol) === "global" ? "globalThis" : ts.symbolName(symbol);
  }
  if (ts.isElementAccessExpression(expr)) return httpWebPlatformGlobalOf(lowerer, expr);
  return null;
}

/** The name of a built-in global read directly from the global object
 * (`globalThis.fetch`, `global.fetch`, through a binding of the global
 * object too): the member's name node, which is an identifier whose symbol
 * is the global's own, so everything that recognizes the bare name by text
 * and provenance recognizes this node as well. `globalThis.fetch(…)` is
 * then the call `fetch(…)` is, and `new globalThis.URL(…)` already takes
 * its class this way. An optional step off the global object
 * (`globalThis?.fetch`) is the same read once the chain lowering admitted
 * the guard. Null for an un-admitted optional read, for a member that is no
 * standard-library global (a script's own `var`), and for the global
 * object's names for itself. */
export function globalObjectMemberName(
  lowerer: Lowerer,
  expr: ts.Expression,
): ts.Identifier | null {
  if (!ts.isPropertyAccessExpression(expr) || lowerer.chainBlocked(expr)) return null;
  if (!ts.isIdentifier(expr.name)) return null;
  // Most member reads have another receiver: decide those by spelling
  // before asking the checker.
  const receiver = withoutParenthesesTypeWrappers(expr.expression);
  if (
    ts.isIdentifier(receiver) &&
    receiver.text !== "globalThis" &&
    receiver.text !== "global" &&
    lowerer.stdlibGlobalAliases.size === 0
  )
    return null;
  if (!ts.isIdentifier(receiver) && !ts.isConditionalExpression(receiver)) return null;
  if (lowerer.chainBlocked(expr)) return null;
  if (stdlibGlobalNameOf(lowerer, expr.expression) !== "globalThis") return null;
  const canonical = stdlibGlobalNameOf(lowerer, expr);
  return canonical !== null && canonical !== "globalThis" && canonical === expr.name.text
    ? expr.name
    : null;
}

/** True iff `expr` denotes THE standard-library global `name` — name AND
 * provenance, because neither alone suffices: several globals share
 * member names (Math.log must never lower as console.log), and a user
 * binding shadowing a global's name has a different, non-stdlib symbol.
 * All of stdlibGlobalNameOf's spellings answer (globalThis.process is
 * process; `const process = globalThis.process` aliases through). */
export function isStdlibGlobal(lowerer: Lowerer, expr: ts.Expression, name: string): boolean {
  return stdlibGlobalNameOf(lowerer, expr) === name;
}

/** The member name of a `<global>.<member>` access whose receiver is THE
 * standard-library global `name` (console, JSON, process, Math). Null for
 * anything else, so property-lowering chains keep trying other
 * receivers. */
export function stdlibGlobalMember(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
  name: string,
): string | null {
  if (lowerer.chainBlocked(access)) return null;
  return lowerer.isStdlibGlobal(access.expression, name) ? access.name.text : null;
}

/** `const process = globalThis.process` (and any `const x = <stdlib
 * global>` snapshot — the suite harness's tamper-guard prologue): the
 * binding is pure alias plumbing. Nothing in a compiled program can
 * reassign a stdlib global, so the snapshot IS the global: the symbol
 * registers in stdlibGlobalAliases (every receiver check resolves
 * through it — see stdlibGlobalNameOf) and the declaration emits
 * nothing. Only the globals with lowered member surfaces alias this
 * way; aliasing, say, `Math` would change nothing (its members lower
 * by receiver too). Returns true when recognized. */

/** The function or source file a node runs in. */
function runtimeScopeOf(node: ts.Node): ts.Node | undefined {
  for (let n: ts.Node | undefined = node; n !== undefined; n = n.parent) {
    if (ts.isSourceFile(n) || ts.isFunctionLike(n)) return n;
  }
  return undefined;
}

/** Whether a node sits directly in a function body or the source file. */
function unconditionalOwner(owner: ts.Node | undefined): boolean {
  return (
    owner !== undefined &&
    (ts.isSourceFile(owner) ||
      (ts.isBlock(owner) && owner.parent !== undefined && ts.isFunctionLike(owner.parent)))
  );
}

/** The statement holding `node`. */
function enclosingStatementOf(node: ts.Node): ts.Node | undefined {
  let n: ts.Node | undefined = node;
  while (n !== undefined && n.parent !== undefined && !ts.isStatement(n)) n = n.parent;
  return n === node ? undefined : n;
}

/** Whether every direct call of `fn` runs in `scope` after `after`, and the
 * function is never used as a value: a reference could run before the
 * initializer. */
function functionCalledOnlyAfter(
  lowerer: Lowerer,
  fn: ts.FunctionDeclaration,
  scope: ts.Node,
  after: number,
): boolean {
  if (fn.name === undefined) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(fn.name);
  if (symbol === undefined) return false;
  const name = fn.name.text;
  let calls = 0;
  let ok = true;
  const visit = (n: ts.Node): void => {
    if (!ok) return;
    if (ts.isIdentifier(n) && n.text === name && n !== fn.name) {
      const sym = lowerer.checker.getSymbolAtLocation(n);
      if (sym === symbol) {
        const parent = n.parent;
        if (parent === undefined || !ts.isCallExpression(parent) || parent.expression !== n) {
          ok = false;
        } else if (n.getStart() <= after || runtimeScopeOf(parent) !== scope) {
          ok = false;
        } else {
          calls++;
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(ts.getSourceFileOfNode(fn), visit);
  return ok && calls > 0;
}

/** Whether a non-const binding's initializer provably ran before `use`
 * reads it. The declaration must sit directly in a function body or the
 * source file. A use in the same scope must follow it. A use in a nested
 * function is safe when the function is an expression or arrow created after
 * the initializer, or a declaration every direct call of which runs in the
 * same scope after it. Anything else keeps the checked lane. */
function bindingInitializerDominates(
  lowerer: Lowerer,
  symbol: ts.Symbol,
  decl: ts.Node,
  use: ts.Node | undefined,
): boolean {
  if (use === undefined || !bindingNeverReassigned(lowerer.bindingScope(), symbol, decl))
    return false;
  let statement: ts.Node | undefined = decl;
  while (statement !== undefined && !ts.isVariableStatement(statement))
    statement = statement.parent;
  if (statement === undefined || !unconditionalOwner(statement.parent)) return false;
  const initEnd = statement.getEnd();
  const scope = runtimeScopeOf(decl);
  if (scope === undefined) return false;
  if (runtimeScopeOf(use) === scope) return use.getStart() > initEnd;
  const fn = runtimeScopeOf(use);
  if (fn === undefined || fn === scope) return false;
  if (ts.isFunctionDeclaration(fn)) return functionCalledOnlyAfter(lowerer, fn, scope, initEnd);
  if (!ts.isFunctionLike(fn)) return false;
  const created = enclosingStatementOf(fn);
  return (
    created !== undefined &&
    unconditionalOwner(created.parent) &&
    runtimeScopeOf(created) === scope &&
    created.getStart() > initEnd
  );
}

/** The initializer of a never-reassigned `let` binding declared directly
 * with a value. Null for any other binding. */
function letBindingInitializer(lowerer: Lowerer, id: ts.Identifier): ts.Expression | null {
  const symbol = lowerer.checker.getSymbolAtLocation(id);
  const decl = symbol?.declarations[0];
  if (
    symbol === undefined ||
    decl === undefined ||
    !ts.isVariableDeclaration(decl) ||
    decl.initializer === undefined
  )
    return null;
  const list = decl.parent;
  if (!ts.isVariableDeclarationList(list) || (list.flags & ts.NodeFlags.Let) === 0) return null;
  if (!bindingNeverReassigned(lowerer.bindingScope(), symbol, decl)) return null;
  return decl.initializer;
}

/** Whether a never-reassigned let binding's initializer provably names the
 * module's own object or its webcrypto member. Such a binding can hold only
 * the module, or be in its temporal dead zone, so a use may take the fast
 * path after reading the binding: the read throws where Node throws. */
export function letBindingNamesCrypto(lowerer: Lowerer, id: ts.Identifier): boolean {
  const init = letBindingInitializer(lowerer, id);
  return (
    init !== null &&
    (isCryptoModuleReceiver(lowerer, init, new Set(), undefined, true) ||
      isWebcryptoObject(lowerer, init, new Set(), undefined, true))
  );
}

/** Whether a never-reassigned let binding's initializer provably names the
 * module object itself, not its webcrypto member. */
export function letBindingNamesModule(lowerer: Lowerer, id: ts.Identifier): boolean {
  const init = letBindingInitializer(lowerer, id);
  return init !== null && isCryptoModuleReceiver(lowerer, init, new Set(), undefined, true);
}

/** Whether `expr` is the node:crypto module object with provable provenance:
 * the crypto global, a namespace import of the module, a require binding of
 * it, or an import-equals of it. An expression merely TYPED as the module
 * (a call result, a parameter) is not one: a WebCrypto alias declaration
 * emits no code, so its receiver must be the module's own object for the
 * evaluation to be droppable. */
export function isCryptoModuleReceiver(
  lowerer: Lowerer,
  expr: ts.Expression,
  seen = new Set<ts.Symbol>(),
  use?: ts.Node,
  trusted = false,
): boolean {
  const e = withoutParenthesesTypeWrappers(expr);
  const cryptoSpecifier = (spec: string | null | undefined): boolean =>
    spec === "crypto" || spec === "node:crypto";
  if (ts.isCallExpression(e)) return cryptoSpecifier(requireSpecOf(e));
  if (!ts.isIdentifier(e)) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(e);
  const decl = symbol?.declarations[0];
  if (decl === undefined) return false;
  if (ts.isNamespaceImport(decl)) {
    const parent = decl.parent?.parent;
    const spec =
      parent !== undefined && ts.isImportDeclaration(parent) ? parent.moduleSpecifier : undefined;
    return cryptoSpecifier(ts.isStringLiteral(spec) ? spec.text : null);
  }
  if (ts.isImportClause(decl)) {
    // A default import of the module object (`import crypto from "node:crypto"`).
    const importDecl = decl.parent;
    const spec =
      importDecl !== undefined && ts.isImportDeclaration(importDecl)
        ? importDecl.moduleSpecifier
        : undefined;
    return cryptoSpecifier(ts.isStringLiteral(spec) ? spec.text : null);
  }
  if (ts.isImportSpecifier(decl)) {
    // `import { default as crypto } from "node:crypto"` binds the module
    // object through a named import whose imported name is "default".
    const imported = decl.propertyName ?? decl.name;
    const parent = decl.parent?.parent?.parent;
    const spec =
      parent !== undefined && ts.isImportDeclaration(parent) ? parent.moduleSpecifier : undefined;
    return (
      ts.isIdentifier(imported) &&
      imported.text === "default" &&
      cryptoSpecifier(ts.isStringLiteral(spec) ? spec.text : null)
    );
  }
  if (ts.isImportEqualsDeclaration(decl)) {
    const ref = decl.moduleReference;
    const spec =
      ts.isExternalModuleReference(ref) && ts.isStringLiteral(ref.expression)
        ? ref.expression.text
        : null;
    return cryptoSpecifier(spec);
  }
  if (ts.isVariableDeclaration(decl) && decl.initializer !== undefined) {
    // Follow a const binding, or a let/var the program never reassigns: a
    // reassigned binding can hold anything later.
    const list = decl.parent;
    const constBinding =
      ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const) !== 0;
    if (symbol === undefined) return false;
    if (
      !constBinding &&
      !(trusted
        ? bindingNeverReassigned(lowerer.bindingScope(), symbol, decl)
        : bindingInitializerDominates(lowerer, symbol, decl, use))
    )
      return false;
    if (cryptoSpecifier(requireSpecOf(decl.initializer))) return true;
    if (seen.has(symbol)) return false;
    seen.add(symbol);
    return isCryptoModuleReceiver(lowerer, decl.initializer, seen, use, trusted);
  }
  return false;
}

/** The crypto module export a binding names after following import aliases
 * and re-exports: "webcrypto" or "subtle" for the module's own exports. A
 * user module's own binding of that name resolves to a user declaration and
 * answers null. */
export function cryptoModuleMemberOfBinding(
  lowerer: Lowerer,
  id: ts.Identifier,
): "webcrypto" | "subtle" | null {
  const symbol = lowerer.checker.getSymbolAtLocation(id);
  if (symbol === undefined) return null;
  const resolved =
    (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? lowerer.checker.getAliasedSymbol(symbol) : symbol;
  if (!lowerer.isStdlibSymbol(resolved)) return null;
  const name = ts.symbolName(resolved);
  return name === "webcrypto" || name === "subtle" ? name : null;
}

/** Whether `expr` is the module's `webcrypto` object with provable
 * provenance: `<module>.webcrypto` over a provable receiver, a named import
 * of it, or a destructured require binding of it. */
export function isWebcryptoObject(
  lowerer: Lowerer,
  expr: ts.Expression,
  seen = new Set<ts.Symbol>(),
  use?: ts.Node,
  trusted = false,
): boolean {
  const e = withoutParenthesesTypeWrappers(expr);
  const cryptoSpecifier = (spec: string | null | undefined): boolean =>
    spec === "crypto" || spec === "node:crypto";
  if (ts.isPropertyAccessExpression(e) && !e.questionDotToken && e.name.text === "webcrypto")
    return isCryptoModuleReceiver(lowerer, e.expression, new Set(), use, trusted);
  if (ts.isElementAccessExpression(e) && !e.questionDotToken) {
    const key = withoutParentheses(e.argumentExpression);
    if (ts.isStringLiteralLike(key) && key.text === "webcrypto")
      return isCryptoModuleReceiver(lowerer, e.expression, new Set(), use, trusted);
  }
  if (!ts.isIdentifier(e)) return false;
  if (cryptoModuleMemberOfBinding(lowerer, e) === "webcrypto") return true;
  const symbol = lowerer.checker.getSymbolAtLocation(e);
  const decl = symbol?.declarations[0];
  if (decl === undefined) return false;
  if (ts.isImportSpecifier(decl)) {
    const imported = decl.propertyName ?? decl.name;
    const parent = decl.parent?.parent?.parent;
    const spec =
      parent !== undefined && ts.isImportDeclaration(parent) ? parent.moduleSpecifier : undefined;
    return (
      ts.isIdentifier(imported) &&
      imported.text === "webcrypto" &&
      cryptoSpecifier(ts.isStringLiteral(spec) ? spec.text : null)
    );
  }
  if (ts.isBindingElement(decl)) {
    // A destructuring keeps the module's own object while the binding is
    // const or never reassigned.
    const name = decl.propertyName ?? decl.name;
    const declarator = decl.parent?.parent;
    if (declarator === undefined || !ts.isVariableDeclaration(declarator)) return false;
    const list = declarator.parent;
    const constBinding =
      ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const) !== 0;
    if (
      symbol === undefined ||
      (!constBinding && !bindingNeverReassigned(lowerer.bindingScope(), symbol, decl))
    )
      return false;
    const init = declarator.initializer;
    return (
      ts.isIdentifier(name) &&
      name.text === "webcrypto" &&
      cryptoSpecifier(init ? requireSpecOf(init) : null)
    );
  }
  if (ts.isVariableDeclaration(decl) && decl.initializer !== undefined) {
    // A binding of the module's webcrypto object (`const w = crypto.webcrypto`)
    // is followed while it is const or never reassigned.
    const list = decl.parent;
    const constBinding =
      ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const) !== 0;
    if (symbol === undefined || seen.has(symbol)) return false;
    if (
      !constBinding &&
      !(trusted
        ? bindingNeverReassigned(lowerer.bindingScope(), symbol, decl)
        : bindingInitializerDominates(lowerer, symbol, decl, use))
    )
      return false;
    seen.add(symbol);
    return isWebcryptoObject(lowerer, decl.initializer, seen, use, trusted);
  }
  return false;
}

/** The WebCrypto object a `const` initializer names: the `subtle` member of
 * a Crypto receiver ("crypto.subtle"), or node:crypto's `webcrypto` member
 * ("crypto", the Crypto object). The receiver must have provable module
 * provenance (isCryptoModuleReceiver); anything else keeps its ordinary
 * lane, so its own evaluation happens. Null for every other initializer. */
function webcryptoAliasNameOf(lowerer: Lowerer, expr: ts.Expression): string | null {
  let e = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isPropertyAccessExpression(e) || e.questionDotToken) return null;
  if (e.name.text === "subtle") {
    // The crypto global, the module namespace (its `subtle` is the same
    // object) and a Crypto object all answer the module's subtle.
    if (stdlibGlobalNameOf(lowerer, e.expression) === "crypto") return "crypto.subtle";
    if (isCryptoModuleReceiver(lowerer, e.expression, new Set(), expr)) return "crypto.subtle";
    if (isWebcryptoObject(lowerer, e.expression, new Set(), expr)) return "crypto.subtle";
    return null;
  }
  // Only the module's `webcrypto` member names the Crypto object; another
  // member of the same chain is not this alias.
  if (e.name.text !== "webcrypto") return null;
  if (isWebcryptoObject(lowerer, e, new Set(), expr)) return "crypto";
  return null;
}

/** Whether an expression contains an await. An alias declaration emits no
 * code, so an awaited initializer (a literal import's microtask hop) would
 * be dropped; such declarations keep their ordinary lane. */
function containsAwait(node: ts.Node): boolean {
  let found = false;
  // Iterative walking keeps absurd nesting (the binderBinaryExpressionStress
  // program) from overflowing the stack before the lowering's nesting fence.
  ts.walkPreorder(node, (child) => {
    if (ts.isAwaitExpression(child)) {
      found = true;
      return "stop";
    }
    return undefined;
  });
  return found;
}

export function stdlibGlobalAliasNameOf(
  lowerer: Lowerer,
  init: ts.Expression | undefined,
): string | null {
  if (!init) return null;
  if (containsAwait(init)) return null;
  // CommonJS packages commonly guard Node's always-present globals for
  // browser bundlers (`let p = process || {}`). In the Node execution
  // model the left object is unconditionally truthy, so the fallback is
  // never evaluated and the binding is the same global snapshot as the
  // direct spelling. Keep this deliberately to `||` with a surfaced
  // stdlib-global left operand; arbitrary capability probes retain their
  // runtime value semantics.
  let aliasExpr = init;
  while (ts.isParenthesizedExpression(aliasExpr)) aliasExpr = aliasExpr.expression;
  if (
    ts.isBinaryExpression(aliasExpr) &&
    aliasExpr.operatorToken.kind === ts.SyntaxKind.BarBarToken &&
    stdlibGlobalNameOf(lowerer, aliasExpr.left) !== null
  ) {
    aliasExpr = aliasExpr.left;
  }
  // `const process = require('node:process')`: Node's process MODULE is
  // the global process object (module.exports === globalThis.process),
  // so the binding aliases the global exactly like `const process =
  // globalThis.process`. Preflight admits exactly this shape
  // (processModuleAliasRequire7); commander's lib/command.js opens with
  // it.
  const webcrypto = webcryptoAliasNameOf(lowerer, aliasExpr);
  if (webcrypto !== null) return webcrypto;
  const requireSpec = requireSpecOf(aliasExpr);
  const name =
    requireSpec === "process" || requireSpec === "node:process"
      ? "process"
      : bufferNamespaceMember(lowerer, aliasExpr)
        ? "Buffer"
        : stdlibGlobalNameOf(lowerer, aliasExpr);
  if (name === null) return null;
  // These globals have provenance-aware call or member lowering, so a
  // stable snapshot keeps the same dispatch as the original global.
  // Other callable globals still use their ordinary value paths.
  return SNAPSHOT_GLOBALS.has(name) ? name : null;
}

/** The globals a `const x = <global>` snapshot aliases (stdlibGlobalAliasNameOf).
 * Node defines every one of them, so an optional step over one of them
 * (`proc?.env`, `globalThis.process?.env`) is the plain member read. */
export const SNAPSHOT_GLOBALS: ReadonlySet<string> = new Set([
  "process",
  "console",
  "globalThis",
  "performance",
  "Array",
  "Buffer",
  "BigInt",
  "Number",
  "String",
  "Boolean",
  // Code generation from strings throws Node's EvalError at every call
  // (code-generation.ts); zod 4 probes `const F = Function; new F("")`.
  "Function",
  "eval",
]);

/** `buffer.Buffer` through a buffer-module namespace binding (`var buffer
 * = require('buffer')`): the module's Buffer IS the global constructor. */
export function bufferNamespaceMember(lowerer: Lowerer, expr: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(expr) || expr.name.text !== "Buffer") return false;
  const member = lowerer.builtinMemberOf(expr);
  return member?.module === "buffer" && member.member === "Buffer";
}

export function stdlibGlobalAliasDecl(
  lowerer: Lowerer,
  nameNode: ts.Node,
  init: ts.Expression | undefined,
): boolean {
  if (!ts.isIdentifier(nameNode)) return false;
  const name = stdlibGlobalAliasNameOf(lowerer, init);
  if (name === null) return false;
  // The WebCrypto snapshots name an immutable object; a mutable binding can
  // be reassigned, so it keeps its ordinary storage.
  if (
    (name === "crypto.subtle" || name === "crypto") &&
    ts.isVariableDeclaration(nameNode.parent) &&
    (ts.getCombinedNodeFlags(nameNode.parent) & ts.NodeFlags.Const) === 0
  )
    return false;
  // Mutable global-object bindings keep real storage, even when never
  // reassigned: var can be observed before initialization and let has TDZ.
  if (
    name === "globalThis" &&
    ts.isVariableDeclaration(nameNode.parent) &&
    (ts.getCombinedNodeFlags(nameNode.parent) & ts.NodeFlags.Const) === 0
  )
    return false;
  const symbol = lowerer.checker.getSymbolAtLocation(nameNode);
  if (!symbol) return false;
  lowerer.stdlibGlobalAliases.set(symbol, name);
  if (init !== undefined && castGlobalAliasSource(lowerer, init))
    lowerer.castGlobalAliases.add(symbol);
  // The snapshot exists for reads, and its declaration emits nothing: a
  // read that needs its VALUE (an argument, a return) cannot resolve, so
  // register the declaration to report the cause there rather than at the
  // use (rejectUnresolvedSymbol). TypeScript sources only: JavaScript
  // bindings keep their checked-dynamic value paths. A snapshot no read
  // resolves stays elided — reading a global has no side effects, so
  // eliding an unread one is observationally identical to Node.
  if (!isJsSourceFile(ts.getSourceFileOfNode(nameNode)))
    lowerer.stdlibGlobalAliasDecls.set(symbol, { alias: name, name: nameNode });
  return true;
}

/** True when an alias initializer reads its global through a cast of the
 * global object (`(globalThis as { Buffer?: B }).Buffer`), directly or as
 * the left operand of `||` (stdlibGlobalAliasNameOf's guard), or copies an
 * alias made that way. Such an alias carries the cast's static type. */
function castGlobalAliasSource(lowerer: Lowerer, init: ts.Expression): boolean {
  let source = withoutParentheses(init);
  if (ts.isBinaryExpression(source) && source.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    source = withoutParentheses(source.left);
  if (ts.isPropertyAccessExpression(source))
    return (
      withoutParenthesesTypeWrappers(source.expression) !== withoutParentheses(source.expression)
    );
  if (ts.isIdentifier(source)) {
    const symbol = lowerer.checker.getSymbolAtLocation(source);
    return symbol !== undefined && lowerer.castGlobalAliases.has(symbol);
  }
  return false;
}

/** True iff the symbol is declared ONLY by the adopted @types/node
 * surface (no es-lib or shipped-ambient declaration merges in) — chooses
 * the SC2020 fence's wording: "typed by @types/node", not "standard
 * library". */
export function nodeTypesOnlySymbol(lowerer: Lowerer, sym: ts.Symbol | null | undefined): boolean {
  const decls = sym ? sym.declarations : undefined;
  if (!decls || decls.length === 0) return false;
  let viaNode = false;
  for (const d of decls) {
    const sf = ts.getSourceFileOfNode(d);
    if (sf.isDeclarationFile && isNodeTypesPath(sf.fileName)) viaNode = true;
    else if (lowerer.isStdlibFile(sf)) return false;
  }
  return viaNode;
}
