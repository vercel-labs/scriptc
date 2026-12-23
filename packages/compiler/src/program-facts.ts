/* The registry of whole-program facts.
 *
 * A whole-program fact is a decision that one occurrence somewhere in a
 * program makes for code that has nothing to do with the occurrence: every
 * value of a type, every site of a kind, a whole file, a whole shape, or the
 * runtime build the program links. Such a fact is a cliff: an unrelated line
 * changes how other code compiles. Some are sound closed-world choices, some
 * are designed, and some are shortcuts; all of them are listed here, so that
 * adding one is a visible act and removing one has a list to work from.
 *
 * Nothing in the compiler reads this module. program-facts.test.ts holds
 * the registry to the source:
 *
 *  - every `file` contains its `symbol`;
 *  - no fact is derived from source text or from a spelling, except the
 *    ones the test names while they are being removed;
 *  - every place the compiler iterates the program's source files, or tests
 *    a source file's raw text, is a PROGRAM_SCANS row, either as the scan
 *    that decides a registered fact or with the reason it decides none;
 *  - every `lowererFields` name is one Lowerer.unjournaled lists.
 *
 * To add a whole-program fact: prefer the fact about the value, the site or
 * the symbol it concerns. If the fact has to be program-wide, derive it from
 * the syntax tree, symbols, types or IR, register it here, and say what it
 * would take to make it narrower. */

/** What a fact is derived from. `text` (a file's raw characters, comments
 * and strings included) and `spelling` (any identifier of a given name,
 * whatever it refers to) decide nothing about the program's meaning; the
 * test allows no new fact of either kind. */
export type ProgramFactSource =
  | "syntax"
  | "symbols"
  | "types"
  | "ir"
  | "option"
  | "text"
  | "spelling";

/** How far one occurrence reaches. */
export type ProgramFactScope = "program" | "file" | "type" | "shape" | "runtime-build";

export interface ProgramFact {
  /** The name the fact is referred to by. */
  readonly name: string;
  /** The file that decides it, from the repository root. */
  readonly file: string;
  /** An identifier in that file that decides or holds it. */
  readonly symbol: string;
  readonly source: ProgramFactSource;
  readonly scope: ProgramFactScope;
  /** The occurrence that sets it. */
  readonly setBy: string;
  /** What it switches once set. */
  readonly gates: string;
  /** What a narrower rule would key on, or why none is wanted. */
  readonly narrower: string;
  /** The design, decision or follow-up entry that tracks it; null when
   * nothing does. */
  readonly tracked: string | null;
  /** The Lowerer fields that cache it on first use. */
  readonly lowererFields: readonly string[];
}

const SRC = "packages/compiler/src";

export const PROGRAM_FACTS: readonly ProgramFact[] = [
  {
    name: "held-constructor-values",
    file: `${SRC}/frontend/lowering/held-constructors.ts`,
    symbol: "programHoldsConstructorValue",
    source: "symbols",
    scope: "program",
    setBy:
      "an identifier that resolves to the global String, Number, Boolean or BigInt constructor in a value position (not the callee of a call or the target of `new`)",
    gates:
      "whether a diagnostic is marked heldConstructor, and so whether the untyped-constructors comparison pass runs at all",
    narrower:
      "the value's type flow: a constructor written only into a checked-dynamic slot does not arm the comparison, and the array-callback sites H-2 lowers natively stop writing the value",
    tracked: "RELEASE-PLAN H-1",
    lowererFields: [],
  },
  {
    name: "member-call-receivers",
    file: `${SRC}/frontend/lowering/member-call-receivers.ts`,
    symbol: "memberCallReceivers",
    source: "symbols",
    scope: "program",
    setBy:
      "a store of a function that reads the receiver of its call (a function with its own `this`, outside classes) into a member, by the member's name; and, once such a function reaches a place the census does not follow, any store of a value it cannot classify",
    gates:
      "a member call on a record whose member has that name passes the record as the call's receiver, boxed only if the callee reads it",
    narrower:
      "the member's declaring symbol instead of its name, and the function values that can reach the store, by type flow",
    tracked: "pi-decisions DECISIONS.md 2026-11-07, unbound-method-this slice 2",
    lowererFields: ["memberReceivers"],
  },
  {
    name: "cjs-exports-object",
    file: `${SRC}/frontend/lowering/cjs-exports-object-value.ts`,
    symbol: "cjsExportsObjectModules",
    source: "symbols",
    scope: "file",
    setBy:
      "a CommonJS module binding or inline require() of a table module used as a value (anything but a static export's member read or call), a plain write of one of its exports, or the module handing its own exports object to a reflective Object/Reflect call",
    gates:
      "that module's exports: its export writes also fill a real exports object, and every static member read, call and write of the module goes through that object",
    narrower:
      "the reads that can observe a write made through the object, by escape analysis of the object value; today every static member access of the module pays the checked-dynamic read",
    tracked: "DESIGN.md (cjs-exports object)",
    lowererFields: [],
  },
  {
    name: "thenables-may-be-defined",
    file: `${SRC}/frontend/lowering/thenables.ts`,
    symbol: "programMayDefineThenables",
    source: "text",
    scope: "program",
    setBy:
      "a regular expression over each file's raw text that looks for a `then` definition; it matches in comments and strings",
    gates:
      "every `await` of a checked-dynamic value: PromiseResolve and adoption instead of the plain dynamic await",
    narrower: "the awaited value, at run time",
    tracked: null,
    lowererFields: ["thenablesMayBeDefined"],
  },
  {
    name: "creates-wrappers",
    file: `${SRC}/frontend/lowering/primitive-wrappers.ts`,
    symbol: "programCreatesWrappers",
    source: "symbols",
    scope: "program",
    setBy: "a `new String/Number/Boolean` or an `Object(value)` call in a JavaScript source",
    gates:
      "the mapping of the boxed interface types (`String`, `Number`, `Boolean`) to the checked-dynamic value",
    narrower: "a per-value wrapper tag; closed-world today",
    tracked: "designs/t262-primitive-wrappers",
    lowererFields: ["createsWrappers", "wrapperKinds"],
  },
  {
    name: "typed-web-streams",
    file: `${SRC}/frontend/lowering/builtins/web-streams-dyn.ts`,
    symbol: "programUsesTypedWebStreams",
    source: "symbols",
    scope: "program",
    setBy:
      "a `tee`, `pipeTo` or `pipeThrough` call, a `new WritableStream`, or a `new TransformStream` with arguments in a TypeScript source",
    gates:
      "every ReadableStream, WritableStream and TransformStream value is built with the web stream classes, and two runtime twins",
    narrower: "the construction site of the stream",
    tracked: null,
    lowererFields: ["typedWebStreams"],
  },
  {
    name: "names-web-stream-class",
    file: `${SRC}/frontend/lowering/builtins/web-streams-dyn.ts`,
    symbol: "programNamesWebStreamClass",
    source: "symbols",
    scope: "program",
    setBy: "a reference to a web stream class in a JavaScript source",
    gates: "computed reads of the global object answer the web stream classes, which links them",
    narrower: "the name read",
    tracked: null,
    lowererFields: ["namesWebStreamClass"],
  },
  {
    name: "names-urlpattern",
    file: `${SRC}/frontend/lowering/global-values.ts`,
    symbol: "programNamesUrlPattern",
    source: "symbols",
    scope: "program",
    setBy: "a reference to the global URLPattern class in a JavaScript source",
    gates: "computed reads of the global object answer URLPattern, which links scr_urlpattern.c",
    narrower: "the name read",
    tracked: null,
    lowererFields: ["namesUrlPattern"],
  },
  {
    name: "uses-compression-streams",
    file: `${SRC}/frontend/lowering/builtins/web-streams-dyn.ts`,
    symbol: "programUsesCompressionStreams",
    source: "symbols",
    scope: "runtime-build",
    setBy:
      "an identifier naming CompressionStream or DecompressionStream that resolves to the global",
    gates:
      "the compression streams' unit links with its zlib and Brotli engines; every construction, brand test and computed global read of the two classes lowers to its runtime entry",
    narrower: "the construction or brand-test site",
    tracked: null,
    lowererFields: ["compressionStreams"],
  },
  {
    name: "dynamic-prototype-reflection",
    file: `${SRC}/frontend/lowering/lowerer.ts`,
    symbol: "reflectsDynamicPrototypes",
    source: "types",
    scope: "program",
    setBy:
      "a `.prototype` member access whose receiver's type is `any` or `unknown` in a program source",
    gates:
      "every materialized class prototype view: it holds the class's constructor, declared methods and accessors instead of only the methods the program was seen to access",
    narrower:
      "the class the dynamic constructor value denotes: the view materializes on the reflection, but lowering does not know which class a boxed constructor holds, so the switch is program-wide; a class-value tag carried to the reflection would narrow it to the classes it can reach",
    tracked: null,
    lowererFields: ["dynamicPrototypeReflectionCache"],
  },
  {
    name: "reads-node-object-value",
    file: `${SRC}/frontend/lowering/node-value-reads.ts`,
    symbol: "programReadsGlobalValue",
    source: "symbols",
    scope: "program",
    setBy: "a read of `process` or `performance` as a value in a JavaScript source",
    gates:
      "computed reads of the global object answer the object the value read answers, which the program then carries",
    narrower: "the name read",
    tracked: null,
    lowererFields: ["nodeObjectValueReads"],
  },
  {
    name: "web-stream-only-members",
    file: `${SRC}/frontend/lowering/builtins/web-streams-dyn.ts`,
    symbol: "programUsesWebStreamOnlyMembers",
    source: "types",
    scope: "program",
    setBy:
      "a JavaScript use of a ReadableStream member the fetch unit's stream lacks, or of such a member name on an untyped receiver in a program that links fetch",
    gates:
      "%main installs the web stream classes, so every fetch body stands for a web ReadableStream",
    narrower: "the stream value the member is read from",
    tracked: null,
    lowererFields: [],
  },
  {
    name: "declares-array-class",
    file: `${SRC}/frontend/lowering/builtins/array-classes.ts`,
    symbol: "programDeclaresArrayClass",
    source: "symbols",
    scope: "program",
    setBy: "a class that extends Array",
    gates: "every species-creating Array method consults the receiver's species",
    narrower: "the receiver's static type",
    tracked: null,
    lowererFields: [],
  },
  {
    name: "overrides-array-methods",
    file: `${SRC}/frontend/lowering/builtins/array-classes.ts`,
    symbol: "programOverriddenArrayMethods",
    source: "symbols",
    scope: "program",
    setBy:
      "a class that extends Array implementing a method whose name an Array prototype method also has",
    gates:
      "a call to that method on an array the checker types as a plain array tests the receiver's class and calls the class's method when the array is its instance",
    narrower: "the receiver's static type and the classes reachable at the call site",
    tracked: null,
    lowererFields: [],
  },
  {
    name: "declares-date-class",
    file: `${SRC}/frontend/lowering/builtins/date-classes.ts`,
    symbol: "programDeclaresDateClass",
    source: "symbols",
    scope: "program",
    setBy: "a class that extends Date",
    gates: "Date methods and the dynamic dispatch table account for subclass instances",
    narrower: "the receiver's static type",
    tracked: null,
    lowererFields: [],
  },
  {
    name: "names-temporal",
    file: `${SRC}/frontend/program.ts`,
    symbol: "programNamesTemporal7",
    source: "text",
    scope: "program",
    setBy: "the word `Temporal` anywhere in an implementation file's text, comments included",
    gates:
      "the ESNext temporal lib slice in the checker's library set, and one more program creation",
    narrower:
      "a library set is program-wide; the fact can be a reference to the global, decided from syntax and scopes",
    tracked: null,
    lowererFields: [],
  },
  {
    name: "socket-encoding-reachable",
    file: `${SRC}/frontend/lowering/lower-server.ts`,
    symbol: "socketEncodingReachable",
    source: "types",
    scope: "program",
    setBy: "a `setEncoding` call whose receiver is a socket or an untyped value",
    gates: "the chunk type of every socket's `data` event",
    narrower: "the socket, at run time",
    tracked: null,
    lowererFields: ["socketEncodingReachable"],
  },
  {
    name: "stdin-encoding-reachable",
    file: `${SRC}/frontend/lowering/builtins/process.ts`,
    symbol: "stdinEncodingReachable",
    source: "symbols",
    scope: "program",
    setBy:
      "a `setEncoding` call whose receiver resolves to process.stdin (spelled, imported, or a const alias)",
    gates:
      "the chunk type of every inline, unannotated process.stdin `data` listener: `Buffer | string` checked-dynamic instead of Buffer",
    narrower: "the listener's own stream, which is always the one process.stdin",
    tracked: null,
    lowererFields: ["stdinEncodingReachable"],
  },
  {
    name: "unix-listen-reachable",
    file: `${SRC}/frontend/lowering/lower-server.ts`,
    symbol: "unixListenReachable",
    source: "types",
    scope: "program",
    setBy:
      "a `.listen(path)` call with a string argument, or a `.listen(boundSocket)` adopting a net.BoundSocket, on a server or an untyped value",
    gates: "every `server.address()` checks for a socket path",
    narrower: "the server",
    tracked: null,
    lowererFields: ["unixListenReachable"],
  },
  {
    name: "patches-stdio",
    file: `${SRC}/frontend/lowering/builtins/process.ts`,
    symbol: "programPatchesStdio",
    source: "symbols",
    scope: "program",
    setBy: "an assignment to `process.stdout.write` or `process.stderr.write`",
    gates:
      "every typed stdout and stderr write goes through the patchable path, and a runtime twin",
    narrower: "none wanted: a closed-world fact about two host members",
    tracked: "designs/host-patching",
    lowererFields: ["patchesStdio"],
  },
  {
    name: "patches-hrtime",
    file: `${SRC}/frontend/lowering/builtins/process.ts`,
    symbol: "programPatchesHrtime",
    source: "symbols",
    scope: "program",
    setBy: "an assignment to or delete of `process.hrtime` or `process.hrtime.bigint`",
    gates:
      "a direct `process.hrtime.bigint()` call site lowers to the typed builtin; when set, every such site takes the dynamic call so a replacement is honoured",
    narrower: "none wanted: a closed-world fact about two host members",
    tracked: "designs/host-patching",
    lowererFields: ["patchesHrtime"],
  },
  {
    name: "reads-exit-code",
    file: `${SRC}/frontend/lowering/builtins/process.ts`,
    symbol: "programReadsExitCode",
    source: "symbols",
    scope: "program",
    setBy: "a read of `process.exitCode`",
    gates: "every write of `process.exitCode` keeps the written value for the read",
    narrower: "always track; the write is cheap",
    tracked: null,
    lowererFields: ["readsExitCode"],
  },
  {
    name: "child-additions",
    file: `${SRC}/frontend/lowering/handle-properties.ts`,
    symbol: "childAdditions",
    source: "types",
    scope: "program",
    setBy:
      "a JavaScript write or defineProperty onto a child process value, in a program whose JavaScript mentions `child_process`",
    gates:
      "reads of the written member names on every child go through the child's property box; all members when a key is computed",
    narrower: "already per member name; per child value at run time",
    tracked: "designs/handle-expandos",
    lowererFields: [],
  },
  {
    name: "handle-additions",
    file: `${SRC}/frontend/lowering/handle-properties.ts`,
    symbol: "handleAdditions",
    source: "types",
    scope: "program",
    setBy:
      "a JavaScript write, delete, definition or integrity call on a typed handle (a stream, a socket, a Map and the like), or a write through a dynamic value, a delete of a seeded own property, or an own-name walk or reflective delete with a receiver the census cannot type, in a program that builds a cipher, DiffieHellman or ECDH handle",
    gates:
      "typed handle receivers of the granted classes are boxed into their checked-dynamic value",
    narrower: "per handle class already; per value needs a table on the handle",
    tracked: "designs/handle-expandos",
    lowererFields: [],
  },
  {
    name: "handle-deletes",
    file: `${SRC}/frontend/lowering/handle-properties.ts`,
    symbol: "programDeletesHandleProperties",
    source: "types",
    scope: "program",
    setBy:
      "a delete of a property of a handle, or of a checked-dynamic value that may hold one, and any use of Reflect.deleteProperty",
    gates:
      "%main installs the handle property table, so the delete hook answers a handle's delete (and a typed handle target is boxed for it) even when the program adds no own property, and every graph walker guard is on from that install",
    narrower:
      "the deleted value at run time: a checked-dynamic value can hold a handle, so every delete of one counts",
    tracked: "designs/handle-expandos",
    lowererFields: ["handleDeletes"],
  },
  {
    name: "fetch-handle-additions",
    file: `${SRC}/frontend/lowering/handle-properties.ts`,
    symbol: "functionsUseFetch",
    source: "ir",
    scope: "program",
    setBy: "any fetch libCall in the IR (`fetch.function`, `fetch.requestNew` and the rest)",
    gates:
      "%main installs the handle property table, so a write onto a fetch Request, Response or Headers value adds an own property instead of throwing",
    narrower:
      "the written value's class, at run time; fetch values are checked-dynamic, so the census of typed handle receivers cannot see the write",
    tracked: "designs/handle-expandos",
    lowererFields: [],
  },
  {
    name: "fetch-member-additions",
    file: `${SRC}/frontend/lowering/handle-properties.ts`,
    symbol: "fetchAdditions",
    source: "syntax",
    scope: "program",
    setBy:
      "a write, delete or definition of any member name in any implementation file, and a key the walk cannot read (a computed key, a non-literal Object.assign source) which names every member",
    gates:
      "a typed `json()`, `text()`, `bytes()` or `arrayBuffer()` call on a Response keeps its native body read only when no write can name that member; otherwise the call takes the checked-dynamic dispatch, whose handle-table lookup answers the own property before the prototype method",
    narrower:
      "the written value, at run time: a fetch handle is checked-dynamic in both tiers, so no write can be attributed to one statically",
    tracked: "designs/handle-expandos",
    lowererFields: [],
  },
  {
    name: "replaceable-methods",
    file: `${SRC}/frontend/lowering/class-method-mutations.ts`,
    symbol: "collectClassMethodMutations",
    source: "types",
    scope: "program",
    setBy:
      "a write, delete or reflective definition whose key the compiler cannot name, through a receiver whose type does not bound the objects it can hold",
    gates:
      "every call of a class method first tests that its receiver has no own dynamic property and that no prototype object of its class family exists, and otherwise reads the method from the receiver's property table",
    narrower:
      "the receiver's class, for a typed receiver; an untyped receiver reaches every class whose instances are boxed, so what is left is the test on the instance at run time",
    tracked: "FOLLOWUPS 2026-11-07 (method-mutation-scope)",
    lowererFields: [],
  },
  {
    name: "reprototyped-classes",
    file: `${SRC}/frontend/lowering/class-method-mutations.ts`,
    symbol: "mayReplacePrototype",
    source: "types",
    scope: "type",
    setBy:
      "an Object.setPrototypeOf or Reflect.setPrototypeOf call whose target's type admits instances of the class; a target whose type bounds nothing (`any`, `unknown`, a type parameter) or a reference to the function that is not a call sets it for every class",
    gates:
      "method calls and instanceof on instances of those classes test at run time whether the instance's prototype was replaced (after one global test), and take the checked-dynamic call or prototype walk when it was",
    narrower:
      "the instances that reach the call, by value flow; what is left is the run-time test on the instance",
    tracked: null,
    lowererFields: [],
  },
  {
    name: "instance-defined-accessors",
    file: `${SRC}/frontend/lowering/class-method-mutations.ts`,
    symbol: "collectClassMethodMutations",
    source: "types",
    scope: "program",
    setBy:
      "an Object.defineProperty, Object.defineProperties or Reflect.defineProperty call with a literal or literal-typed key naming an accessor of the receiver's class, or one whose receiver type or key bounds nothing (`any`, `unknown`, a type parameter, a plain `string`), which marks the name for every class",
    gates:
      "reads and writes of that accessor name on class instances consult the instance's own property first (a dyn.hasOwn read, and the property bag's own descriptor before the setter) instead of calling the class getter or setter directly, as Node's [[Get]] and [[Set]] do",
    narrower:
      "the receiver's class and the definition site's value flow; a definition through an untyped receiver or an unnameable key guards every class that declares an accessor",
    tracked: null,
    lowererFields: [],
  },
  {
    name: "member-assigned",
    file: `${SRC}/frontend/lowering/lower-classes.ts`,
    symbol: "memberAssigned",
    source: "syntax",
    scope: "program",
    setBy:
      "an assignment, delete or reflective definition of a member with a method's name, on any receiver",
    gates: "the static answer for that method of every class that declares the name",
    narrower: "the receiver's class",
    tracked: null,
    lowererFields: [],
  },
  {
    name: "static-own-updates",
    file: `${SRC}/frontend/lowering/static-own-properties.ts`,
    symbol: "staticOwnUpdates",
    source: "syntax",
    scope: "type",
    setBy:
      "a `++` or `--` update of a static member written through a class name (`Sub.count++`), which JavaScript answers by creating an own property on the subclass, so the declaring class's storage no longer answers for it",
    gates:
      "a read of that field through that class or a class below it consults the own-property flag and value first, and the update stores there; every other inherited static read keeps the declaring class's global",
    narrower:
      "the class and member the update names, which the scan already resolves through the class symbol; a read that passes the class through a value (a class-typed slot, `(Sub as any)`) does not yet consult the own property",
    tracked: null,
    lowererFields: [],
  },
  {
    name: "void-method-written",
    file: `${SRC}/frontend/tsc-codes.ts`,
    symbol: "methodNameWritten",
    source: "syntax",
    scope: "program",
    setBy:
      "in any implementation file, a write or `delete` of a member with a class method's name (by property access or string key, on any receiver), a call argument that is that name, or an object literal argument with a member of that name",
    gates:
      "in an unchecked JavaScript source, a truthiness test of a call of that method, when the checker types it `void` because the method's body returns no value, keeps its SC1090 refusal instead of testing `undefined`",
    narrower:
      "the receiver's class, for a write through a typed receiver; a write through an untyped receiver can reach any class",
    tracked: null,
    lowererFields: [],
  },
  {
    name: "builtin-member-native-readers",
    file: `${SRC}/frontend/lowering/builtin-member-readers.ts`,
    symbol: "refuseUnseenBuiltinMemberWrites",
    source: "types",
    scope: "program",
    setBy:
      "a use of a built-in member that does not read it from its object (a native call, a conversion, an iteration, a decided feature test), anywhere in a program that also writes that member",
    gates:
      "the write is refused at its own site (SC1092); a program without such a use keeps the write's lowering",
    narrower:
      "the reader: a mark on the member that only its native readers test at run time, which every typed call of the member would pay for",
    tracked: "pi-decisions 2026-11-07 (replacing a built-in member)",
    lowererFields: [],
  },
  {
    name: "builtin-prototype-computed-writes",
    file: `${SRC}/frontend/lowering/builtin-member-writes.ts`,
    symbol: "builtinUnknownKeyPrototypeWrites",
    source: "syntax",
    scope: "program",
    setBy:
      "a write of a member of a built-in prototype under a key the source does not spell out (`Object.defineProperty(Map.prototype, key, …)`, `Map.prototype[key] = f`), anywhere in a program",
    gates:
      "whether a map's `values().next().value` / `keys().next().value` chain keeps its direct-storage fold or is refused (SC1090): the write can name the member the chain reads",
    narrower:
      "the key, once a computed key that resolves to a literal (a constant join) is folded; and the site, by reading the member from the map itself",
    tracked: null,
    lowererFields: ["builtinUnknownKeyPrototypeWrites"],
  },
  {
    name: "node-stream-modes",
    file: `${SRC}/frontend/lowering/lowerer.ts`,
    symbol: "requiresGeneralNodeStreams",
    source: "types",
    scope: "program",
    setBy: "one stream flow the typed stream representation cannot hold",
    gates: "the type of every stream slot, and a second lowering of the whole program",
    narrower: "no cheap rule: designs/single-pass-lowering",
    tracked: "pi-build-speed PLAN-2 D16",
    lowererFields: [],
  },
  {
    name: "whole-slot-degradation",
    file: `${SRC}/frontend/lowering/lowerer.ts`,
    symbol: "wholeSlotDegradation",
    source: "types",
    scope: "program",
    setBy: "a first lowering that ends with partially degraded slot types",
    gates: "a second lowering of the whole program with those slots checked-dynamic",
    narrower: "the slot, once slots are decided before bodies lower",
    tracked: "pi-build-speed PLAN-2 D17",
    lowererFields: [],
  },
  {
    name: "degraded-types",
    file: `${SRC}/frontend/lowering/lowerer.ts`,
    symbol: "degradedTypes",
    source: "types",
    scope: "type",
    setBy:
      "one slot whose type has no layout and whose unit is about to fail the build (localized failure's commit point): a generic call instantiated at `any[]`, for example",
    gates:
      "every later mapping of that checker type anywhere in the program takes the degraded layout (`any[]` becomes an array of checked-dynamic elements) where it had none, so sites that chose their own storage for the type now convert to that layout",
    narrower: "the slot that failed, once slot layouts are decided before bodies lower",
    tracked: "FOLLOWUPS 2026-11-07 (pi-fences-typebox); pi-build-speed PLAN-2 D17",
    lowererFields: [],
  },
  {
    name: "async-protocol-holders",
    file: `${SRC}/frontend/lowering/async-protocol-holders.ts`,
    symbol: "AsyncProtocolHolders",
    source: "types",
    scope: "type",
    setBy:
      "a value that is not a compiled async generator flowing into an AsyncIterable, AsyncIterableIterator or AsyncIterator slot, or a Node island's declarations naming one of the three",
    gates:
      "every slot of the three interfaces over that element type holds the checked-dynamic value",
    narrower: "the slot, once type mapping knows the declaration it serves",
    tracked: "FOLLOWUPS 2026-11-03; pi-decisions 2026-11-07 island-cliffs",
    lowererFields: ["ownAsyncProtocolHolders"],
  },
  {
    name: "partial-assertion-targets",
    file: `${SRC}/frontend/lowering/partial-assertions.ts`,
    symbol: "partialTargetOf",
    source: "types",
    scope: "shape",
    setBy: "a record literal asserted to a type whose required fields it does not write",
    gates: "member reads and `in` tests of those fields on every value of the asserted shape",
    narrower: "by design: the view's absent state belongs to the shape",
    tracked: "object-model S1",
    lowererFields: [],
  },
  {
    name: "boxed-union-ids",
    file: `${SRC}/backend/llvm/nullable-unions.ts`,
    symbol: "boxedUnionIds",
    source: "ir",
    scope: "type",
    setBy: "one Map key or Set element of a union type",
    gates: "that union keeps the boxed representation everywhere",
    narrower: "the container site",
    tracked: "FOLLOWUPS 2026-11-03",
    lowererFields: [],
  },
  {
    name: "function-views",
    file: `${SRC}/frontend/lowering/function-views.ts`,
    symbol: "FunctionViews",
    source: "ir",
    scope: "type",
    setBy:
      "one signature adapter that holds a function with more parameters, a rest parameter, or another parameter type, at a function type",
    gates:
      "every conversion of that function type to one with more parameters or a wider parameter type, and every boxing of it, tests whether the value is such a view and starts from the function it forwards to",
    narrower:
      "the value, at run time: an entry on the closure that takes an argument count, which needs a closure field and dynamic arguments",
    tracked: "pi-decisions DECISIONS.md 2026-11-07 (fn-slot-widening)",
    lowererFields: [],
  },
  {
    name: "record-view-targets",
    file: `${SRC}/backend/llvm/record-views.ts`,
    symbol: "planRecordViews",
    source: "ir",
    scope: "shape",
    setBy: "one checked conversion that can produce a record shape another live record covers",
    gates: "every field access of that shape tests the view mark",
    narrower: "by design: identity through views",
    tracked: "object-model S1 D1",
    lowererFields: [],
  },
  {
    name: "width-copy-observation",
    file: `${SRC}/frontend/lowering/width-copies.ts`,
    symbol: "Observations",
    source: "ir",
    scope: "type",
    setBy:
      "one write to a field or element of a record, array or class layout, one identity comparison of its values, or one value of it that reaches untyped code or the runtime",
    gates:
      "SC6001 at every conversion that copies an aliasable value into or out of that layout, and the SC1090 refusal of an aliasable record converted to a class instance; no emitted code",
    narrower:
      "the copied value's own path: a copy nothing writes, compares or lets out, whose source is not written while it lives; conversions that keep the object need no report",
    tracked: "pi-decisions DECISIONS.md 2026-11-07 (divergence-soundness); object-model S1 D1",
    lowererFields: [],
  },
  {
    name: "key-order-variants",
    file: `${SRC}/ir/ir.ts`,
    symbol: "orderVariants",
    source: "ir",
    scope: "shape",
    setBy: "object literals of one shape that write its keys in more than one order",
    gates:
      "a hidden order field on every value of the shape, and a dispatch on each key-order surface",
    narrower: "by design: the order belongs to the value",
    tracked: "FOLLOWUPS 2026-10-29 (kept-key order)",
    lowererFields: [],
  },
  {
    name: "unwind-abi-violation",
    file: `${SRC}/backend/llvm/unwind-abi.ts`,
    symbol: "unwindAbiFunctions",
    source: "ir",
    scope: "program",
    setBy: "one function whose emitted code breaks the unwind ABI's assumption",
    gates: "the whole module is emitted again",
    narrower: "the function",
    tracked: "FOLLOWUPS 2026-11-03",
    lowererFields: [],
  },
  {
    name: "js-object-model-build",
    file: `${SRC}/ir/runtime-features.ts`,
    symbol: "jsObjectModelFact",
    source: "ir",
    scope: "runtime-build",
    setBy: "any JavaScript object-model operation in the program's IR",
    gates: "eight runtime units swap to their SCR_JS_OBJECT_MODEL twins",
    narrower: "hooks an optional unit installs, instead of twin builds",
    tracked: null,
    lowererFields: [],
  },
  {
    name: "host-absent-globals",
    file: `${SRC}/ir/runtime-features.ts`,
    symbol: "hostAbsentGlobals",
    source: "ir",
    scope: "runtime-build",
    setBy: "one computed read of the global object, or one `in globalThis` test",
    gates: "the SCR_GLOBAL_HOST_ABSENT twin of the builtin lookup unit",
    narrower: "the read site",
    tracked: null,
    lowererFields: [],
  },
  {
    name: "mutable-buffers",
    file: `${SRC}/ir/runtime-features.ts`,
    symbol: "mutableBuffers",
    source: "ir",
    scope: "runtime-build",
    setBy: "one resizable, growable or detachable ArrayBuffer operation in a JavaScript source",
    gates: "the views registry is armed and every view's length is recomputed",
    narrower: "the buffer",
    tracked: "designs/t262-dc",
    lowererFields: [],
  },
  {
    name: "generic-call-array-holes",
    file: `${SRC}/frontend/lowering/runtime-optional-elements.ts`,
    symbol: "scanGenericCall",
    source: "types",
    scope: "type",
    setBy:
      "an array that can hold holes, reachable by a call of a generic function that builds arrays from generic ones",
    gates:
      "arrays of every element type that call can reach, and of its result, read as possibly holding a hole or undefined",
    narrower: "the element type of the callee's instance, where the instance builds the array",
    tracked: "FOLLOWUPS 2026-11-07 (holed-array-generics)",
    lowererFields: [],
  },
  {
    name: "generic-built-array-elements",
    file: `${SRC}/frontend/lowering/runtime-optional-elements.ts`,
    symbol: "elementsPresent",
    source: "types",
    scope: "program",
    setBy: "one array that can hold a hole or undefined, anywhere in the program",
    gates:
      "callbacks and index reads over an array with a concrete element type that generic code built from a generic array take the element or undefined",
    narrower:
      "the element type each instance gives the generic array, asked when the instance lowers, as the for-of decision is",
    tracked: "FOLLOWUPS 2026-11-07 (holed-array-generics)",
    lowererFields: [],
  },
  {
    name: "imports-node-api",
    file: `${SRC}/frontend/node-api-import.ts`,
    symbol: "programImportsNodeApi",
    source: "syntax",
    scope: "program",
    setBy: "an import of `@scriptc/node` in any source file of the program",
    gates:
      "clearTimeout, clearInterval and clearImmediate of a checked-dynamic handle also ask the Node island unit to clear an island's timer, and take such a handle in TypeScript; and in a build with `--define` the conditions the define decides are evaluated at run time, because code in Node.js can change the variable (constant-conditions.ts)",
    narrower:
      "the handle, at run time: a requireModule result and everything reached from it is untyped, so no site knows whether its value came from an island; for the conditions, the environment writes of the JavaScript the island runs, which the build does not read",
    tracked:
      "pi-decisions DECISIONS island-timers-iteration 2026-11-07; the integrity flag's two open edges 2026-11-09",
    lowererFields: ["importsNodeApi"],
  },
  {
    name: "imports-diagnostics-channel",
    file: `${SRC}/frontend/diagnostics-channel-import.ts`,
    symbol: "programImportsDiagnosticsChannel",
    source: "syntax",
    scope: "program",
    setBy: "an import or require of `diagnostics_channel` in any source file of the program",
    gates:
      "whether a global console output call publishes its arguments on the console.<member> diagnostics channels and formats a subscribed line from that array; a program without the import has no possible subscriber and keeps the plain console lowering",
    narrower:
      "the module specifier, at compile time: a require computed at run time is not followed, and such a program keeps the plain console lowering",
    tracked: null,
    lowererFields: ["importsDiagnosticsChannel"],
  },
  {
    name: "js-widened-fields",
    file: `${SRC}/frontend/lowering/lowerer.ts`,
    symbol: "jsWidenedFields",
    source: "types",
    scope: "shape",
    setBy:
      "a write of a value the checker cannot show fits the JSDoc type of a class field, in an unchecked JavaScript source",
    gates:
      "the field's storage is checked-dynamic for every instance of the class and every reader of its layout",
    narrower:
      "the write sites, where the receiver's class is known; a write the scan cannot type as a field of one class keeps the declared storage",
    tracked: null,
    lowererFields: ["jsWidenedFields"],
  },
  {
    name: "global-object-writes",
    file: `${SRC}/frontend/lowering/global-object-writes.ts`,
    symbol: "globalObjectWrites",
    source: "symbols",
    scope: "program",
    setBy:
      "a write of a property of the global object, by any spelling, in any source of the program",
    gates:
      "a call or read of a built-in through the global object answers the built-in for a member the program wrote (SC1090); in a JavaScript source, `typeof` of an undeclared name keeps its static answer only when the program never writes that name on the global object; and a declared global binding TypeScript erases (`declare var/const`, `declare global`) is read through the global object only when the program may write that name there (programMayWriteGlobalName, erasedGlobalBindingOf)",
    narrower:
      "the order of the write and the read at run time, which a census cannot know: a name the program writes anywhere is read at run time everywhere; a write through a spelling the census cannot type as the global object (an untyped binding); and a write in a source whose text contains neither `global` nor `this`, which the scan does not read",
    tracked: null,
    lowererFields: ["globalObjectWrites"],
  },
  {
    name: "inspect-tables-read",
    file: `${SRC}/frontend/lowering/inspect-tables.ts`,
    symbol: "programTouchesInspectTables",
    source: "symbols",
    scope: "program",
    setBy:
      "a read of util.inspect's function value anywhere in the program, other than as a direct call's callee, as a `.custom` member's base, or as an import binding",
    gates:
      "util.inspect, util.format, console.log and console.dir of a typed value render through the runtime, which reads inspect.defaultOptions, inspect.styles and inspect.colors per call; a program without such a read keeps the folded renderings",
    narrower:
      "the table members themselves (defaultOptions, colors, styles) and the value flow into their writes, which would need a points-to census over the program",
    tracked: null,
    lowererFields: ["inspectTablesTouched"],
  },
  {
    name: "computed-environment-write",
    file: `${SRC}/frontend/lowering/constant-conditions.ts`,
    symbol: "changesEnvironmentByComputedName",
    source: "symbols",
    scope: "program",
    setBy:
      "a write or `delete` of a member of `process.env`, or of a value held from it, through a name that is not a string literal, in any implementation file of a program built with `--define`",
    gates:
      "the conditions the define decides (`if` statements of TypeScript files, conditional expressions, the right operands of `&&` and `||`) are evaluated at run time in every natively lowered file",
    narrower:
      "the names the computed key can hold: a key whose type is a union of string literals that names no defined variable cannot change one",
    tracked: "pi-decisions DECISIONS.md 2026-11-09, the integrity flag rulings",
    lowererFields: ["computedEnvironmentWrite"],
  },
  {
    name: "stream-hook-shadows",
    file: `${SRC}/frontend/lowering/lower-stream.ts`,
    symbol: "programReadsStreamHooksDynamically",
    source: "types",
    scope: "program",
    setBy:
      "a read of one of the five underscore stream hooks on a stream-rooted or checked-dynamic receiver, by name or through a run-time key, or through a keyed or enumerating reflective probe (`Reflect.get`, `Object.keys`, `hasOwnProperty.call`, ...)",
    gates:
      "an inline stream-constructor option callback for that hook is lowered a second time as the readable hook shadow, so an `in` or a property read on the instance observes it",
    narrower:
      "the hook name and the receiver whose value the callback reaches, by escape analysis of the callback value; today any hook read anywhere in the program arms every inline option callback",
    tracked: null,
    lowererFields: ["streamHookShadowsNeeded"],
  },
  {
    name: "static-table-immutability",
    file: `${SRC}/frontend/lowering/symbol-fields.ts`,
    symbol: "computeTableImmutability",
    source: "symbols",
    scope: "program",
    setBy:
      "any write, `delete`, `Object.assign`/`defineProperty`/`set` on a value whose symbol is a class's static table property, or any use that hands the class value to code the compiler does not follow (an argument, an alias, a stored reference), anywhere in the program",
    gates:
      "whether every read of that one static table property folds to its value; a table with one such use keeps its reads as property reads",
    narrower:
      "the table property's symbol and the symbols its readers resolve to, which is what the census indexes; a reachability analysis of the class value would replace the escape list",
    tracked: null,
    lowererFields: ["staticTableFacts"],
  },
  {
    name: "cycle-var-return-widening",
    file: `${SRC}/frontend/lowering/cycle-initialization.ts`,
    symbol: "markCycleVarReturns",
    source: "symbols",
    scope: "program",
    setBy:
      "a module `var` binding in an import cycle whose early read answers undefined before its declaration runs, and every function whose return value is such a read, directly or through a call to a function already marked",
    gates:
      "the declared return type of those functions admits undefined, so a caller checks the value instead of reading it as its declared type",
    narrower:
      "the return expression's own type: a return that consumes the read (a template, `String(x)`) keeps the type of what it builds, and only functions that can run before the declaring module's body need marking at all",
    tracked: null,
    lowererFields: ["cycleVarReturnWidening"],
  },
];

/** Why a whole-program scan decides no registered fact.
 *
 *  - `fact`: it is the scan that decides the fact named in `fact`.
 *  - `closed-world`: it answers a question about one symbol, name, class or
 *    shape, and only code that touches that one thing changes.
 *  - `prefilter`: a raw-text test that only skips a syntax walk which would
 *    find nothing, because the walk's matches have to spell the text.
 *  - `discovery`: it finds the program's modules, roots, packages or order.
 *  - `inference`: it infers a type for individual bindings.
 *  - `key`: it hashes the program for a cache or a memo. */
export type ProgramScanKind =
  | "fact"
  | "closed-world"
  | "prefilter"
  | "discovery"
  | "inference"
  | "key";

export interface ProgramScan {
  /** `<file under packages/compiler/src>#<enclosing top-level declaration>`. */
  readonly site: string;
  /** How many times the declaration iterates the program's source files or
   * tests a source file's raw text. */
  readonly count: number;
  readonly kind: ProgramScanKind;
  /** The registered fact a `fact` scan decides; null otherwise. */
  readonly fact: string | null;
  readonly why: string;
}

const scan = (
  site: string,
  count: number,
  kind: ProgramScanKind,
  why: string,
  fact: string | null = null,
): ProgramScan => ({ site, count, kind, fact, why });

const decides = (site: string, count: number, fact: string): ProgramScan =>
  scan(site, count, "fact", "", fact);

export const PROGRAM_SCANS: readonly ProgramScan[] = [
  scan(
    "frontend/lowering/lower-calls.ts#membersWithReceiverReadingValues",
    1,
    "discovery",
    "every member name whose stored function values can read their call receiver (a method, a non-arrow function spelling `this`, a reference, including one assigned after construction through a property or a const-keyed element access, under a plain, literal or constant-computed key the checker can name), which decides whether a call through that field name keeps the checked union dispatch; a computed key the checker cannot name can carry any member, and keeps the checked dispatch for every name; one pass, cached per lowering pass",
  ),
  scan(
    "frontend/program.ts#voidCallResultReadDiags7",
    1,
    "discovery",
    "every program source, walked for a read of a void-typed call's result; each site the walk finds is refused by name on its own",
  ),
  scan(
    "frontend/lowering/held-constructors.ts#programHoldsConstructorValue",
    1,
    "fact",
    "",
    "held-constructor-values",
  ),
  scan(
    "frontend/cjs-getter-table.ts#cjsGetterTableOf",
    1,
    "prefilter",
    "an esbuild getter table's module has to spell `__export`; the walk behind it decides the shape from the module's syntax tree (the `__export(T, {...})` call and the kept `module.exports = T`), one module at a time",
  ),
  scan(
    "frontend/fork-target.ts#namesChildProcess",
    4,
    "discovery",
    "finds the modules a fork() can start, which become program roots",
  ),
  scan(
    "frontend/import-elision.ts#elideProgramImports",
    1,
    "discovery",
    "the imports and exports tsc drops, file by file: each file's answer comes from its own uses and the tsconfig above it, and decides that file's module edges",
  ),
  scan(
    "frontend/import-type-indexed-access.ts#importTypeIndexedAccessSources",
    2,
    "discovery",
    "the files that carry a type-position `import('spec')['name']`, each rewritten on its own for the lowering world (the file's text changes, no other file does), behind the prefilter that the file's text spells `import(`",
  ),
  scan(
    "frontend/lowering/argument-counts.ts#usedAsValue",
    1,
    "closed-world",
    "whether one function is ever read as a value",
  ),
  scan(
    "frontend/lowering/assertion-members.ts#extendAssertedRecordMembers",
    1,
    "prefilter",
    "the asserted form needs an intersection with a type literal in the file",
  ),
  scan(
    "frontend/lowering/binding-analysis.ts#usedInHeritageClause",
    1,
    "closed-world",
    "whether one symbol appears in a heritage clause",
  ),
  scan(
    "frontend/lowering/binding-analysis.ts#deadUnmappableBinding",
    1,
    "closed-world",
    "whether one binding is never read",
  ),
  decides(
    "frontend/lowering/lower-stream.ts#programReadsStreamHooksDynamically",
    1,
    "stream-hook-shadows",
  ),
  decides("frontend/lowering/builtins/process.ts#programReadsExitCode", 1, "reads-exit-code"),
  decides("frontend/lowering/builtins/process.ts#programPatchesStdio", 1, "patches-stdio"),
  decides("frontend/lowering/builtins/process.ts#programPatchesHrtime", 1, "patches-hrtime"),
  scan(
    "frontend/lowering/builtins/process.ts#programMentionsVersions",
    2,
    "prefilter",
    "a read of a process.versions entry has to spell `versions`; the typed check behind it decides",
  ),
  decides(
    "frontend/lowering/builtins/web-streams-dyn.ts#programNamesWebStreamClass",
    1,
    "names-web-stream-class",
  ),
  decides("frontend/lowering/global-values.ts#programNamesUrlPattern", 1, "names-urlpattern"),
  decides(
    "frontend/lowering/builtins/web-streams-dyn.ts#programUsesTypedWebStreams",
    1,
    "typed-web-streams",
  ),
  decides(
    "frontend/lowering/builtins/web-streams-dyn.ts#programUsesWebStreamOnlyMembers",
    1,
    "web-stream-only-members",
  ),
  decides(
    "frontend/lowering/builtins/web-streams-dyn.ts#programUsesCompressionStreams",
    1,
    "uses-compression-streams",
  ),
  decides(
    "frontend/lowering/constant-conditions.ts#changesEnvironmentByComputedName",
    1,
    "computed-environment-write",
  ),
  decides(
    "frontend/lowering/cjs-exports-object-value.ts#cjsExportsObjectModules",
    2,
    "cjs-exports-object",
  ),
  scan(
    "frontend/lowering/cjs-inline-require.ts#cjsExportEvaluations",
    1,
    "closed-world",
    "where the program requires or imports one module whose export object is an accessor",
  ),
  scan(
    "frontend/lowering/cjs-inline-require.ts#cjsRuntimeWholeExportValueWritesOf",
    1,
    "prefilter",
    "a module whose whole export is chosen at run time has to spell `module.exports`; every write it finds is decided from its target's symbol and its value's type",
  ),
  scan(
    "frontend/lowering/cjs-inline-require.ts#computeConditionalAlias",
    1,
    "prefilter",
    "a conditional alias needs a `require()` write in the file; the walk behind it decides each write from the symbol and the required tables",
  ),
  scan(
    "frontend/lowering/cjs-inline-require.ts#computeSplitRequireBinding",
    1,
    "prefilter",
    "a split require binding's own file has to spell `require`",
  ),
  scan(
    "frontend/lowering/class-dynamic-dispatch.ts#ClassDynamicDispatch",
    2,
    "closed-world",
    "whether the program can delete an error's own `stack` (a delete of a member named `stack` or of a computed key, or a use of deleteProperty): asked only for an Error subclass that declares a `stack` accessor, and only that class's `stack` read by name changes",
  ),
  scan(
    "frontend/lowering/construction-reads.ts#classHierarchyOf",
    1,
    "prefilter",
    "a file that never spells `extends` declares no derived class",
  ),
  scan(
    "frontend/lowering/cycle-initialization.ts#classLocalNames",
    1,
    "prefilter",
    "a file that never spells the class's name does not refer to it by that name",
  ),
  scan(
    "frontend/lowering/cycle-initialization.ts#classReferences",
    1,
    "closed-world",
    "references to one class of an import cycle",
  ),
  scan(
    "frontend/lowering/cycle-initialization.ts#registerCalledBindingFlag",
    1,
    "closed-world",
    "references to one storage-less binding of an import cycle: every one has to be a call",
  ),
  scan(
    "frontend/lowering/enum-objects.ts#enumObjectUsed",
    1,
    "closed-world",
    "whether one enum is ever used as a value; the text test skips files that spell none of its names",
  ),
  scan(
    "frontend/lowering/fetch-dispatcher.ts#programHasUndiciPackage",
    1,
    "closed-world",
    "whether the program contains the built-in undici package; only global fetch calls whose init can carry a dispatcher change",
  ),
  scan(
    "frontend/lowering/empty-array-places.ts#Search",
    2,
    "inference",
    "the element type of one untyped empty array literal, from the reads of its property or binding; a file that never spells the name does not read it by that name",
  ),
  scan(
    "frontend/lowering/expressions/property-access.ts#globalThisWrittenNames",
    2,
    "closed-world",
    "the names the program assigns on the global object; only reads of those names change",
  ),
  scan(
    "frontend/lowering/expressions/proxy-sources.ts#proxyTaintedAssignmentSymbols",
    1,
    "prefilter",
    "a file that writes a Proxy-tainted value spells `Proxy`; the walk behind it decides, from the file's syntax tree, which symbols a declaration, an assignment or a call fills with a Proxy identity or a revocable record, and that mark changes only those symbols' storage and the ABI of a parameter they were written to",
  ),
  decides(
    "frontend/lowering/global-object-writes.ts#globalObjectWrites",
    2,
    "global-object-writes",
  ),
  decides("frontend/lowering/handle-properties.ts#childAdditions", 2, "child-additions"),
  decides("frontend/lowering/handle-properties.ts#handleAdditions", 1, "handle-additions"),
  decides(
    "frontend/lowering/handle-properties.ts#programDeletesHandleProperties",
    1,
    "handle-deletes",
  ),
  decides("frontend/lowering/handle-properties.ts#fetchAdditions", 1, "fetch-member-additions"),
  scan(
    "frontend/lowering/handle-properties.ts#programHasJsSource",
    1,
    "prefilter",
    "only JavaScript adds properties to handles, so a program without a JavaScript file skips the census",
  ),
  scan(
    "frontend/lowering/inert-reads.ts#bindingNeverWritten",
    1,
    "closed-world",
    "whether one global binding is written after its declaration; it decides only whether a call that builds a class in an argument may read that name ahead of the class's statics",
  ),
  scan(
    "frontend/lowering/inert-reads.ts#propertyMayBeWritten",
    1,
    "closed-world",
    "whether one property of one receiver's type may be written, by name, by a computed key or through reflection; it decides only whether a call that builds a class in an argument may read that property ahead of the class's statics",
  ),
  scan(
    "frontend/lowering/js-collection-types.ts#inferProgram",
    1,
    "inference",
    "element types of individual untyped collections in JavaScript",
  ),
  scan(
    "frontend/lowering/json-require.ts#collectJsonRequires",
    1,
    "prefilter",
    "a require of a JSON file spells `.json`",
  ),
  scan(
    "frontend/lowering/lower-classes.ts#collectVirtualJsMethods",
    1,
    "prefilter",
    "only JavaScript declares a method a class overrides, so a program without a JavaScript file skips the override census",
  ),
  decides("frontend/lowering/lower-classes.ts#memberAssigned", 2, "member-assigned"),
  scan(
    "frontend/lowering/lower-classes.ts#localSubclassesOf",
    1,
    "closed-world",
    "the subclasses of one class; the text test skips files without `extends`",
  ),
  scan(
    "frontend/lowering/lower-classes.ts#definedThroughReflection",
    1,
    "closed-world",
    "whether one class's members are defined by reflection in its own file",
  ),
  scan(
    "frontend/lowering/lower-event-emitter.ts#emitterEvents",
    1,
    "closed-world",
    "the listener signatures of one event name of one emitter class",
  ),
  scan(
    "frontend/lowering/lower-modules.ts#appendEntryModules",
    1,
    "discovery",
    "the modules the entry reaches, in order",
  ),
  decides(
    "frontend/lowering/lower-server.ts#socketEncodingReachable",
    2,
    "socket-encoding-reachable",
  ),
  decides("frontend/lowering/lower-server.ts#unixListenReachable", 2, "unix-listen-reachable"),
  decides(
    "frontend/lowering/builtins/process.ts#stdinEncodingReachable",
    2,
    "stdin-encoding-reachable",
  ),
  scan(
    "frontend/lowering/lower-shared-modules.ts#sharedModulePlans",
    1,
    "prefilter",
    "a module that never names requireModule starts no island root",
  ),
  scan(
    "frontend/lowering/lower-stdlib.ts#requestInitPropMutatedSymbols",
    1,
    "closed-world",
    "whether one options object is mutated after its literal",
  ),
  scan(
    "frontend/lowering/lower-stream.ts#propMutatedSymbols",
    1,
    "closed-world",
    "whether one options object is mutated after its literal",
  ),
  scan(
    "frontend/lowering/lowerer.ts#Lowerer",
    5,
    "prefilter",
    "analyzeDateJsonResults spells `toJSON` and analyzeJsonStringifyBindings spells `stringify`; each decides the result types of individual bindings, and unitObservation (SCRIPTC_UNITS=observe, report-only) lists the implementation files to attribute them to compilation units; isNativeProxyTargetSymbol walks the sources once for the bindings a `new Proxy(binding, ...)` uses as its target, which decides that binding's checked-dynamic storage (the Proxy's own property table); writtenBindings walks the sources once for every binding the program assigns, which decides for each JSON replacer call site whether the replacer is treated as a property list or left open",
  ),
  scan(
    "frontend/lowering/native-ffi.ts#validateFfiImports",
    1,
    "discovery",
    "the declarations that carry a configured binding's name",
  ),
  scan(
    "frontend/lowering/native-ffi.ts#programDeclaresOrdinaryName",
    1,
    "discovery",
    "whether the program implements a manifest name as an ordinary declaration",
  ),
  scan(
    "frontend/lowering/open-enumerations.ts#analyzeOpenEnumerations",
    2,
    "prefilter",
    "an enumeration of an open spread value spells `...` and `Object.entries` or `Object.values`; the result types the bindings that take its values",
  ),
  decides(
    "frontend/lowering/partial-assertions.ts#partialTargetOf",
    1,
    "partial-assertion-targets",
  ),
  decides("frontend/lowering/inspect-tables.ts#census", 1, "inspect-tables-read"),
  decides("frontend/lowering/member-call-receivers.ts#takeCensus", 1, "member-call-receivers"),
  decides("frontend/lowering/primitive-wrappers.ts#programCreatesWrappers", 1, "creates-wrappers"),
  scan(
    "frontend/lowering/symbol-fields.ts#tablePropertyWritten",
    2,
    "closed-world",
    "whether one property of one export table is written",
  ),
  decides("frontend/lowering/symbol-fields.ts#tableFacts", 1, "static-table-immutability"),
  decides(
    "frontend/lowering/cycle-initialization.ts#markCycleVarReturns",
    1,
    "cycle-var-return-widening",
  ),
  decides(
    "frontend/lowering/thenables.ts#programMayDefineThenables",
    2,
    "thenables-may-be-defined",
  ),
  scan(
    "frontend/lowering/unit-reuse.ts#UnitReuse",
    1,
    "key",
    "a digest of the files a reused unit does not own",
  ),
  decides("frontend/node-api-import.ts#programImportsNodeApi", 1, "imports-node-api"),
  decides(
    "frontend/diagnostics-channel-import.ts#programImportsDiagnosticsChannel",
    1,
    "imports-diagnostics-channel",
  ),
  scan(
    "frontend/diagnostics-channel-import.ts#sourceImportsDiagnosticsChannel",
    1,
    "prefilter",
    "a file whose text never spells `diagnostics_channel` cannot name the module in a static import, export or require, so the walk skips it",
  ),
  scan(
    "frontend/pipeline.ts#addDynamicImportGraph",
    1,
    "prefilter",
    "a dynamic import spells `import`",
  ),
  scan(
    "frontend/pipeline.ts#detectAutoPackages",
    3,
    "discovery",
    "the packages the program requires and the ones a literal import() names; the text tests skip files without `require` or `import`",
  ),
  scan("frontend/pipeline.ts#scanDroppedPackages", 1, "discovery", "the packages a load dropped"),
  scan(
    "frontend/pipeline.ts#loadFrontend",
    2,
    "discovery",
    "the entry contract's files and the source texts of the library identity",
  ),
  scan(
    "frontend/program.ts#createRequireProgramRoots7",
    1,
    "discovery",
    "program roots named by createRequire calls",
  ),
  scan(
    "frontend/lowering/cycle-initialization.ts#earlyHeritageReferences",
    1,
    "closed-world",
    "the `extends` clauses that read a class of an import cycle before its declaration, each of which carries the class's initialization check at its own statement",
  ),
  scan(
    "frontend/program.ts#boundedDynamicImportRoots7",
    1,
    "discovery",
    "program roots named only by a bounded dynamic import()",
  ),
  scan(
    "frontend/program.ts#entryPackageProgramRoots7",
    2,
    "discovery",
    "program roots of the entry package, including each JSX file's automatic runtime module",
  ),
  scan(
    "frontend/program.ts#declarationTwinRoots7",
    1,
    "discovery",
    "program roots for the runtime implementation of each project declaration the program holds (a `.d.ts` beside the JavaScript it describes)",
  ),
  scan(
    "frontend/program.ts#cjsStarReexportSources",
    2,
    "discovery",
    "the files whose `export *` re-exports a CommonJS module, which the lowering rewrites with the Node lexer's names; the text test picks a helper binding the file does not already spell",
  ),
  decides("frontend/program.ts#programNamesTemporal7", 2, "names-temporal"),
  scan(
    "frontend/program.ts#programNamesWebStreams7",
    2,
    "prefilter",
    "whether any program source names a web stream global; the declaration joins only when no declaration file of the program declares the global (programDeclaresWebStreamGlobals7)",
  ),
  scan(
    "frontend/program.ts#lowerProgramJsx7",
    1,
    "discovery",
    "the files that hold JSX, each lowered on its own",
  ),
  scan(
    "frontend/program.ts#loadProgram7",
    3,
    "discovery",
    "fork and worker targets, which become program roots; and, file by file from the tsconfig above each, the files that compile class fields in the constructor and the legacy decorators refused by name",
  ),
  scan(
    "frontend/program.ts#declBoundaryUserFiles",
    5,
    "discovery",
    "the user files of a declaration-typed boundary",
  ),
  scan(
    "frontend/program.ts#splitRequireBindings7",
    1,
    "prefilter",
    "a split require binding's file has to spell `require`",
  ),
  scan(
    "frontend/program.ts#exportedCreateRequireUseReason7",
    1,
    "closed-world",
    "the importers of one exported createRequire loader",
  ),
  scan(
    "frontend/program.ts#exportedMemberCallIsExact7",
    1,
    "closed-world",
    "the module a require-bound member call names, whose publish timing decides the call's exact cycle answer",
  ),
  scan("frontend/program.ts#registerWorkspaceEdges", 1, "discovery", "workspace package edges"),
  scan(
    "frontend/program.ts#preflightStructure7",
    7,
    "discovery",
    "the module graph, the evaluation order and the dynamic imports it covers",
  ),
  decides("frontend/tsc-codes.ts#methodNameWritten", 2, "void-method-written"),
  scan(
    "frontend/shape-inference/analyze.ts#Analyzer",
    1,
    "inference",
    "shapes of individual untyped JavaScript objects",
  ),
  scan(
    "frontend/shape-inference/index.ts#readMemoFor",
    1,
    "key",
    "the memo key of the shape overlay",
  ),
  scan(
    "frontend/shape-inference/index.ts#programTextKey",
    1,
    "key",
    "the memo key of the shape overlay",
  ),
  scan(
    "wasm/discover.ts#Discovery",
    4,
    "discovery",
    "the packages that mention WebAssembly, for the wasm report",
  ),
];

/** The Lowerer fields that cache a registered fact on first use. They are
 * computed again when asked, so a unit's record need not carry them: each
 * is listed in Lowerer.unjournaled. */
export function programFactLowererFields(): string[] {
  return PROGRAM_FACTS.flatMap((fact) => [...fact.lowererFields]);
}
