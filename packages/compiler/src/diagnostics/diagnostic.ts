/* Diagnostics live in ONE registry, and every code is claimed by its row in
 * codes.ts (DIAGNOSTIC_CODES). Message strings are never inlined
 * at rejection sites — every "not supported yet" the compiler can produce is
 * enumerable here, which is the seed of the future coverage report
 * ("N constructs prevented static compilation, grouped by code").
 *
 * Code bands:
 *   SC0xxx  preflight gates: TypeScript errors passed through (SC0001),
 *            project-config incompatibilities (SC0002), malformed imported
 *            JSON modules (SC0003), upstream tsgo checker panics surfaced
 *            as source-anchored diagnostics (SC0004), and the ECMAScript
 *            early errors the checker does not model: a duplicated or
 *            `var`-colliding lexical declaration in a block or switch
 *            statement list (SC0005/SC0006), a declaration where the
 *            grammar admits only a Statement (SC0007), an ImportCall
 *            argument list the grammar does not allow (SC0008), a private
 *            name with no declaring enclosing class (SC0009), an
 *            assignment target that is not a variable or a property access
 *            (SC0010), `await` used as an identifier where the grammar
 *            makes it an operator (SC0011), `arguments` in a class field
 *            initializer or static block (SC0012), a script-top-level
 *            `using` declaration (SC0013), assignment to `eval` or
 *            `arguments` in strict code (SC0014), and a catch parameter
 *            the catch block redeclares (SC0015)
 *   SC1xxx  supported-TypeScript-not-yet: valid TS outside the current subset
 *   SC2xxx  scriptc type rules (types we cannot compile yet)
 *   SC3xxx  backend/target coverage: the program is valid, but the selected
 *            alternate backend or execution target does not include it
 *            (SC3001 — LLVM IR tier refusal; SC3002 — target/capability
 *            refusal; SC3003 — helper installation/version failure; SC3004
 *            — helper code-generation failure; SC3010–SC3014, reserved for
 *            the serialized IR input format — malformed envelope or schema,
 *            unsupported version/capability, semantic validation failure,
 *            runtime-ABI mismatch, and privileged construct refusal)
 *   SC4xxx  library-mode/profile refusals (the library-emission mode): profile
 *            malformed (SC4001), export unresolved (SC4002), unmappable
 *            signature (SC4003), async/generator export (SC4004), the
 *            async_free graph requirement (SC4005), generic export
 *            signatures (SC4007; SC4006 is retired),
 *            contract-sidecar projection (SC4009), multi-site type
 *            declarations feeding a tabled type (SC4010), conditional/
 *            mapped types producing a tabled type (SC4011), the
 *            inbound-bytes host-contract runtime trap (SC4012 — a
 *            structured trap-teaching code, not a refusal), the
 *            runtime detected-trap family SC4013–SC4019 (RUNTIME codes
 *            like SC4012, classified by the library trap funnel —
 *            LIB_RUNTIME_TRAP_CODES below), and npm packages a library
 *            graph imports that fail the npm-static eligibility bar
 *            (SC4020 — static-or-refuse; eligible packages compile
 *            statically instead), the ask-5 determinism fence
 *            denial (SC4008 — a profile-fenced manifest surface reached
 *            by the compiled library module graph), and the ask-4
 *            integer-boundary refusals — one code per failed obligation,
 *            the catch-all-split convention (distinct user stories get
 *            distinct codes): representability (SC4021 — the literal's
 *            source spelling does not round-trip f64), wholeness
 *            (SC4022 — may-be-NaN or may-be-fractional at a declared
 *            i64/u64 slot), and range (SC4023 — the proven interval does
 *            not fit ±(2^53 − 1), or is negative at a u64 slot), the
 *            host-callback surface (SC4024 — a signature-only ambient
 *            function reference the profile's callbacks section cannot
 *            serve), the unregistered-callback runtime trap (SC4025 — a
 *            structured trap-teaching code in the funnel-classified family,
 *            not a refusal), and callback-time library re-entry (SC4026 —
 *            the distinct detected trap for an attempted ABI entry while a
 *            host callback handler is active)
 *   SC5xxx  native FFI: malformed manifests (SC5001), a configured
 *            binding that is not an ambient function declaration
 *            (SC5002), and a TypeScript signature that does not match its
 *            declared native ABI classes (SC5003), native toolchain
 *            failures while applying a valid profile (SC5004), and a
 *            binding the program does not declare, which is a warning
 *            (SC5005)
 *   SC6xxx  divergences: the program compiles, but the native binary can
 *            behave differently from Node at this site — WARNINGS, never
 *            build failures (coverage --fail-on=divergences opts in):
 *            width copies written or compared through (SC6001), object key
 *            order that differs from insertion order where the program
 *            observes it (SC6002), localeCompare over text the built-in
 *            collation does not cover (SC6003), a call feeding an instance
 *            to a cast to an unrelated class (SC6004), a value a Node island
 *            made converted to a native type, which is a copy, or stored
 *            untyped where the compiler no longer follows it (SC6007), an
 *            import the build keeps although tsc's output drops it (SC6008),
 *            a record type whose objects create their keys in orders the
 *            compiler does not follow per object (SC6014);
 *            SC6005 (Date strings
 *            outside the native parser's grammar) is retired — the runtime
 *            parses date strings with V8's grammar. SC61xx are performance
 *            notes, also warnings (coverage --fail-on=dynamic opts in):
 *            likely-hot functions that use untyped values (SC6101,
 *            diagnostics/dynamic-tier.ts), package files whose projected
 *            declaration types were dropped (SC6102), and shape inference's
 *            overlay report: what it typed and how many inferred facts the
 *            build checks (SC6103, frontend/shape-inference), and InlineArray
 *            fields that keep ordinary arrays (SC6105, contracts/check.ts)
 *            SC62xx are failures the program has under Node too, also
 *            warnings: Node refuses the program before any module runs, and
 *            the compiled program reproduces that refusal (SC6201)
 *   SC7xxx  contract types (@scriptc/types): a NoThrow, Int32, Immutable,
 *            Acyclic or ProgramLifetime contract that does not hold or
 *            cannot be checked (SC7001–SC7009, contracts/check.ts)
 *   SC8xxx  Node islands: packages and modules outside the native subset
 *            that run (or, in report-only mode, would run) in a Node
 *            island — unknown project configuration (SC8004), a package
 *            required to be native (SC8003) or every island refused
 *            (SC8002) while outside the native subset, and the R2
 *            object-model constructs in user JavaScript (SC8101–SC8105,
 *            behind --strict-user-js); programs that call into Node.js
 *            where the build finds no usable libnode pack (SC8005), or
 *            a Node island as a native worker's entry, or a value a
 *            worker-only module cannot pass to an island (SC8012), or
 *            cannot collect the modules a call loads (SC8006); and type
 *            patches from `scriptc.typePatches` that did not apply as
 *            written (SC8030–SC8033, warnings)
 *   SC9xxx  internal compiler errors (still source-anchored)
 */
import type { SrcLoc } from "../ir/ir.js";
import type { DynamicTierEntry, DynamicTierPackageCount } from "./dynamic-tier.js";
import type { NodeIslandPackageMark, NodeIslandPathMark } from "../node-islands/policy.js";
import type { DiagnosticCode } from "./codes.js";

/* Internal prioritization buckets. NEVER rendered to users — user-facing
 * output says only what is and isn't supported (plus hints); scheduling is
 * maintainer business. Used to order blockers in the coverage report. */
export type Milestone = "M1" | "M2" | "M3" | "M4" | "M5" | "later";

export interface ScrDiagnostic {
  code: DiagnosticCode;
  message: string;
  loc: SrcLoc;
  /** Set when the diagnostic's severity differs from what its code implies:
   * strict mode promotes a performance or divergence finding to an error. */
  severity?: "error" | "warning";
  /** SC6101 only: the entries and package counts behind the aggregate
   * message, so strict mode can drop the functions a line allows. */
  dynamicTier?: { entries: DynamicTierEntry[]; packages: DynamicTierPackageCount[] };
  milestone?: Milestone;
  hint?: string;
  /** Embedder-authored guidance riding a refusal (the ask-5 teaching
   * surface): rendered as its own visibly-attributed trailing line, so the
   * tool's message and hint stay the tool's and the profile's text is
   * recognizably the profile's. Only library-mode refusals carry one —
   * the text always arrives prefixed `from the '<profile name>' profile:`. */
  note?: string;
  /** SC0001 only: the TypeScript error comes from scriptc's own type world
   * (its fixed library set, the bundled Node fallback types, or globals it
   * does not declare) rather than from the project's own configuration —
   * the error may not reproduce under the project's tsc. Machine-readable
   * output reports these under the "environment" category. */
  typeWorld?: boolean;
  /** Why the construct is outside the native subset, as a Node island
   * reason id (node-islands/rules.ts), at the refusal sites whose code
   * alone does not say it (a computed require(), a native addon, `with`).
   * Report-only: never part of the rendered message. */
  reason?: string;
  /** Runtime fences only: the fenced site is in a module's top-level code
   * (outside every function body), so it runs, and throws, when the module
   * evaluates. Island selection treats such a fence like one that needs the
   * runtime (scope-B NI-4). */
  moduleInit?: true;
  /** A runtime fence in a module's top-level code, outside every function
   * and class member body: it throws when the module initializes, which is
   * program startup for a module the entry imports. */
  startup?: true;
  /** Localized failure, report-only (stage L0): set where a type with no
   * static lowering poisoned a slot (Lowerer.badType and the dyn class
   * field policy). Never part of the rendered message. */
  typeFailure?: TypeFailure;
  /** Localized failure, report-only: the declaration this diagnostic
   * rejected, as a failure-group key. Set when a reference flushes a
   * deferred declaration's diagnostics, and on the diagnostics of a
   * declaration statement whose bindings were blocked. */
  rejects?: string;
  /** Report-only: the diagnostic was made after the statement being lowered
   * met a value or a type that holds a primitive constructor by the
   * constructor's own function type, or before the program wrote its first
   * constructor value (lowering/held-constructors.ts). It means something
   * only for a program that holds a constructor. Never part of the rendered
   * message. */
  heldConstructor?: true;
  /** Localized failure, report-only: the failure groups (rejected
   * declarations, blocked statements) that the statement committing this
   * diagnostic used. A cascade clears when every one of them would
   * degrade instead of failing. */
  cause?: readonly string[];
  /** The spans a source shadow inserted into the lines of this diagnostic's
   * code frame (frontend/js-void-initializers.ts), each as its offset in the
   * text `loc` points into and its length. `loc` keeps its offsets; the
   * renderer reports the column and shows the lines without the spans, as
   * the file is written. */
  inserted?: readonly (readonly [start: number, length: number])[];
}

/** Where a type failure sits (localized-failure design §3.6): a
 * declaration slot, a member of a declared type, or an expression's own
 * type. */
export type TypeFailureSlot =
  | "field"
  | "param"
  | "return"
  | "local"
  | "global"
  | "loop"
  | "member"
  | "expression";

/** Which badType branch (or policy fence) refused the type. */
export type TypeFailureFamily =
  | "node-types"
  | "fetch-ambient"
  | "enum-object"
  | "stdlib-index"
  | "index-signature"
  | "package"
  | "generic-signature"
  | "overloads"
  | "intersection"
  | "component"
  | "stdlib-nominal"
  | "thenable"
  | "record-member"
  | "unsupported"
  | "dyn-field-policy";

/** A type failure's structured payload: what the commit points of the
 * localized-failure design inspect (PoisonError.failure carries the same
 * object). `degradable` is the §3.7 classification: a checked-dynamic slot
 * would keep the program's meaning. */
export interface TypeFailure {
  slot: TypeFailureSlot;
  /** The slot's name (`_customTools`, `listAll`, `x`), or the expression
   * text for expression slots. */
  name: string;
  declaredType: string;
  family: TypeFailureFamily;
  degradable: boolean;
}

/** SC3002–SC3004 — native-helper target, installation, and execution
 * failures. These are ordinary build diagnostics: a missing optional package
 * or malformed LLVM input must never surface as an internal compiler error. */

/** What each native-helper diagnostic says when its site supplied no reason:
 * the code alone would not tell a user which stage failed. */
const NATIVE_CODEGEN_FALLBACK: Record<"SC3002" | "SC3003" | "SC3004", string> = {
  SC3002: "the native target was refused without a stated reason",
  SC3003: "the native helper installation or version check failed without a stated reason",
  SC3004: "the native helper code generation failed without a stated reason",
};
export function nativeCodegenDiag(
  code: "SC3002" | "SC3003" | "SC3004",
  message: string,
  file: string,
  hint?: string,
): ScrDiagnostic {
  const shown =
    hint ??
    (code === "SC3003"
      ? "reinstall scriptc with optional dependencies enabled for this host"
      : undefined);
  return {
    code,
    message: message.trim() === "" ? NATIVE_CODEGEN_FALLBACK[code] : message,
    loc: { file, start: 0, end: 0 },
    ...(shown !== undefined ? { hint: shown } : {}),
  };
}

/** SC8005 — the program calls into Node.js (@scriptc/node), and the build
 * found no usable libnode pack to record into the binary. `hint` names what
 * reached into Node and how to install this host's pack
 * (node-islands/libnode.ts); the default is the pack-less self-build route. */
export function nodeIslandNodeDiag(message: string, file: string, hint?: string): ScrDiagnostic {
  return {
    code: "SC8005",
    message,
    loc: { file, start: 0, end: 0 },
    hint:
      hint ??
      "point SCRIPTC_LIBNODE or --libnode at a libnode pack (packages/libnode-common/build-pack.mjs assembles one) for Node.js >=24.13.1",
  };
}

/** SC8006 — a Node island call whose modules the build cannot collect into
 * the executable: a computed specifier, or a module of the program that
 * loads others through computed specifiers. */
export function nodeIslandModuleDiag(message: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC8006",
    message,
    loc,
    hint: "name the module with a string literal (a relative path or a package name); the build ships the modules it can see with the executable",
  };
}

/** SC8006 — a program module that runs in a Node island names a data file
 * by a path where there is none while a file of that name is in its
 * directory: the build ships data files by their exact path only. */
export function nodeIslandDataFileDiag(message: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC8006",
    message,
    loc,
    hint: "name the data file by its path relative to the module that reads it; the build ships a Node island module's data files by their exact path",
  };
}

/* ── SC6xxx: divergences from Node (warnings) ─────────────────────────── */

/** SC6010 — code generation from strings (`new Function`, `Function(...)`,
 * `eval` with a non-literal) inside an npm package. A compiled program
 * cannot compile code at run time, so the site throws the catchable EvalError
 * Node raises under --disallow-code-generation-from-strings. The package
 * still compiles natively (it is not a Node island); this warning names the
 * package, file and line so a program that reaches the site knows. */
export function packageCodeGenerationDiag(
  pkg: string,
  file: string,
  line: number,
  loc: SrcLoc,
): ScrDiagnostic {
  const at = `${file.split("\\").join("/")}:${line}`;
  return {
    code: "SC6010",
    severity: "warning",
    message: `code generation from strings in npm package '${pkg}' (${at}) throws EvalError at run time in the compiled program; Node compiles it there. Rerun Node with --disallow-code-generation-from-strings to match`,
    loc,
    hint: "keep the generated-code path out of the program's reachable paths, or move it to project code the compiler refuses at build time",
  };
}

/** SC6008 — tsc drops an import whose only uses it resolves at compile time
 * (const enum members, which it inlines; an import alias of the binding
 * that is used only in types), so its output never loads the module. The
 * native program keeps the import: the module is loaded. */
export function inlinedImportKeptDiag(specifier: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC6008",
    message: `tsc drops this import, because it resolves every use of it at compile time (const enum members, or an import alias used only in types), so its build never loads ${specifier}; the compiled program keeps the import and loads the module`,
    loc,
    hint: "for a const enum, set \"isolatedModules\": true in the project tsconfig (tsc then keeps the import too); otherwise import the types with 'import type'",
  };
}

/** SC6201 — Node refuses the program before any module runs (a module that
 * does not resolve, a named import the target module does not export), and
 * the compiled program fails the same way. The build succeeds: the program
 * is what was written. The warning says so before the binary does. */
export function startupFailureDiag(
  className: string,
  message: string,
  loc: SrcLoc,
  hint?: string,
): ScrDiagnostic {
  const name = className.startsWith("%") ? className.slice(1) : className;
  return {
    code: "SC6201",
    message: `this program cannot start: Node refuses it before any module runs, and the compiled program fails the same way (${name}: ${message.split("\n")[0]})`,
    loc,
    ...(hint === undefined ? {} : { hint }),
  };
}

/** SC6001 — a conversion copies an object something else can still reach
 * (a record into a record type with other properties, an array into an
 * array of another element layout, a tuple into an array, a record into a
 * class instance), and the program observes one of the two layouts in a way
 * that tells the copy from the object: under Node there is one object, so a
 * write through either name is visible through the other and `===` is true.
 * `what` names the copied object when it is a member of the converted value
 * (a field, an element) rather than the value itself. */
export function widthCopyDivergenceDiag(
  conversion: { from: string; to: string; member: boolean },
  observed: { how: "write" | "identity" | "untyped"; what: string; where: string },
  loc: SrcLoc,
): ScrDiagnostic {
  const subject = conversion.member
    ? `this conversion copies the '${conversion.from}' inside the value into a '${conversion.to}'`
    : `converting this '${conversion.from}' to '${conversion.to}' copies it`;
  const effect =
    observed.how === "write"
      ? `the program writes ${observed.what} (${observed.where}), and such a write reaches only one of the two objects`
      : observed.how === "identity"
        ? `the program compares ${observed.what} by identity (${observed.where}), and the copy is never the object it was made from`
        : `${observed.what} (${observed.where}), where a write or an identity comparison tells the copy from the object it was made from`;
  return {
    code: "SC6001",
    message: `${subject} (a conversion to another layout builds a new object), while under Node both names refer to one object: ${effect}`,
    loc,
    hint: `keep the value at its own type ('${conversion.from}') where it is passed or stored, or copy it explicitly (a spread, 'structuredClone') so that Node copies it too`,
  };
}

/** SC6001, the wording for a copy that is not made — `rows[at] ?? wide` or
 * `rows[at] || wide`: an element or key read whose type holds no undefined
 * and can be absent at run time all the same, defaulted to a value of a
 * wider type that reaches the read's type only as a copy. Under Node the
 * result is then the default itself. The compiled program answers the left
 * side as it is where it is present and stops with a TypeError where it is
 * absent, instead of answering a copy. */
export function absentDefaultStopDiag(from: string, to: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC6001",
    message: `the left side of this default can be absent at run time although its type '${to}' holds no undefined, and the default has the wider type '${from}', which reaches the left side's type only as a copy (a conversion to another layout builds a new object), while under Node the result is the default itself: where the left side is absent the program stops here with a TypeError instead of answering a copy`,
    loc,
    hint: `give both sides one type: declare the left side's elements as '${from}', or give the default the type '${to}'`,
  };
}

/** SC6012 — a JavaScript statement that does not compile (a deferred
 * refusal) sits in the `try` block of a `try`/`catch` of the same function.
 * It throws when it runs, so the program's `catch` clause runs, also where
 * the statement would have completed under Node (where Node throws there
 * too, a missing module behind a guarded require, the two agree). The
 * program handles the throw itself, so the binary does not report the site
 * on stderr as it does for other deferred refusals; this warning is where
 * the site is named. */
export function guardedDeferredFenceDiag(
  code: string,
  refusal: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC6012",
    message: `this statement does not compile (${code}: ${refusal}) and sits inside its own try block: when it runs it throws and the catch clause runs, also where the statement would have completed under Node, so the program's output can differ from Node's from there on. The binary prints nothing about it when it runs`,
    loc,
    hint: "rewrite the statement so that it compiles, or accept the catch path; SCRIPTC_DEFERRED_REPORT=all in the program's environment makes the binary name each such site on stderr the first time it throws",
  };
}

/** SC6015 — a TypeScript statement that compiles to a throw: its refusal is
 * deferred to run time (`new` through a held built-in constructor, a member
 * read on a held `createRequire` loader), or it hands a function value to an
 * operation the runtime refuses for every function (`%o`,
 * `Object.getPrototypeOf`). A TypeScript construct that does not compile is
 * a build error; where the statement's refusal waits for the statement to
 * run instead, so that a program which never reaches it builds and runs as
 * under Node, this warning is where the build names it. (A JavaScript
 * source has SC6012 and the report at run time.) */
export function deferredRefusalDiag(refusal: string, loc: SrcLoc, hint: string): ScrDiagnostic {
  return {
    code: "SC6015",
    message: `this statement throws when it runs (${refusal}), where it would have completed under Node; a program that never reaches it runs as it does under Node`,
    loc,
    hint,
  };
}

/** SC6015 — a statement of a generic instance that takes one record out of
 * a binding whose slot holds several. The checker types the binding by the
 * type parameter's constraint and narrowed nothing, so a value of each of the
 * other layouts reaches the statement, and the statement has no form that
 * takes them: it throws the TypeError of a value its type does not name. It
 * completes for a value of the named layout, so the build names the
 * statement instead of refusing the program. */
export function strandedInstanceArmDiag(
  target: string,
  others: number,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC6015",
    message: `this statement throws when it runs with a value of another layout (this generic instance's binding holds ${others} other ${others === 1 ? "layout" : "layouts"} beside '${target}', and the statement takes the value as '${target}'), where it would have completed under Node; a program that never reaches it with such a value runs as it does under Node`,
    loc,
    hint: "give the values one layout by declaring each with the binding's type (`const item: Item = …`), or read the members from the variable of a `for…of` loop (`item.member`), which keeps every layout",
  };
}

/** SC6016 — a double assertion (`value as unknown as T`) whose target is a
 * layout type the source's static type cannot have: the checker relates the
 * two only through `unknown`, Node erases both assertions and the value
 * flows on as it is, and the compiled program checks it when the cast runs,
 * throwing the TypeError of a value that does not fit. The build names the
 * cast before run time; the check itself stays (erasing it is not
 * representable at a typed slot). */
export function castThroughUnknownDiag(
  cast: string,
  source: string,
  from: string,
  to: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC6016",
    message: `'${cast}' asserts '${source}' (of type '${from}') to '${to}' through 'unknown': Node erases both assertions and the value flows on as it is, while the compiled program still has to produce a '${to}' from it and throws a TypeError when the value has another layout`,
    loc,
    hint: `narrow '${source}' to a value that can be checked against '${to}' (a type guard or a schema check), or convert it explicitly; an assertion through 'unknown' is still checked at run time`,
  };
}

/** SC2018 — `null` or `undefined` asserted through `unknown` or `any` to a
 * type whose slot cannot hold it (`model: null as unknown as Model`, a
 * placeholder the program assigns before its first read). Node erases both
 * assertions and keeps the unit until a use fails on it; a compiled slot of
 * a class, record or array type has no null or undefined to store, so the
 * build refuses the cast by name instead of throwing where the value is
 * stored. */
export function unitPlaceholderDiag(
  cast: string,
  unit: "null" | "undefined",
  to: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC2018",
    message: `'${cast}' puts ${unit} in a '${to}' slot, which cannot hold ${unit} in a compiled program: Node erases both assertions and keeps ${unit} until a use fails on it`,
    loc,
    hint: `type the slot as '${to} | ${unit}' and read it with a non-null assertion (\`slot!\`), or create the value where the slot is declared; a class field declared '${to}' with a definite assignment assertion (\`field!: ${to}\`) can also be assigned later`,
  };
}

/** SC6013 — a statement writes a member that the program added to the
 * library Promise type (`Promise<T> & { status?: ... }`, an interface that
 * extends Promise). Node adds the member to the promise object. A compiled
 * promise holds no members of its own, so the write throws a TypeError when
 * it runs on a promise the program made; a promise a Node island handed
 * over keeps its members. The program builds either way. */
export function promiseMemberWriteDivergenceDiag(
  member: string,
  type: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC6013",
    message: `writing '${member}' on a promise (declared '${type}'): a compiled promise holds no members of its own, so this statement throws a TypeError when it runs on a promise the program made, while Node adds the member to the promise object`,
    loc,
    hint: "keep the state beside the promise: a wrapper record such as { promise, status, value, reason }, or a WeakMap keyed by the promise",
  };
}

/** SC6011 — a module that worker threads run loads a Node island module.
 * Under Node a worker thread has an instance of its own of every module it
 * loads; a compiled program has one Node island, on the main thread, and a
 * worker's island operations are answered there, so the module is the one
 * instance the main thread and every worker share. Whatever the module
 * keeps between calls (a counter, a cache, a registered listener, a
 * configured default) is therefore shared, where under Node it is not. */
export function nodeIslandWorkerInstanceDiag(module: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC6011",
    message: `worker threads run this module, and it loads the Node island module '${module}': the program has one instance of that module for all its threads, while under Node each worker thread has its own, so what the module keeps between calls (a counter, a cache, a registered listener) is shared with the main thread and the other workers`,
    loc,
    hint: "nothing differs when the module keeps no state between calls; otherwise use it from one thread only, or pass the state in and out of each call",
  };
}

/** SC6011, second subject — a module the program shares with its Node
 * island (island code imports it too, scope-B NI-6) that worker threads
 * also run. The island has one instance of everything it imports, the main
 * thread's, whichever thread calls it; a worker thread's own code runs that
 * thread's instance of the module. Under Node a worker has one instance for
 * both, so a value the worker's code writes there is the one its island
 * code reads. */
export function sharedModuleWorkerInstanceDiag(module: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC6011",
    message: `worker threads run the module '${module}', and Node island code imports it too: island code uses the main thread's instance of the module whichever thread called it, while a worker thread's own code uses that thread's instance; under Node each worker thread has one instance for both, so what the module keeps (an exported binding, a registry, a counter) differs between a worker's own code and the island code it calls`,
    loc,
    hint: "nothing differs when the module keeps no state between calls; otherwise use the module from the main thread only, or pass the state through the island call's arguments and result",
  };
}

/** SC6002 — an object literal whose written key order differs from the
 * order its declared type compiles to, for a type the program observes
 * (JSON.stringify, Object.keys/values/entries, for-in, console output). */
export function keyOrderDivergenceDiag(
  typeText: string,
  nodeOrder: string,
  nativeOrder: string,
  detail: "reordered" | "added-later",
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC6002",
    message:
      detail === "reordered"
        ? `this object's keys enumerate as '${nativeOrder}' natively (the declaration order of '${typeText}') but as '${nodeOrder}' under Node (insertion order), and the program observes the order (JSON.stringify, Object.keys, for-in or console output)`
        : `a property this object leaves out is assigned later: under Node its keys then enumerate as '${nodeOrder}' (insertion order), natively as '${nativeOrder}' (the declaration order of '${typeText}'), and the program observes the order`,
    loc,
    hint:
      detail === "reordered"
        ? `write the properties in the declaration order of '${typeText}' (or reorder the declaration to match how objects are built)`
        : `initialize the property in the literal (for example with undefined), or declare it after the properties the literal sets`,
  };
}

/** How a record type's values come to create their keys in an order the
 * key-order pass cannot follow (key-order-witness.ts). */
export type KeyOrderUntracedCause = "spread" | "copy" | "writes" | "orders" | "clone" | "assign";

/** SC6014 — a record type the program observes the key order of, whose
 * values create their keys in an order scriptc does not follow: every value
 * of the type then enumerates in the one order named here, where Node lists
 * each object's keys in the order that object created them. It judges the
 * type, not the path one value takes (SC6002 names an object literal whose
 * order differs on the path it is written on), so the objects a program
 * builds can still agree with Node. Reported once per type, at a
 * construction that the order depends on; the type is named by its keys. */
export function keyOrderUntracedDiag(
  nativeOrder: string,
  cause: KeyOrderUntracedCause,
  loc: SrcLoc,
): ScrDiagnostic {
  const observed =
    "the program observes the key order of this type (JSON.stringify, Object.keys, for-in, console output or a value passed to untyped code)";
  const hint =
    "create every property in one object literal, in the order wanted (set a property that comes later to undefined), or do not rely on the key order of these objects";
  if (cause === "assign")
    return {
      code: "SC6014",
      message: `Object.assign here adds more than one optional property to its target, in the order the type stores them rather than the order its source created them in, so the target's keys ('${nativeOrder}' natively) can enumerate in another order than under Node, and ${observed}`,
      loc,
      hint,
    };
  let how: string;
  switch (cause) {
    case "spread":
      how = "an object spread here copies keys from a value whose key order is not known";
      break;
    case "copy":
      how = "a copy here takes its keys from a value whose key order is not known";
      break;
    case "writes":
      how =
        "assignments here (or Object.assign) add optional properties to an existing object in an order that depends on the path the program takes";
      break;
    case "orders":
      how =
        "the program creates them in more than one order (object literals, spreads, or assignments that add an optional property an object lacks)";
      break;
    case "clone":
      how = "a copy here takes its keys from a value converted at run time";
      break;
  }
  return {
    code: "SC6014",
    message: `objects of this type enumerate their keys as '${nativeOrder}' natively, but ${how}; under Node each object lists its keys in the order it created them, and ${observed}`,
    loc,
    hint,
  };
}

/** SC6003 — one-argument localeCompare over text outside the root-locale
 * collation table the runtime carries: those characters compare by code
 * point natively, where Node applies full ICU collation. */
export function localeCompareDivergenceDiag(text: string, loc: SrcLoc): ScrDiagnostic {
  const shown = text.length > 24 ? `${text.slice(0, 21)}...` : text;
  return {
    code: "SC6003",
    message: `localeCompare over '${shown}' compares characters outside the built-in collation (Latin letters, digits, punctuation and symbols) by code point natively, while Node applies ICU's full collation`,
    loc,
    hint: "results agree with Node for Latin-script text; for other scripts compare explicitly (for example by code point with < and >) so both runtimes agree",
  };
}

/** SC6004 — a call passes an instance of one class where the callee casts
 * that parameter to an unrelated class: Node reads the members
 * structurally, while scriptc checks class casts at runtime and throws a
 * TypeError when the cast executes. */
export function unrelatedClassCastDivergenceDiag(
  source: string,
  target: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC6004",
    message: `this '${source}' reaches a cast to the unrelated class '${target}' in the callee: natively the checked cast throws a TypeError when it executes, while Node reads the members structurally`,
    loc,
    hint: `narrow with 'instanceof ${target}' before casting, or cast to a base class or interface both classes share`,
  };
}

/** SC6004, second subject — a value typed by an interface that extends
 * Error meets a slot typed by an Error class. Such a value is an error
 * object or a plain object that has the members; the conversion to the
 * class is checked at runtime and throws a TypeError for the plain object,
 * while Node reads its members structurally. */
export function errorInterfaceToClassDivergenceDiag(
  source: string,
  target: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC6004",
    message: `this '${source}' is converted to the class '${target}': natively the checked conversion throws a TypeError when the value is a plain object and not an error, while Node reads the members structurally`,
    loc,
    hint: `type the receiving slot as '${source}', or build the value with 'new Error(...)'`,
  };
}

/** Where a value a Node island made is converted to a native type (SC6007). */
export type IslandValueCopySite = "assertion" | "binding" | "parameter" | "members";

/** SC6007 — an object or array a Node island made is converted to a native
 * array or record type where the compiler sees the conversion: an assertion
 * (`value as T`), a typed binding of an `any` value, a typed parameter of a
 * callback the island calls, or the keys and values of an island `Map` or
 * `Set` whose declared member type is a native array or record. The checked
 * conversion reads the members through the island's object and builds a
 * native value from them. Under
 * Node there is one object, so the island's later changes show through every
 * name, the program's writes reach the island, and `===` holds; the copy has
 * none of the three, and it holds only the members the target type declares.
 * A target that stays checked-dynamic (`unknown`, a record of `unknown`
 * members, a type the island declares, a record type of the program that
 * became a view of the island's object where the program gave the value
 * that type: class-protocols.ts, markIslandSites) keeps the island's object
 * and is not reported, and neither is a copy the program writes itself
 * (`structuredClone(value) as T`). */
export function islandValueCopyDivergenceDiag(
  targetType: string,
  site: IslandValueCopySite,
  loc: SrcLoc,
): ScrDiagnostic {
  const how: Record<IslandValueCopySite, string> = {
    assertion: `asserting a value a Node island made as '${targetType}'`,
    binding: `storing a value a Node island made in a '${targetType}' binding`,
    parameter: `a Node island calling this callback with an object of its own for the '${targetType}' parameter`,
    members: `reading a key or a value of this '${targetType}', when a Node island made it,`,
  };
  return {
    code: "SC6007",
    message: `${how[site]} copies it into a native value (the checked conversion reads the declared members through the island's object): under Node it is the island's own object, so the island's later changes are visible through it, writes made through it reach the island, and it is '===' to the island's object; the copy has none of the three`,
    loc,
    hint: "declare the type in the island package's declarations, which keeps the island's object as a live view, or write the copy where it happens ('structuredClone(value) as T') so that Node copies too",
  };
}

/** SC6007 — an untyped value a Node island made is stored where the
 * compiler no longer follows it (a member, an element, a reassigned binding,
 * a container). Where it is read back and given a record type the program's
 * own source declares (an assertion, a typed slot), the checked conversion
 * copies the island's object into a native record: writes through the copy
 * and its identity are not the island's, where Node keeps one object. A type
 * a declaration file declares stays a view there (class-protocols.ts,
 * markUnplacedConversions). */
export function islandValueUntrackedDivergenceDiag(loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC6007",
    message:
      "this untyped value from a Node island is stored where the compiler no longer follows it: natively, giving it a record type of the program's own source after it is read back copies the island's object, so writes through that copy and its identity are not the island's, while Node keeps one object",
    loc,
    hint: "assert its type where the island hands it over ('value as T') so it stays a view of the island's object, or copy it there with 'structuredClone(value)'",
  };
}

/* ── SC8xxx: Node island policy ───────────────────────────────────────── */

/** SC8004 — an unknown key or value in `scriptc.packages` or
 * `scriptc.nodeIslands`. */
export function projectConfigDiag(
  path: string,
  detail: string,
  hint: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC8004",
    message: `package.json '${path}' ${detail}`,
    loc,
    hint,
  };
}

/** SC8011 — a native class extends a class owned by a Node island. Native
 * subclasses of island classes are scope-B milestone NI-5b. */
export function nativeSubclassOfIslandDiag(loc: SrcLoc, detail?: string): ScrDiagnostic {
  return {
    code: "SC8011",
    message:
      detail === undefined
        ? "a native class cannot extend a class owned by a Node island yet (native subclasses of island classes)"
        : `a native class extending a class owned by a Node island cannot have ${detail} yet`,
    loc,
    hint: "keep the subclass in Node: move it into the island module, or mark its module as a Node island; a registry shim of the package also lifts this",
  };
}

/** SC8012 — a native worker's entry module is itself a Node island, so the
 * native program has no compiled module for the worker thread to run. Island
 * *operations* from a worker thread are routed to the island's thread, but a
 * worker whose entry IS the island has nothing native to start, and the
 * island module's own semantics (sloppy-only constructs, for example) are
 * not implemented by compiled code — so the build refuses it by name. */
export function nodeIslandWorkerThreadDiag(loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC8012",
    message:
      "the Worker's entry module runs in a Node island, so a native worker thread cannot run it",
    loc,
    hint: "give the worker an entry the build compiles natively: island modules run only in Node, and a worker thread runs the compiled program",
  };
}

/** SC8012 — a module that only worker threads run passes a Node island a
 * value a worker thread cannot pass: a function the island would call back,
 * bytes, a promise, or a symbol. The island belongs to the main thread and
 * such a value to the worker's heap, so the runtime refuses the crossing by name
 * (ERR_SCRIPTC_ISLAND_WORKER_VALUE); where the module and the value's type
 * already say so, the build does. `kind` names the value. */
export function nodeIslandWorkerValueDiag(loc: SrcLoc, kind: string): ScrDiagnostic {
  return {
    code: "SC8012",
    message: `this module runs on worker threads only, and a worker thread cannot pass ${kind} to a Node island`,
    loc,
    hint: "the island belongs to the main thread and this value to the worker's heap: pass what the island can copy (strings, numbers, plain objects and arrays of those) or island values, or make the call on the main thread",
  };
}

/** SC8006 — the entry module patches a builtin module's CommonJS object.
 * The entry always stays native (a whole-file island is a different
 * feature), so the patch cannot run: it belongs in a module of its own,
 * which then runs in a Node island. */
export function nodeIslandEntryPatchDiag(
  file: string,
  member: string,
  module: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC8006",
    message: `the entry module patches '${member}' on the CommonJS ${module} object; move the patch into a module of its own, which then runs in a Node island`,
    loc,
    hint: `the entry module ${file} stays native; only a separate module runs in Node`,
  };
}

/** SC8006 — a user TypeScript module patches a builtin module's CommonJS
 * object but uses syntax Node cannot run with type stripping only. */
export function nodeIslandStripDiag(file: string, construct: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC8006",
    message: `'${file}' patches a builtin module's CommonJS object, but Node cannot strip its types: ${construct}`,
    loc,
    hint: "Node runs TypeScript by erasing types: avoid enums, namespaces, constructor parameter properties, decorators, JSX, import =/export =, extensionless relative imports and value imports and exports of types; a separate .js module can hold this patch",
  };
}

/** How a mark reads in a message: the flag, or the project setting. */
function islandMarkOf(source: "cli" | "config"): string {
  return source === "cli" ? "--node-island" : "scriptc.nodeIslands.modules";
}

/** SC8006 — the entry module is marked to run in a Node island. The entry
 * always stays native (a whole-file island is a different feature), so the
 * mark would be accepted and ignored: the build refuses it instead. */
export function nodeIslandEntryMarkDiag(
  file: string,
  source: "cli" | "config",
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC8006",
    message: `${islandMarkOf(source)} marks the entry module to run in a Node island, and the entry module stays native`,
    loc,
    hint: `move the code that needs Node into a module of its own and mark that module; the entry module ${file} is the program the build compiles`,
  };
}

/** SC8006 — a user TypeScript module is marked to run in a Node island but
 * uses syntax Node cannot run with type stripping only. */
export function nodeIslandMarkStripDiag(
  file: string,
  source: "cli" | "config",
  construct: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC8006",
    message: `${islandMarkOf(source)} marks '${file}' to run in a Node island, but Node cannot strip its types: ${construct}`,
    loc,
    hint: "Node runs TypeScript by erasing types: avoid enums, namespaces, constructor parameter properties, decorators, JSX, import =/export =, extensionless relative imports and value imports and exports of types; a .js module can run in a Node island as it is",
  };
}

/** The package a path under node_modules belongs to (the last
 * `node_modules` segment, scope-aware), or null outside node_modules. */
function packageOfNodeModulesPath(path: string): string | null {
  const parts = path.replaceAll("\\", "/").split("/");
  const at = parts.lastIndexOf("node_modules");
  const first = at < 0 ? undefined : parts[at + 1];
  if (first === undefined || first === "" || first.includes("*")) return null;
  if (!first.startsWith("@")) return first;
  const second = parts[at + 2];
  return second === undefined || second === "" || second.includes("*")
    ? null
    : `${first}/${second}`;
}

/** SC8006 — a `--node-island` value read as a path or glob matches no
 * module of the program: the build would run nothing in Node for it. The
 * message says how the value was read, and the hint how to write the other
 * reading. */
export function nodeIslandUnmatchedMarkDiag(mark: NodeIslandPathMark, loc: SrcLoc): ScrDiagnostic {
  const read =
    mark.why === "glob"
      ? `read as the glob ${mark.pattern}, because a value with '*' is a glob over the program's own modules`
      : mark.why === "explicit"
        ? `read as the path ${mark.pattern}, because a value that starts with '.' or '/' is a path`
        : mark.why === "node-modules"
          ? `read as the path ${mark.pattern}, because no package is named node_modules`
          : `read as the path ${mark.pattern}, because that file exists and the entry module resolves no package of that name`;
  const pkg = packageOfNodeModulesPath(mark.pattern);
  const hint =
    pkg !== null
      ? `a path or glob marks the program's own modules; code under node_modules runs in a Node island by package: to mark the package write --node-island=${pkg}`
      : mark.why === "file"
        ? `a path marks one of the program's own modules, and the program loads no module from this file; while the file exists, a package of the same name is marked in package.json ("scriptc": { "packages": { "<name>": "node" } })`
        : "a path or glob marks the program's own modules, resolved from the working directory; to mark a package write its name as the program imports it (--node-island=<package>)";
  return {
    code: "SC8006",
    message: `--node-island=${mark.value} names no module of this program: ${read}`,
    loc,
    hint,
  };
}

/** SC8006 — `--node-island` names a package the build runs nothing of in
 * Node: scriptc compiles the package from its own implementation (`shim`),
 * the package is a Node builtin under another name (`builtin`), `--native`
 * names the same package (`native`), or the program loads no module of it
 * from node_modules (`absent`: not imported, imported for its types only, or
 * a workspace package compiled from source, which is the program's own
 * code). The `absent` message says how the value was read, and the hint how
 * to write the other reading. */
export function nodeIslandUnmatchedPackageDiag(
  mark: NodeIslandPackageMark,
  why: "shim" | "builtin" | "native" | "absent",
  loc: SrcLoc,
): ScrDiagnostic {
  const { value, name } = mark;
  const read =
    mark.why === "installed"
      ? `read as the package '${name}', because the entry module resolves a package of that name, which wins over the file ${mark.file}`
      : `read as the package '${name}', because no file ${mark.file} exists`;
  const message =
    why === "shim"
      ? `--node-island=${value} cannot run '${name}' in a Node island: scriptc compiles this package from its own implementation, not from the installed one`
      : why === "builtin"
        ? `--node-island=${value} cannot run '${name}' in a Node island: at its installed version the package is a Node builtin module, which the program reaches directly`
        : why === "native"
          ? `--node-island=${value} and --native=${name} contradict each other`
          : `--node-island=${value} names no package this program loads from node_modules: ${read}`;
  return {
    code: "SC8006",
    message,
    loc,
    hint:
      why === "absent"
        ? `a package runs in a Node island when the program imports a module of it; a workspace package compiled from source is the program's own code, so mark its modules by path; a path starts with ./ (--node-island=./${value})`
        : why === "native"
          ? "drop one of the two flags: a package compiles natively or runs in a Node island"
          : "drop the flag: this package has no island form",
  };
}

/** SC8006 — the entry module reads a builtin module member that an island
 * module patches. The entry always stays native, so it cannot join the
 * island set: Node would show this read the patch, the native build cannot.
 * ES module bindings of builtins never see the patch (in Node either), so
 * the named import is the exact spelling. */
export function nodeIslandEntryReadDiag(
  file: string,
  member: string,
  module: string,
  patchFile: string,
  loc: SrcLoc,
): ScrDiagnostic {
  const dot = member.indexOf(".");
  const property = dot < 0 ? member : member.slice(dot + 1);
  return {
    code: "SC8006",
    message: `the entry module reads '${member}' through the CommonJS ${module} object, which island module ${patchFile} patches; the entry stays native, so it cannot join the island set and would not see the patch`,
    loc,
    hint: `use \`import { ${property} } from "node:${module}"\` (ES module bindings never see the patch, in Node either), or move this read into a module of its own, which then runs in a Node island (the entry module ${file} stays native)`,
  };
}

/** SC8006 — a user TypeScript module reads a member that an island module
 * patches, but uses syntax Node cannot run with type stripping only, so the
 * module cannot join the island set. */
export function nodeIslandReaderStripDiag(
  file: string,
  member: string,
  patchFile: string,
  construct: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC8006",
    message: `'${file}' reads '${member}', which island module ${patchFile} patches, but Node cannot strip its types: ${construct}`,
    loc,
    hint: "Node runs TypeScript by erasing types: avoid enums, namespaces, constructor parameter properties, decorators, JSX, import =/export =, extensionless relative imports and value imports and exports of types; a separate .js module can hold this read",
  };
}

/** SC8020 — native code reads a name that only an island module's sloppy
 * implicit-global write creates: the global lives on Node's global object,
 * which the native build does not have. */
export function nodeIslandImplicitGlobalReadDiag(
  name: string,
  writerFile: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC8020",
    message: `'${name}' is created as an implicit global by ${writerFile}, which runs in a Node island; the native build has no global object, so this read cannot see it. Declare '${name}' in this module, or move the code that reads it into ${writerFile}.`,
    loc,
    hint: "a declared binding holds the same value in both tiers",
  };
}

/** SC8020 — a stateful module the program compiles is duplicated across
 * the Node island boundary (an explicit "duplicate", or a form NI-6 cannot
 * share yet): each side has its own state. */
export function sharedModuleDuplicatedDiag(
  module: string,
  why: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC8020",
    message: `module '${module}' is duplicated across the Node island boundary although it is stateful: ${why}; the program and its islands each see their own copy`,
    loc,
    hint: 'remove "share": "duplicate" from its scriptc.packages entry to share one instance',
  };
}

/** SC8022 — island code extends a class of a module the program compiles.
 * A native instance cannot take an island subclass's overrides, so the
 * module is not owned by the program: a package runs in Node for both
 * sides (the build retries with it as a Node island); a program module is
 * refused. */
export function sharedClassExtendedDiag(
  pkg: string | null,
  file: string,
  base: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC8022",
    message:
      pkg !== null
        ? `package '${pkg}' is shared with a Node island that extends its class '${base}': it runs in Node for both sides`
        : `module '${file}' cannot be shared with a Node island that extends its class '${base}' (island subclasses of native classes)`,
    loc,
    hint: "move the subclass into the program, or mark the module as a Node island",
  };
}

/** SC8002 — Node islands are off (or limited to marked islands) and an
 * npm package is outside the native subset. */
export function nodeIslandsOffDiag(pkg: string, why: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC8002",
    message: `npm package '${pkg}' is outside the native subset (${why}) and Node islands are off`,
    loc,
    hint: `allow Node islands (--node-islands=auto), mark it with --node-island=${pkg}, or replace the dependency`,
  };
}

/** SC8002 — a user module is marked to run in a Node island while
 * Node islands are off. */
export function nodeIslandsOffModuleDiag(
  file: string,
  source: "config" | "cli",
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC8002",
    message: `user module '${file}' is marked to run in Node (${source === "cli" ? "--node-island" : "scriptc.nodeIslands.modules"}) and Node islands are off`,
    loc,
    hint: "allow Node islands (--node-islands=auto or explicit), or remove the marking",
  };
}

/** SC8001 — a package runs in a Node island (a note, once per island in
 * the build output). */
export function nodeIslandNoteDiag(
  pkg: string,
  version: string | null,
  klass: string,
  reason: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC8001",
    message: `package '${version === null ? pkg : `${pkg}@${version}`}' runs in a Node island: ${klass}: ${reason}`,
    loc,
    hint: "it runs in Node.js loaded into the program on first use; --node-islands=off makes this an error",
  };
}

/** SC8001 — a program module runs in a Node island (a note, once per island
 * module in the build output; DESIGN.md note 1 §3.2). */
export function nodeIslandModuleNoteDiag(
  file: string,
  klass: string,
  reason: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC8001",
    message: `module '${file}' runs in a Node island: ${klass}: ${reason}`,
    loc,
    hint: "sloppy-mode code Node runs; --node-islands=off compiles this module natively instead",
  };
}

/** SC8010 — a value crosses an island boundary in a way NI-4 cannot keep
 * exact yet (callbacks, native objects, remote promises). */
export function nodeIslandBoundaryDiag(what: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC8010",
    message: `${what} cannot cross into or out of a Node island yet`,
    loc,
    hint: "pass primitives, strings, island objects or fresh object and array literals of those; callbacks, native objects and promises cross from NI-5 on",
  };
}

/** SC8010 — a value a Node island made (a function it exports, an object of
 * a type it declares) sits where the program needs a native value of that
 * type, and the type has no native form. The package's implementation is
 * not missing: it runs in the island, and the value is a handle. */
export function nodeIslandNativeUseDiag(
  what: string,
  loc: SrcLoc,
  callable: boolean,
): ScrDiagnostic {
  return {
    code: "SC8010",
    message: `${what} is used here as a native value, which a Node island's value of this type cannot become yet`,
    loc,
    hint: callable
      ? "call it from a function of the program, such as `(a, b) => f(a, b)`, or give the slot a function type the program declares"
      : "use the value through the island (read its members, call its methods, pass it back), or declare the slot `unknown`",
  };
}

/** SC8010 — an array that holds generators in a program that can hand a
 * value to a Node island. A generator that crosses the boundary is not the
 * same value on the other side yet, so the checked-dynamic array such a
 * slot becomes in a program without an island would find, compare and hand
 * back another generator than Node does. */
export function nodeIslandGeneratorArrayDiag(type: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC8010",
    message: `values of type '${type}' (an array that holds generators) are not supported in a program that runs a Node island yet`,
    loc,
    hint: "a generator does not keep its identity across the island boundary yet; the same array compiles in a program that runs no Node island",
  };
}

/** SC8023 — the build that ran fenced packages as Node islands failed, so
 * the program was built natively with those runtime fences (each throws
 * when reached). A warning on the native build, with the island build's
 * first error. */
export function nodeIslandRetryFailedDiag(
  packages: readonly string[],
  first: ScrDiagnostic,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC8023",
    message: `running ${packages.map((p) => `'${p}'`).join(", ")} in Node islands failed to compile (${first.code} at ${first.loc.file}:${first.loc.start}: ${first.message}); built natively instead, where their runtime fences throw when reached`,
    loc,
    hint: "fix the island build's error, or mark the packages with --node-island=<pkg> to see every error",
  };
}

/** SC8030–SC8033 — a type patch (`scriptc.typePatches`) that did not
 * apply as written: no range covers the installed copy (SC8030), its
 * selector matches nothing (SC8031), the declaration already has the type
 * (SC8032), or the selector is ambiguous or not patchable (SC8033).
 * Warnings: the build goes on with the declarations it has. */
export function typePatchDiag(
  code: "SC8030" | "SC8031" | "SC8032" | "SC8033",
  message: string,
  hint: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return { code, message, loc, hint };
}

/** True for the type patch warnings (SC8030–SC8033). */
export function isTypePatchCode(code: string): boolean {
  return /^SC803[0-3]$/.test(code);
}

/** SC8003 — a package marked "native" is outside the native subset. */
export function nativePackageDiag(pkg: string, why: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC8003",
    message: `npm package '${pkg}' is marked native but is outside the native subset: ${why}`,
    loc,
    hint: `remove the "native" marking to let it run in a Node island, or replace the construct the reason names`,
  };
}

/** SC8101–SC8105 — an R2 object-model construct in the program's own
 * JavaScript (R2.1 constructor functions … R2.5 builtin patching). */
export function userJsObjectModelDiag(
  code: "SC8101" | "SC8102" | "SC8103" | "SC8104" | "SC8105",
  construct: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code,
    message: `${construct} needs a mutable JavaScript object model, which native code does not have`,
    loc,
    hint: "rewrite it as a class or typed object, or mark this module as a Node island in scriptc.nodeIslands.modules",
  };
}

/* ── SC5xxx: native FFI ───────────────────────────────────────────────── */

/** SC5001 — the outbound native-FFI manifest is malformed or unreadable. */
export function ffiProfileDiag(detail: string, profilePath: string): ScrDiagnostic {
  return {
    code: "SC5001",
    message: `FFI manifest invalid: ${detail}`,
    loc: { file: profilePath, start: 0, end: 0 },
  };
}

/** SC5002 — a manifest binding must resolve to a signature-only ambient
 * function. A function with a body is ordinary scriptc code and must not
 * turn into a native call because its name happened to match. */
export function ffiBindingDiag(name: string, detail: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC5002",
    message: `FFI binding '${name}' cannot be resolved: ${detail}`,
    loc,
    hint:
      `declare it as a signature-only ambient function, for example ` +
      `'declare function ${name}(...): ...'; scriptc only replaces direct calls of that exact binding`,
  };
}

/** SC5005 — a manifest binding the program does not declare. A shared
 * manifest can list the bindings of several programs (a package's
 * `ffi.json` beside its declarations), so a program that declares none of
 * one entry's names is not broken: the binding is simply not linked into
 * it. The build says so and goes on. */
export function ffiUnusedBindingDiag(name: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC5005",
    severity: "warning",
    message: `FFI manifest binding '${name}' is not declared in this program, so it is not bound`,
    loc,
    hint:
      `declare it as a signature-only ambient function to bind it, or keep the entry in a shared ` +
      `manifest for the programs that do; the build goes on`,
  };
}

/** SC5003 — the ambient TypeScript signature and manifest ABI disagree. */
export function ffiSignatureDiag(name: string, detail: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC5003",
    message: `FFI binding '${name}' has an incompatible signature: ${detail}`,
    loc,
    hint:
      "FFI parameter classes: f64/u8/u32/i32 (TypeScript number), bool, string, and bytes " +
      "(Uint8Array/Buffer); format 2 also accepts call-scoped callback descriptors with explicit context slots; " +
      "format 3 callback parameters additionally accept cstring/string (TypeScript string) and bytes (Uint8Array); " +
      "format 4 adds retained callback descriptors and explicit release references; " +
      "return classes: f64/u8/u32/i32, bool, and void",
  };
}

/** SC5004 — the compiler driver could not build/link a valid outbound FFI
 * profile. This is source-facing because missing symbols, incompatible
 * archives, and unavailable system libraries are profile inputs rather than
 * compiler crashes. */
export function ffiNativeBuildDiag(detail: string, profilePath: string): ScrDiagnostic {
  return {
    code: "SC5004",
    message: `FFI native build failed: ${detail}`,
    loc: { file: profilePath, start: 0, end: 0 },
    hint:
      "check that every native symbol and system library exists, archive/object ordering is correct, " +
      "and each input matches the selected target",
  };
}

interface UnsupportedEntry {
  feature: string;
  milestone: Milestone;
  hint?: string;
}

export const UNSUPPORTED: Record<string, UnsupportedEntry> = {
  SC1010: {
    feature: "package imports",
    milestone: "M4",
    hint:
      "relative imports (./file, ../dir/file), package.json-mediated project " +
      "imports (#alias via the imports field, self-name references via " +
      "exports), statically compiled npm packages, " +
      "and the built-in fs, fs/promises, path, os, url, crypto, zlib, " +
      "child_process, net, http, tls, https, http2, dgram, dns, dns/promises, util, " +
      "util/types, string_decoder, querystring, readline, events, stream, " +
      "stream/promises, stream/consumers, stream/web, buffer, assert, assert/strict, worker_threads, " +
      "cluster, tty, async_hooks, timers, timers/promises, " +
      "diagnostics_channel, perf_hooks, module, v8, and console modules (bare or " +
      "node:-prefixed) and node:test (node:-prefixed only, like in Node) " +
      "are supported",
  },
  // SC1011 (exports) shipped via export modifiers — retired, do not reuse.
  // Default exports/imports SHIPPED (expression, function/class declaration
  // — named and anonymous — `export { x as default }`, default re-exports,
  // and the CJS default interop). SC1012's remaining uses are the residual
  // edges, each named at its site: default imports of builtin modules
  // without a default surface, default-exporting a MUTABLE binding (Node
  // snapshots; not modeled), named imports from JSON modules, and the
  // require()-of-JSON forms.
  SC1012: {
    feature: "default exports/imports",
    milestone: "later",
    hint: 'use named exports: export function f() {} / import { f } from "./m"',
  },
  // Namespace imports of USER modules shipped (`import * as ns from
  // "./m"` and `export * as ns from "./m"`: ns.member resolves statically
  // to the exporter's own registrations). SC1013's remaining uses name
  // their edges: the ns OBJECT as a first-class value, namespace imports
  // of JSON/CommonJS modules, runtime import = require(...) forms, and
  // require() in an ES module.
  SC1013: { feature: "namespace imports (* as ns)", milestone: "later" },
  SC1014: {
    feature: "re-exports and export lists",
    milestone: "later",
    hint: "export declarations directly: export function f() {}",
  },
  SC1015: { feature: "dynamic import()", milestone: "M4" },
  // ES-module cycles are ADMITTED and evaluate in Node's order: module
  // bodies run depth-first, function declarations are callable from the
  // start, and let/const bindings that can be read before their
  // declaration carry an initialization check (Node's TDZ ReferenceError).
  // SC1016 remains for the shapes without an exact representation —
  // top-level await, default-export expressions, namespace imports or
  // re-exports of cycle members, var bindings reachable before their
  // declaration ran (classes carry an initialization check like the
  // let/const bindings they behave as), a mixed ES-module/CommonJS
  // cluster that a require() edge does not turn into Node's
  // ERR_REQUIRE_CYCLE_MODULE, and top-level code that reaches another
  // member of a require cycle only through a call or an escaping value.
  // The message names the offending construct.
  SC1016: {
    feature: "circular imports",
    milestone: "later",
    hint: "ES-module cycles of let/const/function/class bindings compile as-is; rewrite the named construct (a named import instead of a namespace, a const instead of a default-export expression or var) or break the named edge",
  },
  // Class DECLARATIONS shipped; SC1020's remaining use is class expressions.
  SC1020: { feature: "class expressions", milestone: "later" },
  // SC1021 (arrow functions/closures) and SC1022 (nested function
  // declarations) shipped — codes retired, do not reuse.
  // SC1023 (object literals) shipped as records — code retired, do not
  // reuse. (Spread, computed keys, getters/setters and `this` in
  // object-literal methods remain rejected via SC1090.)
  // SC1024 (arrays) shipped — code retired, do not reuse.
  // `var` declarations shipped (function-scope hoisting, redeclaration
  // merge, the shared-binding loop capture semantics). SC1030's remaining
  // uses are the var edges with no honest lowering — each names its shape
  // and remedy inline (a reference above the declaration that can run
  // before its first store, where Node's `undefined` is unrepresentable;
  // `var` loop bindings in `for await`).
  SC1030: {
    feature: "var declarations",
    milestone: "later",
  },
  SC1031: { feature: "destructuring", milestone: "M2" },
  // SC1032 (multiple declarations in one statement) shipped — code retired,
  // do not reuse. (Multi-declaration for-loop initializers remain rejected
  // via SC1090.)
  // SC1033 (let without an initializer) shipped — code retired, do not
  // reuse.
  SC1040: {
    feature: "loose equality (== and !=)",
    milestone: "M4",
    hint: "primitive and primitive-union coercions plus the x == null / x != null idiom compile statically; object-to-primitive comparisons can execute valueOf/toString — convert the object explicitly first",
  },
  // SC1041 (bitwise operators, ToInt32 semantics) shipped — code retired,
  // do not reuse.
  SC1042: {
    feature: "logical operators on mixed operand types",
    milestone: "later",
    hint: "a left operand the checker proves truthy or falsy compiles (the pair answers the operand JS picks); a result with no representable type — a `never` operand or an unmappable union — still stops here",
  },
  SC1043: { feature: "comparing non-number, non-string values", milestone: "M1" },
  SC1045: {
    feature: "increment/decrement in expression position",
    milestone: "later",
    hint: "use ++/-- as a standalone statement, or write x = x + 1",
  },
  SC1050: { feature: "labeled break/continue", milestone: "later" },
  // SC1051 (do-while loops) shipped — code retired, do not reuse.
  SC1052: { feature: "for-in loops", milestone: "M4" }, // for-of over arrays shipped in M1
  // SC1060 (switch statements) shipped — code retired, do not reuse.
  // SC1061 (exceptions: throw/try/catch/finally) shipped — code retired, do
  // not reuse. (Identifier catch bindings shipped too, and a catch clause
  // that destructures ships through the checked-dynamic tree; what remains
  // rejected is a destructuring pattern in a promise handler's parameter —
  // SC1062 — and jumps crossing a finally — SC1090.)
  SC1062: {
    feature: "destructuring catch clause bindings",
    milestone: "later",
    hint: "bind an identifier (catch (e)) and narrow it — 'e instanceof Error' exposes .name/.message, typeof tests expose primitives",
  },
  // SC1063 (uses of a catch binding outside the narrowing tests) shipped —
  // code retired, do not reuse: the binding reads as the `unknown` (or
  // `any`) value TypeScript declares it to be.
  SC1070: { feature: "async/await", milestone: "M3" },
  SC1071: { feature: "generators", milestone: "later" },
  // `this` in class methods (+ lexical capture by arrows) shipped; what
  // remains is `this` outside any method (top level, plain functions).
  SC1080: { feature: "'this' outside a class method", milestone: "later" },
  SC1090: { feature: "this syntax", milestone: "later" }, // generic fallback; message names the construct
  SC1091: {
    feature: "writing an undeclared name in a JavaScript source",
    milestone: "later",
    hint: "declare the name to keep the module native: a sloppy-mode write creates a property on Node's global object, which a native binary has none of (with --node-islands=auto, the default, a required module with this write runs in a Node island instead), and a strict-mode write throws",
  },
  SC1100: {
    feature: "operations on 'unknown' values",
    milestone: "later",
    hint: "validate with 'as <type>' first — the cast checks the dynamic value at runtime and throws on mismatch",
  },
  SC1101: {
    feature: "converting typed values to 'unknown'",
    milestone: "later",
    hint: "numbers, strings, booleans, JSON-safe records/arrays/unions (a deep copy), functions, program class instances, and supported native handles convert into 'unknown' slots; functions, exact-class round trips, and handles preserve identity, while this value's type has no dynamic representation yet",
  },
  // Regex fences. SC1120 is the shared code for regex features outside the
  // supported slice (the rejection site names the construct).
  SC1120: {
    feature: "this regex feature",
    milestone: "later",
    hint: "supported: literal regexes with the g/i/m/s/u/v/y flags — .test(), .exec()/.match()/.matchAll(), named capture groups (.groups, $<name> templates, \\k<name>), .source/.flags, and string replace/replaceAll/split with string replacement templates",
  },
  // SC1121 (stateful g/y regex tests) shipped — code retired, do not reuse.
};

/** The construct-fence codes MINTED BY FACTORY FUNCTIONS below (never keys
 * of UNSUPPORTED): the other half of the enumerable code registry, indexed
 * so the surface manifest (coverage/surface-manifest.ts) can catalog every
 * refusal code a program's constructs can meet. `status` says what the
 * refusal means for the construct. Process-level codes are deliberately absent:
 * preflight gates (SC0001–SC0004), comptime evaluation failures (SC1110),
 * backend/target refusals (SC3001/SC3002), and internal errors
 * (SC9001/SC9002) report compilation problems, not language/stdlib
 * surface. */
export const FENCE_CODES: Record<string, { name: string; status: "unsupported" }> = {
  // SC2001 is the residual type fence: the named type-shape families each
  // carry their own code (SC2005 generic signatures, SC2006 index
  // signatures, SC2007 overloads, SC2008 intersections, SC2009 component
  // fences; standard-library types with no lowering report SC2020). What
  // remains here is the remainder the name enumerates.
  SC2001: {
    name: "values of types outside the compilable set (constructor objects and library-derived or unresolved generic shapes)",
    status: "unsupported",
  },
  SC2002: {
    name: "record shape flows outside the width-copy rules (shapes must match exactly or width-coerce)",
    status: "unsupported",
  },
  SC2003: {
    name: "union-to-union conversions outside the re-tagging rule",
    status: "unsupported",
  },
  SC2004: {
    name: "uses of a binding whose declaration did not compile (cascade marker)",
    status: "unsupported",
  },
  SC2005: {
    name: "values whose type keeps a generic call signature (a compiled function is one concrete signature)",
    status: "unsupported",
  },
  SC2006: {
    name: "index-signature object types outside the supported shape",
    status: "unsupported",
  },
  SC2007: {
    name: "values of overloaded function type (a compiled function value is one signature)",
    status: "unsupported",
  },
  SC2008: { name: "intersection types with no resolved lowering", status: "unsupported" },
  SC2009: {
    name: "supported container and function shapes over a component type outside its slot",
    status: "unsupported",
  },
  SC2010: {
    name: "runtime JavaScript execution",
    status: "unsupported",
  },
  SC2011: { name: "'any'-typed values and the operations on them", status: "unsupported" },
  SC2012: {
    name: "standard-library forms without native lowering",
    status: "unsupported",
  },
  SC2013: {
    name: "npm package imports and values without native lowering",
    status: "unsupported",
  },
  SC2014: {
    name: "writes through a value held from process.env (a snapshot, not the live table)",
    status: "unsupported",
  },
  SC2015: {
    name: "an empty array literal used at an element type that was not decided where it is written",
    status: "unsupported",
  },
  SC2020: {
    name: "standard-library or @types/node surface with no lowering",
    status: "unsupported",
  },
  // SC2030 (npm embedding failure) is retired; do not reuse.
};

export function unsupportedDiag(
  code: keyof typeof UNSUPPORTED & DiagnosticCode,
  loc: SrcLoc,
  featureOverride?: string,
  hintOverride?: string,
): ScrDiagnostic {
  const entry = UNSUPPORTED[code]!;
  const feature = featureOverride ?? entry.feature;
  const diag: ScrDiagnostic = {
    code,
    message: `${feature} ${plural(feature) ? "are" : "is"} not supported yet`,
    loc,
    milestone: entry.milestone,
  };
  const hint = hintOverride ?? entry.hint;
  if (hint !== undefined) diag.hint = hint;
  return diag;
}

function plural(feature: string): boolean {
  const head = feature.split(" (")[0]!.trim();
  return head.endsWith("s") && !/(?:ness|this|ss)$/.test(head);
}

export function tscPassthroughDiag(message: string, loc: SrcLoc): ScrDiagnostic {
  return { code: "SC0001", message, loc };
}

/** Node's package scope forces CommonJS, but the source contains a marker
 * that is legal only when the file is parsed as ESM (static import/export,
 * import.meta, top-level await, or a lexical CommonJS-wrapper redeclaration).
 * TypeScript's bundler-mode checker does not model this Node loader rule. */
export function commonJsModuleSyntaxDiag(loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC1013",
    message:
      "Node classifies this file as CommonJS, where this ES-module syntax marker is a SyntaxError",
    loc,
    milestone: "later",
    hint: 'use a .mjs/.mts extension or set the nearest package.json\'s "type" to "module"',
  };
}

/** Node stops package-scope lookup at the nearest package.json even when it
 * is malformed, then refuses the module with ERR_INVALID_PACKAGE_CONFIG.
 * The compiler must fail before lowering instead of inheriting a parent
 * package's type and producing a runnable binary. */
export function invalidPackageConfigDiag(packageJsonPath: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC1013",
    message: `Node cannot load this module because '${packageJsonPath}' is an invalid package configuration (ERR_INVALID_PACKAGE_CONFIG)`,
    loc,
    milestone: "later",
    hint: "fix the nearest package.json so it contains valid JSON",
  };
}

/** The project's tsconfig disables strictNullChecks, which scriptc cannot
 * adopt: null and undefined are DISTINCT STATIC TYPES in the value model
 * (union arms with their own runtime representation) — with the knob off,
 * every type implicitly includes them and nothing about the model holds. The
 * config gate reports SC0002 instead of re-enabling the knob without a
 * diagnostic. */
/** True for the sync channel's surfaced Go panics: typescript-go wraps a
 * server-side panic into a thrown Error whose message starts "panic:" and
 * keeps the server intact (the prefetch fence's original finding). The
 * 2026-07-19 sweep's three upstream panics — the TupleType interface
 * conversion, the import.defer Debug failure, the 1e999 JSON marshal — all
 * arrive in this shape. */
export function isCheckerPanic(e: unknown): e is Error {
  return e instanceof Error && e.message.startsWith("panic:");
}

/** A Go panic inside the typescript-go checker reached through a query
 * about this source position. Upstream bugs from scriptc's point of view —
 * but scriptc still owes a source-anchored diagnostic, never a crashed
 * CLI. */
export function checkerPanicDiag(detail: string, loc: SrcLoc): ScrDiagnostic {
  // Go's encoding/json/v2 Hyrum-proofs its error strings: each process
  // coin-flips between "cannot" and "unable to" as the modal verb
  // (errorModalVerb over randomized map iteration), so the same panic
  // renders two ways across tsgo spawns. scriptc's output is deterministic;
  // pin one spelling before relaying.
  const stable = detail.replace(/\bunable to (marshal|unmarshal|handle)\b/g, "cannot $1");
  return {
    code: "SC0004",
    message: `the TypeScript checker crashed answering a query here (an upstream typescript-go bug): ${stable}`,
    loc,
  };
}

/** An imported .json module whose text strict JSON.parse rejects (a leading
 * `//` comment line — the importAttributes11 shape). tsgo tolerates it, so
 * the SC0001 passthrough never fires; Node itself refuses to import such a
 * module at runtime, and the honest answer is a source-anchored gate at the
 * import, never an uncaught parse throw. */
export function invalidJsonModuleDiag(
  fileName: string,
  detail: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC0003",
    message: `imported JSON module '${fileName}' is not valid JSON (${detail})`,
    loc,
  };
}

/** SC0016 — a tsconfig setting whose meaning scriptc does not follow, at the
 * first place of the program that depends on it. One diagnostic per setting
 * stands in for the TypeScript errors the difference would otherwise produce
 * one by one. */
export function unfollowedSettingDiag(
  setting: string,
  meaning: string,
  loc: SrcLoc,
  sites: number,
  hint: string,
): ScrDiagnostic {
  return {
    code: "SC0016",
    message: `this project's tsconfig sets ${setting}, which scriptc does not follow: ${meaning}${sites > 1 ? ` (${sites} places in this program)` : ""}`,
    loc,
    hint,
  };
}

/** `mentioned`: the tsconfig sets `strict` or `strictNullChecks` (to false);
 * otherwise it is silent about both, which TypeScript 5 and earlier read as
 * off. */
export function strictNullChecksFloorDiag(configFile: string, mentioned = true): ScrDiagnostic {
  return {
    code: "SC0002",
    message:
      (mentioned
        ? "this project's tsconfig disables strictNullChecks, which scriptc requires "
        : "this project's tsconfig does not enable strict or strictNullChecks, which scriptc requires ") +
      "(null and undefined are modeled as distinct static types; without the knob " +
      "every type implicitly includes them)",
    loc: { file: configFile, start: 0, end: 0 },
    hint: 'set "strictNullChecks": true (or "strict": true) in the project tsconfig',
  };
}

export function unsupportedTypeDiag(typeText: string, loc: SrcLoc): ScrDiagnostic {
  // `any` has a distinct diagnostic so coverage can identify operations
  // that need a represented type or an explicit checked cast.
  if (typeText === "any") {
    return {
      code: "SC2011",
      message: `values of type 'any' have no native representation at this site`,
      loc,
      milestone: "M4",
      hint: "use a supported typed value, or 'unknown' with a checked cast ('x as T')",
    };
  }
  // The RESIDUAL type fence: the named families (generic signatures —
  // SC2005, index signatures — SC2006, overloads — SC2007, intersections —
  // SC2008, component fences — SC2009, standard-library types — SC2020)
  // all speak before badType reaches for this, so what lands here is the
  // remainder the registry entry enumerates: constructor objects and
  // library-derived or unresolved generic shapes.
  return {
    code: "SC2001",
    message:
      `values of type '${typeText}' cannot be compiled yet ` +
      `(supported: number, string, boolean, arrays, Maps, Sets, RegExp, Dates, functions, classes, records, unions of those, and 'unknown')`,
    loc,
    milestone: "M2",
  };
}

/** A value whose type keeps a GENERIC call signature (`let g: <T>(x: T) =>
 * T`, a stored generic function, a call result the checker left
 * higher-order generic): every compiled function is one concrete
 * signature, so a slot that keeps type parameters has no instance to hold
 * — the generic-value monomorphization rule, named instead of the generic
 * supported-types recitation. */
export function genericSignatureTypeDiag(typeText: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2005",
    message: `values of type '${typeText}' cannot be compiled: the signature keeps its type parameters, and a compiled function is always one concrete signature (generic functions monomorphize per pinned signature — declarations, methods, and never-reassigned bindings holding a generic arrow/function expression, an alias of a registered generic function, or a function initializer under a generic-signature annotation)`,
    loc,
    milestone: "M2",
    hint: "annotate the destination with a concrete signature (e.g. '(x: number) => number'), instantiate explicitly ('f<number>'), or call the generic function directly",
  };
}

/** An index-signature object type that STILL does not map: STRING and
 * NUMBER index signatures compile (declared fields + an overflow map for
 * undeclared keys, number keys canonicalized to their JS string spelling)
 * over the whole overflow-store value domain — data values, functions
 * (the command-registry pattern), Maps/Sets, nested index-signature
 * records, and 'unknown' — so reaching this means a symbol-keyed
 * signature, dual signatures with UNEQUAL value types, or a value type
 * with no representation at all (Dates, typed arrays beyond the domain,
 * lib API objects). The message points at the working alternatives. */
export function indexSignatureTypeDiag(typeText: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2006",
    message: `values of type '${typeText}' cannot be compiled: this index signature is outside the supported shape (string or number keys; values limited to numbers, strings, booleans, records, classes, arrays, unions, functions, Maps, Sets, RegExps, Dates, Promises, or 'unknown')`,
    loc,
    milestone: "M2",
    hint: "string- and number-keyed index signatures over the supported value types compile directly; symbol keys and dual signatures with unequal value types have no lowering",
  };
}

/** A value whose type declares TWO OR MORE call signatures (an overloaded
 * function type: `{ (x: "a"): string; (x: "b"): number }`, the on()-style
 * listener registries, overloaded stdlib functions stored as values): a
 * compiled function value is exactly one signature, so a multi-signature
 * slot has no instance to hold. CALLS of overloaded declarations resolve
 * per call site and compile — it is the VALUE position that fences. */
export function overloadedSignatureTypeDiag(typeText: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2007",
    message: `values of type '${typeText}' cannot be compiled: the type declares multiple call signatures (overloads), and a compiled function value is always one concrete signature`,
    loc,
    milestone: "M2",
    hint: "annotate the slot with the ONE signature the program actually calls (e.g. '(x: number) => string'), or wrap the overloaded function in a single-signature arrow",
  };
}

/** An intersection type that resolved to no lowering. The intersections
 * that DO compile never reach this: object-member intersections resolve
 * through the record path (`A & B` interns the combined shape), branded
 * primitives erase their literal marker shapes, function-with-properties
 * hybrids map to `%call` records, and mixin-instantiation intersections
 * resolve by chain structure to their pinned instantiation. What lands here
 * is the remainder — an intersection part outside those rules, or a mixin
 * intersection no chain pins. */
export function intersectionTypeDiag(typeText: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2008",
    message: `values of type '${typeText}' cannot be compiled: this intersection resolves to no runtime shape`,
    loc,
    milestone: "M2",
    hint: "restate the intersection as a single interface or type literal with the combined members; mixin-produced intersections compile where the mixin chain pins one instantiation",
  };
}

/** A SUPPORTED shape over a component type outside its slot: the Map/Set
 * key-value domains, array and tuple elements, union arms, function
 * parameters/returns, and record members. The container is not the blocker
 * — `detail` (computed by describeComponentBlocker/
 * describeRecordMemberBlocker in frontend/type-mapper.ts, which mirror mapType's
 * own rules) names the component and the slot it cannot fill. */
export function componentTypeDiag(typeText: string, detail: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2009",
    message: `values of type '${typeText}' cannot be compiled: ${detail}`,
    loc,
    milestone: "M2",
    hint: "the outer shape is supported — the named component is the blocker; restate it inside the compilable set (number, string, boolean, arrays, Maps, Sets, RegExp, functions, classes, records, unions of those, and 'unknown')",
  };
}

/** A type whose mapping took more steps than one mapping may take
 * (frontend/type-mapper.ts, the walk memo's step limit). A mapping maps each
 * type it reaches once, so a type that gets here reaches a graph of types
 * that map differently below every ancestor, and the mapping would run for
 * minutes or without end. The build ends here, in every tier: `loc` is the
 * type's declaration. */
export function typeWalkBudgetDiag(typeText: string, steps: number, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2016",
    message: `type '${typeText}' cannot be compiled: mapping the types it reaches takes more than ${steps} steps`,
    loc,
    milestone: "M2",
    hint: "the type reaches a large graph of types that refer to each other, or members with their own type parameters nested many levels deep; declare the value with a narrower type (the members the program reads), or cut the graph with 'unknown' where it closes",
  };
}

/** A REACHED use of standard-library surface with no lowering — the scope
 * fence of the real-lib type world. The checker sees the full es2025
 * standard library, so `Symbol`, `new Date()`, `p.then(...)`, `Math.min`
 * with three arguments all TYPECHECK; each use site of surface (or a call
 * form of it) that nothing lowers reports here instead of the old minimal-
 * ambient "Cannot find name" — and never ICEs. `surface` names what was
 * used ('Symbol', 'Math.sumPrecise', 'new Date', 'string.normalize'). */
export function noLoweringDiag(
  surface: string,
  loc: SrcLoc,
  hint?: string,
  viaNodeTypes = false,
): ScrDiagnostic {
  // Same code, two provenances: with the project's @types/node adopted,
  // the checker also sees everything IT declares (Buffer, process.stdout,
  // fetch, the undici web globals, ...) — a reached use of node-typed
  // surface nothing lowers is the same fence, blamed at @types/node so the
  // report reads honestly ("typed by @types/node" — not "standard
  // library").
  return {
    code: "SC2020",
    message: viaNodeTypes
      ? `'${surface}' is typed by @types/node but has no scriptc lowering yet`
      : `'${surface}' is part of the standard library types but has no scriptc lowering yet`,
    loc,
    milestone: "later",
    hint:
      hint ??
      (viaNodeTypes
        ? "the type checker sees everything @types/node declares, but only the supported surface compiles (https://scriptc.dev/limitations)"
        : "the type checker sees the full standard library, but only the supported surface compiles (https://scriptc.dev/limitations)"),
  };
}

/** A TypeScript read, through an ES module namespace of a builtin module
 * (`import * as zlib from "node:zlib"; zlib.Z_NO_FLUSH`), of a name the
 * module's exports object owns without enumerating it. The namespace object
 * has exactly the module's exports, so Node reads undefined, and the
 * declaration, which describes the exports object, gives the name a type
 * that cannot hold undefined. */
export function namespaceNonExportDiag(
  module: string,
  member: string,
  hasConstants: boolean,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC2020",
    message: `'${module}.${member}' is not an export of node:${module}: read through an ES module namespace (import * as) it is undefined in Node, which its declared type does not allow`,
    loc,
    milestone: "later",
    hint: hasConstants
      ? `the declaration describes the CommonJS exports object, which owns this name without enumerating it; read the value where Node exports it (${module}.constants.${member} for one of the module's constants)`
      : "the declaration describes the CommonJS exports object, which owns this name without enumerating it; read the value where Node exports it",
  };
}

/** A use of a Node 24 global the native runtime does not implement
 * (host-globals.ts): constructing or calling its constructor value, or
 * reading one of its members. A bare read compiles and answers the
 * constructor (host-global-values.ts). Node has the class and its surface,
 * so answering undefined or refusing to build the module would both
 * diverge; the reason id lets a Node island run the module instead. */
export function hostGlobalDiag(name: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2020",
    message: `'${name}' is a Node global that native code does not provide`,
    loc,
    milestone: "later",
    hint: "the class exists at run time in Node 24, and native code cannot construct it or provide its members; run the module in a Node island (--node-islands=auto) or avoid the use",
    reason: "host-global",
  };
}

/** A JavaScript source used a Node value native code has no value for
 * (node-values.ts): it read a value that is not a function, or it called or
 * constructed the function value such a read answers. Node defines the
 * value, so answering undefined or a stand-in would diverge silently.
 * `surface` names it as the program does (`worker_threads.SHARE_ENV`,
 * `process.finalization`, `URL`). */
export function nodeValueDiag(surface: string, loc: SrcLoc, hint?: string): ScrDiagnostic {
  return {
    code: "SC2020",
    message: `'${surface}' is a Node value that native code does not provide as a value`,
    loc,
    milestone: "later",
    hint:
      hint ??
      "Node defines this value, and native code has no value to answer with: a function reads as a function that refuses when it is called or constructed, and any other value is refused where it is read. Uses the compiler lowers where they are spelled (a direct call, `new`, a member read) are not affected",
  };
}

/** A JavaScript source assigned a member of a Node global object through
 * the object held as a value (`const held = process; held.exitCode = 1`).
 * The held object answers reads (node-value-reads.ts); the state behind the
 * member lives in the runtime and is written where the member is spelled,
 * so a write accepted here would leave `process.exitCode` unchanged. */
export function nodeObjectMemberWriteDiag(object: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2020",
    message: `assigning a member of '${object}' through a stored value is not supported yet`,
    loc,
    milestone: "later",
    hint: `Assign the member where it is spelled (\`${object}.<member> = value\`): the stored object has Node's members to read, and a write through it would not reach the runtime's state`,
  };
}

/** A write to a member of a built-in object (`Array.prototype.push = f`,
 * `delete Math.random`) in a program that also uses that member through
 * code that does not read it from the object: a native call, a conversion
 * or an iteration the compiler lowers directly, or a feature test it
 * decided at build time. The program would keep running the built-in where
 * Node runs the replacement. `member` is the member as the program names
 * it; `use` is the rest of the sentence: what uses the member, where, and
 * why that use would not see the change. */
export function builtinMemberWriteDiag(
  member: string,
  action: "replace" | "delete" | "add",
  use: string,
  loc: SrcLoc,
): ScrDiagnostic {
  const verb = action === "delete" ? "deleting" : action === "add" ? "adding" : "replacing";
  return {
    code: "SC1092",
    message: `${verb} the built-in '${member}' here is not supported: ${use}`,
    loc,
    milestone: "later",
    hint: "a program may change a member of a built-in object only when nothing it compiles uses that member natively. Remove a polyfill for a member Node 24 already has; to change behavior (a test mock, for instance), call a function of your own and replace that. With --node-islands=auto, the default, a package that contains this write runs in a Node island instead",
    reason: "builtin-write",
  };
}

/** A stdlib-global snapshot reached a site that needs its VALUE (an
 * argument, a return, a stored field). The declaration emitted no storage
 * — alias plumbing only serves member and call reads — and the global's
 * own value has no lowering, so the read cannot resolve. Reported at the
 * declaration, where the real cause sits; the use site carries the SC2004
 * cascade. */
export function stdlibSnapshotValueUseDiag(
  name: string,
  alias: string,
  typeText: string | undefined,
  loc: SrcLoc,
): ScrDiagnostic {
  // Name the requested type when it has a readable spelling; a structural
  // dump of the global's own object type says less than the global itself.
  const unholdable =
    typeText === undefined
      ? "the global it names is not a value scriptc can hold"
      : `a '${typeText}' is not a value scriptc can hold`;
  return {
    code: "SC2020",
    message: `the stdlib-global snapshot '${name}' ('${alias}') cannot be used as a value: the declaration lowers to alias plumbing (no storage, no code), and ${unholdable}`,
    loc,
    milestone: "later",
    hint: `read the members through the global directly ('${alias}.member') instead of passing '${name}' around as a value`,
  };
}

/** A REACHED use of a part of the WebAssembly API scriptc does not
 * implement yet (SC2020): Tag and Exception, the classes and the streaming
 * functions as values, prototype methods. compile, compileStreaming,
 * instantiate, instantiateStreaming, validate, the Module, Instance, Memory,
 * Table, Global, Tag and Exception constructors, Module.imports/exports/
 * customSections and the error classes lower (builtins/webassembly.ts).
 * `surface` names what was used ('WebAssembly.compileStreaming',
 * 'WebAssembly.Memory'). */
export function webAssemblyDiag(surface: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2020",
    message: `'${surface}' is not supported yet: scriptc implements WebAssembly.compile, compileStreaming, instantiate, instantiateStreaming, validate, the Module, Instance, Memory, Table, Global, Tag and Exception constructors, Module.imports, exports and customSections, the Memory, Table and Global prototype methods, and the error classes over modules translated at build time, but not this part of the API`,
    loc,
    milestone: "later",
    hint: "the streaming functions read as values, Tag and Exception, and the classes used as values other than with new and instanceof are planned; 'scriptc coverage' lists the modules this program loads (https://scriptc.dev/limitations)",
  };
}

/** A resolved native addon needs Node's embedding ABI. The migration uses the
 * underlying native operation through an ordinary C ABI declaration. */
export function nativeAddonDiag(specifier: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2020",
    message: `native addon '${specifier}' requires Node's addon runtime, which is unavailable in scriptc`,
    loc,
    milestone: "later",
    hint: "expose the native operation as a plain C ABI function in an object or static archive, then bind a signature-only TypeScript declaration with --ffi; Node-API callbacks themselves require Node (https://scriptc.dev/ffi#replacing-a-node-api-addon)",
    reason: "native-addon",
  };
}

/** A createRequire require or require.resolve call whose specifier is
 * computed at run time, where the runtime resolves it like Node
 * (scr_require.c). Coverage lists the call as deferred: a require whose
 * specifier resolves to a module ends the program with this code, because
 * the module graph is fixed at build time. */
export function computedRequireDiag(surface: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2020",
    message: `${surface} with a computed specifier resolves at run time; a require of a specifier that resolves to a module, such as a native addon, ends the program`,
    loc,
    milestone: "later",
    hint: 'require("<static string literal>") compiles the module into the program; native addons need a replacement through native FFI (https://scriptc.dev/ffi#replacing-a-node-api-addon)',
  };
}

/** A write through a value HELD from `process.env` (`const env =
 * process.env; env.X = "1"`, `delete env[k]`): the held value is a snapshot
 * record of the environment, not the live table, so the write would land on
 * the copy and be lost while Node's write reaches setenv(3) through the same
 * object. Refuse at the write instead of letting it disappear. */
export function heldEnvWriteDiag(loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2014",
    message:
      "a write through a value held from process.env is not supported: the held value is a snapshot copy of the environment, so the write would be lost while Node writes the real environment",
    loc,
    milestone: "later",
    hint: "read and write the live variable directly (process.env.NAME or process.env[key]), or write into a fresh copy: const env = { ...process.env, NAME: value }",
  };
}

/** An empty array literal the checker leaves untyped (`{ files: [] }` is
 * `{ files: never[] }`) is one array under every name, so its element type
 * is decided once, where it is written: by its contextual type, or by the
 * typed slots its value reaches (empty-array-places.ts). A typed array slot
 * that receives it where that did not decide the slot's type would need a
 * copy of the array, and a write through either name would then be
 * invisible through the other. Refused instead. */
export function emptyArrayDiag(expectedText: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2015",
    message:
      `an empty array written with no element type ('[]', which the checker types 'never[]') cannot be used as '${expectedText}' here: ` +
      "it is one array under every name, so its element type is decided where it is written, and this use did not decide it " +
      "(the same array is also used with another element type, or it reaches this use through a path the compiler does not follow)",
    loc,
    milestone: "later",
    hint: `give the literal its type where it is written, for example \`[] as ${expectedText.includes(" ") ? "ElementType[]" : expectedText}\`, or annotate the object or binding that holds it`,
  };
}

/** A BINDING that holds `process.env` under a type which is not the env
 * record (`const env: Record<string, string> = process.env as any`, a
 * fixed-field annotation, `const { env } = process` with one): the hold is
 * a snapshot record taken at the initializer, so its member reads would
 * observe the environment as it was then, while Node's hold IS the
 * environment object and reads the live table. Refuse where the hold is
 * created rather than letting its reads drift silently. */
export function heldEnvHoldDiag(loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2014",
    message:
      "a value held from process.env under a type other than the environment record (a string-keyed record of string | undefined) is not supported: the hold is a snapshot copy taken where it is created, so its reads would see the environment as it was then while Node reads the live environment",
    loc,
    milestone: "later",
    hint: "hold process.env without changing its type (const env = process.env), read the live table directly (process.env.NAME), or copy the entries you need: const env = { ...process.env, NAME: value }",
  };
}

/** A binding initialized from `process.env` that the program reassigns.
 * Node's binding holds the environment object until the reassignment; the
 * hold here is a snapshot copy, so reads and writes before the reassignment
 * would miss the live environment, and a live alias would keep writing it
 * after the binding holds something else. */
export function heldEnvReassignedDiag(loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2014",
    message:
      "a reassigned binding that holds process.env is not supported: Node's binding holds the environment object until it is reassigned, while the hold here is a snapshot copy of the environment",
    loc,
    milestone: "later",
    hint: "hold process.env in a binding that is never reassigned (const env = process.env), or copy the entries you need: let env = { ...process.env }",
  };
}

/** An identity comparison (`===`, `==` and their negations) between a value
 * held from `process.env` and another object that is not the environment.
 * Node compares the environment object itself; the hold here is a snapshot
 * record, so the answer could differ from Node's. */
export function heldEnvIdentityDiag(loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2014",
    message:
      "comparing process.env or a value held from it by identity with another object is not supported: the value here is a snapshot copy of the environment, not the environment object",
    loc,
    milestone: "later",
    hint: "compare the entries you need (env.NAME === other.NAME), or compare two holds of process.env, which are the same object",
  };
}

/** Records are monomorphic structs, so a value's shape must match the
 * expected shape exactly OR narrow through the width-copy family
 * (recordWidthPlan / the overflow capture: target fields copied off the
 * source, extra fields dropped, per-field lifts). What reaches this is
 * the RESIDUE those rules decline — `detail`, when the classifier has a
 * pointed answer (describeRecordWidthBlocker), names the first blocking
 * rule instead of leaving two near-identical type prints to eyeball. */
export function recordShapeMismatchDiag(
  expectedText: string,
  actualText: string,
  loc: SrcLoc,
  detail?: string,
): ScrDiagnostic {
  return {
    code: "SC2002",
    message:
      `record shapes must match exactly or width-coerce: expected '${expectedText}', got '${actualText}'` +
      (detail !== undefined ? ` — ${detail}` : ""),
    loc,
    milestone: "later",
    hint: "width subtyping compiles as a copy (each expected field copied off the source; extra fields drop) — this pair is outside the copy's rules; build a literal with exactly the expected fields instead",
  };
}

/** A record-width conversion at a boundary where the program writes
 * through the value afterwards (SC2021): the conversion builds a new
 * object, so the write reaches only the copy, while Node keeps one object.
 * The alternative — refusing — is what keeps a build from shipping a
 * program whose writes go missing; the hint names the annotation that
 * makes both names the same object. */
export function widthCopyRefusalDiag(
  site: "declaration" | "call" | "literal",
  sourceType: string,
  targetType: string,
  detail: string,
  hint: string,
  loc: SrcLoc,
): ScrDiagnostic {
  const how =
    site === "call"
      ? `passing a '${sourceType}' to a parameter declared '${targetType}'`
      : site === "literal"
        ? `storing a '${sourceType}' in a '${targetType}' field`
        : `declaring a '${sourceType}' value as '${targetType}'`;
  return {
    code: "SC2021",
    message: `${how} copies the object, and the program writes through it: ${detail}`,
    loc,
    milestone: "later",
    hint,
  };
}

/** A store into a binding that kept its initializer's layout (SC2021): the
 * kept slot represents the assigned value in a different layout, so the
 * store rebuilds the object instead of sharing it, while Node keeps one
 * object. Refusing the store keeps a later write through the assigned value
 * from silently reaching only the copy. */
export function keptLayoutStoreCopyDiag(
  targetName: string,
  sourceType: string,
  detail: string,
  hint: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC2021",
    message: `assigning a '${sourceType}' to '${targetName}' copies the object, so a later write through the assigned value would reach only the copy: ${detail}`,
    loc,
    milestone: "later",
    hint,
  };
}

/** Union values carry a runtime tag assigned per-union: a value of one
 * union type flowing into a DIFFERENT union's slot re-tags at runtime when
 * every source arm has a home in the destination (`A | B` into `A | B | C`
 * — see unionRetagHelper). What this rejects is the remainder: a source arm
 * with no identical destination arm, where the value could not be
 * represented in the target union at all. */
export function unionMismatchDiag(
  expectedText: string,
  actualText: string,
  loc: SrcLoc,
  ambiguous?: UnionWidthAmbiguity,
): ScrDiagnostic {
  return {
    code: "SC2003",
    message:
      `union conversion has no unambiguous layout mapping: expected '${expectedText}', got '${actualText}' ` +
      `(each source arm needs an identical destination arm, a unique compatible record/array layout, or a shared literal discriminant selecting compatible layouts)` +
      (ambiguous !== undefined ? ` — ${unionWidthAmbiguityText(ambiguous)}` : ""),
    loc,
    milestone: "later",
    hint:
      ambiguous !== undefined
        ? "a union value is one arm at run time, and nothing in this record says which: type the slot with the record type itself (one record that declares every member), or give each arm a member with its own literal value"
        : "narrow the value to a SINGLE arm first (a discriminant check, or '!== undefined'/'!== null' for unit arms); a plain arm value widens into any union that contains it, and a whole union widens into any union whose arms include the source's",
  };
}

/** A union conversion one of whose arms fits several arms of the destination
 * union, and so enters the arm its own discriminant names, copies its arms
 * into the destination's layouts. Under Node the value stays one object, so
 * the conversion compiles only where the program cannot tell the two apart
 * (width-copies.ts, refuseObservedCopies); `observed` is what tells them
 * apart here. The conversion then has no layout mapping that keeps the
 * object. */
export function unionArmCopyDiag(
  from: string,
  to: string,
  observed: { how: "write" | "identity" | "untyped"; what: string; where: string },
  loc: SrcLoc,
): ScrDiagnostic {
  const effect =
    observed.how === "write"
      ? `the program writes ${observed.what} (${observed.where}), and such a write would reach only one of the two objects`
      : observed.how === "identity"
        ? `the program compares ${observed.what} by identity (${observed.where}), and the copy is never the object it was made from`
        : `${observed.what} (${observed.where}), where a write or an identity comparison tells the copy from the object it was made from`;
  return {
    code: "SC2003",
    message: `union conversion has no layout mapping that keeps the object: the arm '${from}' enters the destination as '${to}', which has another layout, so the conversion would build a new object where Node keeps one, and ${effect}`,
    loc,
    milestone: "later",
    hint: `declare the value with the destination's arm type ('${to}') where it is made so that both names are one object, or copy it explicitly (a spread, 'structuredClone') so that Node copies it too`,
  };
}

/** A record that converts by width into several arms of a union with no
 * discriminant (`{ a?: X; b?: Y }` into `{ a?: X } | { b?: Y }`): the
 * conversion would have to pick one arm and the others' members would no
 * longer be that value's. `arms` are the arms the record fits; `split` are
 * source members declared by some of those arms but not by all; `homeless`
 * are source members no arm declares. */
export interface UnionWidthAmbiguity {
  arms: number;
  split: readonly string[];
  homeless: readonly string[];
}

function unionWidthAmbiguityText(a: UnionWidthAmbiguity): string {
  const list = (names: readonly string[]): string =>
    names
      .slice(0, 4)
      .map((name) => `'${name}'`)
      .join(", ") + (names.length > 4 ? `, and ${names.length - 4} more` : "");
  return (
    `the record fits ${a.arms} arms by width and the union has no discriminant member to choose one` +
    (a.split.length > 0
      ? `; ${list(a.split)} belong to some of those arms and not to others`
      : "") +
    (a.homeless.length > 0 ? `; no arm declares ${list(a.homeless)}` : "")
  );
}

/** An object literal that SPREADS union-typed sources (`{ ...base,
 * ...override }` where each source is `A | B | C`) builds one field set per
 * combination of source arms. A union of records cannot hold that: each arm
 * carries its own field table, so naming one arm would drop the fields the
 * other arms contributed (Node keeps every field). The refusal names the
 * candidate arms, because the honest repair is an explicit annotation per
 * source (or one open record type), never a guessed arm. */
export function unionLiteralMismatchDiag(
  expectedText: string,
  arms: readonly string[],
  loc: SrcLoc,
): ScrDiagnostic {
  const named = arms.map((a) => `'${a}'`).join(", ");
  return {
    code: "SC2003",
    message:
      `a spread merge over union-typed sources builds a value that can carry fields from several arms at once, so no single arm of '${expectedText}' can represent it` +
      (arms.length > 0 ? ` (candidate arms: ${named})` : ""),
    loc,
    milestone: "later",
    hint: "merge ONE arm per path (narrow every spread source to that same arm first — a discriminant switch or an assertion — so the spread builds a single record), or declare ONE open record type whose fields are all optional instead of a union of all-optional arms",
  };
}

/** A use of a binding whose DECLARATION did not compile: the declaration
 * site already carries the real diagnostic (a fenced type, a blocked
 * signature, an unsupported binding form), and every later reference falls
 * through the resolution steps because no local/global/function was ever
 * registered under the symbol. This cascade marker names the binding and
 * points back at the root cause instead of misreporting the reference as
 * an unsupported construct of its own. */
export function blockedBindingUseDiag(name: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2004",
    message: `uses of '${name}' inherit the blocker on its declaration`,
    loc,
    milestone: "later",
    hint: `the declaration of '${name}' did not compile — fix the diagnostic reported there and these sites clear with it`,
  };
}

/** Unsupported native operations keep stable diagnostic codes for tooling. */
export function unsupportedAnyOperationDiag(feature: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2011",
    message: `${feature} on 'any'-typed values cannot compile statically`,
    loc,
    milestone: "later",
    hint: "use a supported typed operation, or 'unknown' with a checked cast ('x as T')",
  };
}

export function unsupportedNativeExecutionDiag(feature: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2010",
    message: `${feature} cannot compile statically`,
    loc,
    milestone: "later",
    hint: "scriptc compiles program code to native instructions; runtime JavaScript evaluation is unsupported",
  };
}

export function unsupportedNativeApiDiag(
  feature: string,
  loc: SrcLoc,
  hint?: string,
): ScrDiagnostic {
  return {
    code: "SC2012",
    message: `${feature} cannot compile statically`,
    loc,
    milestone: "later",
    hint: hint ?? "use a supported API or rewrite this operation for native compilation",
  };
}

/** The package a refusal should name. TypeScript resolves a runtime import to
 * the declaration package that types it (`@types/ms` for `ms`, and
 * `@types/scope__name` for `@scope/name`); the refusal is about the runtime
 * package the program loads, so name that one. */
export function runtimePackageName(pkg: string): string {
  if (!pkg.startsWith("@types/")) return pkg;
  const bare = pkg.slice("@types/".length);
  return bare.includes("__") ? "@" + bare.replace("__", "/") : bare;
}

export function unsupportedPackageImportDiag(
  pkg: string,
  loc: SrcLoc,
  hint?: string,
): ScrDiagnostic {
  return npmStaticRefusalDiag(
    runtimePackageName(pkg),
    "its implementation is not part of the compiled module graph",
    loc,
    hint,
  );
}

export function unsupportedPackageValueDiag(
  pkg: string,
  loc: SrcLoc,
  hint?: string,
): ScrDiagnostic {
  return npmStaticRefusalDiag(
    runtimePackageName(pkg),
    "its implementation is not part of the compiled module graph",
    loc,
    hint,
  );
}

export function npmStaticRefusalDiag(
  pkg: string,
  detail: string,
  loc: SrcLoc,
  hint?: string,
): ScrDiagnostic {
  return {
    code: "SC2013",
    message: `cannot compile npm package '${pkg}' statically: ${detail}`,
    loc,
    milestone: "later",
    hint:
      hint ??
      "use a dependency with supported source, or replace the unsupported operation; scriptc has no interpreter fallback",
  };
}

/** comptime went wrong at evaluation time. The callback runs in an isolated
 * `node:vm` context inside the compiler's own Node process and its RESULT is
 * baked into the binary as a literal — everything that can fail at that
 * stage lands here with a specific detail: the callback threw, evaluation
 * exceeded the compile-time budget, or the returned value cannot be written
 * as a literal of the expected type (NaN/Infinity, undefined/null/functions,
 * shape mismatches — the detail names the offending path, dynCheck-style). */
export function comptimeFailedDiag(detail: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC1110",
    message: `comptime evaluation failed: ${detail}`,
    loc,
  };
}

/* ── SC4xxx: library-mode/profile refusals ─────────────────────────────────
 * The library-emission mode's own code block (design §5.4 + the ratified
 * SC4xxx range): neither preflight nor type rules nor backend coverage —
 * each refusal names the profile entry involved and the fix. Profile
 * teaching text no longer threads through individual factories: EVERY
 * library-mode refusal passes through one decoration pass
 * (library/fence-eval.ts's decorateLibraryRefusals — the SC4004/SC4005
 * rider generalized to any refusal code or manifest id), which attaches
 * the profile's text as the diagnostic's attributed `note`. */

/** SC4001 — the profile file itself is malformed: parse errors, unknown
 * fields at meaning-changing positions, prefix violations, duplicate
 * symbols, bad C identifiers. Anchored at the profile file. */
export function libProfileDiag(detail: string, profilePath: string): ScrDiagnostic {
  return {
    code: "SC4001",
    message: `library profile invalid: ${detail}`,
    loc: { file: profilePath, start: 0, end: 0 },
  };
}

/** SC4002 — an export-map entry names something the entry module does not
 * export as a function value. */
export function libExportUnresolvedDiag(
  exportName: string,
  detail: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC4002",
    message: `library export '${exportName}' cannot be resolved: ${detail}`,
    loc,
    hint:
      "the export map may only name exports of the profile's ONE entry module, and the entry module decides " +
      'where the function lives: re-export it from another module (export { handle } from "./sdk/handler", ' +
      'or export * from "./sdk/handler"), declare it there and export it through a list (export { handle }), ' +
      "or declare a forwarding wrapper function",
  };
}

/** SC4003 — a mapped export's parameter or return is outside the v1
 * marshalling classes, or does not fit the class the profile declared. */
export function libUnmappableSignatureDiag(
  exportName: string,
  position: string,
  detail: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC4003",
    message: `library export '${exportName}': ${position} ${detail}`,
    loc,
    hint:
      "marshalling classes: f64/u8/u32/i32 (TS number; the integer plumbing classes are param-only), i64/u64 (TS number, " +
      "prove-or-refuse at compile time — params and returns), bool, string, bytes (Uint8Array/Buffer), and a void return; " +
      "records and unions slot in when the contract-sidecar conversation (asks 2/3) lands — deferral, not permanent unsupport",
  };
}

/** SC4004 — a mapped export is async or a generator: a synchronous ABI
 * entry cannot be either. The profile's teaching arrives via the shared
 * decoration pass (the "async" shared key or an SC4004 key). */
export function libAsyncExportDiag(
  exportName: string,
  kind: "async" | "generator",
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC4004",
    message: `library export '${exportName}' is ${kind === "async" ? "an async function" : "a generator"} — a profile entry is a synchronous ABI symbol`,
    loc,
    hint: "expose a synchronous facade function and map that instead",
  };
}

/** SC4005 — the library module graph reaches event-loop or ambient-process
 * surface (async functions, generators, timers, sockets, signals, child
 * processes, ...): async_free is a v1 REQUIREMENT, derived from the module
 * graph, never observed at runtime. */
export function libAsyncSurfaceDiag(surface: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC4005",
    message: `library mode requires an async_free module graph, and this graph reaches ${surface}`,
    loc,
    hint:
      "v1 library artifacts link no event loop, install no signal handlers, and create no threads — remove the surface from " +
      "everything the entry module reaches",
  };
}

/** SC4027 — host-loop profile/API misuse: the host-loop surface belongs in
 * a profile_format 3 profile with a `host_loop` object; top-level await in a
 * host-loop library; `hostOperation` outside one, with a non-literal or
 * undeclared operation name; `setHostOperationHandler` in compiled code.
 * Separate from SC4001 (malformed profile JSON shape) because the misuse is
 * a semantic/host contract question, not a typo. */
export function libHostLoopDiag(detail: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC4027",
    message: detail,
    loc,
    hint:
      'the host-loop pump is opt-in: set "profile_format": 3 and declare a "host_loop" object; ' +
      "async exports must return Promise<void>, top-level await and `setHostOperationHandler` stay out of compiled code",
  };
}

/** SC4008 — the ask-5 determinism denial: the profile fences a surface by
 * its surface-manifest id, and the compiled library module graph REACHES
 * it. Minted only for manifest entries the static tier compiles (a fenced
 * surface the tier refuses anyway keeps its own code, with the fence's
 * teaching riding that refusal as the note); anchored at the reaching
 * construct. `surfaceCode` is the diagnostic code the manifest entry
 * carries, when it carries one. */
export function libFenceDiag(
  profileName: string,
  surfaceId: string,
  surfaceName: string,
  loc: SrcLoc,
  surfaceCode?: string,
  teaching?: string,
): ScrDiagnostic {
  const diag: ScrDiagnostic = {
    code: "SC4008",
    message: `the '${profileName}' profile fences '${surfaceId}' (${surfaceName}${surfaceCode !== undefined ? `, ${surfaceCode}` : ""}), and this library graph reaches it`,
    loc,
    hint:
      "the profile denies this surface at compile time (a determinism fence over the surface manifest's ids) — " +
      "remove the use from everything the entry module reaches, or lift the fence",
  };
  if (teaching !== undefined) diag.note = `from the '${profileName}' profile: ${teaching}`;
  return diag;
}

/** SC4007 — a mapped export whose signature keeps type parameters: every
 * compiled function is one concrete signature (the SC2005 monomorphization
 * rule, re-anchored at the profile entry). */
export function libGenericExportDiag(exportName: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC4007",
    message: `library export '${exportName}' is generic — a profile entry needs one concrete compiled signature`,
    loc,
    hint:
      "pin a concrete instantiation in the entry (or facade) module and map that: " +
      "export const update_f64 = update<number>",
  };
}

/** SC4009 — the contract sidecar cannot be projected: a profile
 * designation names nothing the entry declares, a designated type falls
 * outside the schema's closed vocabulary, or a contract convention const
 * is malformed. The sidecar records verdicts, never guesses — anything
 * unprojectable refuses with the offending declaration named. */
export function libSidecarDiag(detail: string, loc: SrcLoc, hint?: string): ScrDiagnostic {
  return {
    code: "SC4009",
    message: `contract sidecar: ${detail}`,
    loc,
    hint:
      hint ??
      "the sidecar's type table speaks a closed vocabulary (bool, number, string/Uint8Array, optional, arrays, " +
        "named records, string-literal-union enums, and kind-tagged unions of object literals) read from the entry " +
        "module's exported declarations in source order",
  };
}

/** SC4010 — a tabled or designated type's members gather from MORE THAN
 * ONE declaration site (interface merging, module augmentation, a
 * same-name exported declaration in another module): the merged member
 * order is a checker implementation detail no sidecar consumer can
 * reproduce from source, and declaration order IS the wire contract. The
 * teaching names every contributing site. */
export function libSidecarMergedDiag(
  name: string,
  sites: readonly string[],
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC4010",
    message: `contract sidecar: '${name}' gathers members from ${sites.length} declaration sites (${sites.join(", ")}) — a tabled type's order must derive from ONE declaration site`,
    loc,
    hint:
      `merged declaration order is a checker implementation detail that no sidecar consumer can reproduce from source — ` +
      `collapse '${name}' into a single declaration and delete or rename the other site(s): ${sites.join(", ")}`,
  };
}

/** SC4011 — a conditional or mapped type produces a tabled or designated
 * type: type-level computation has no author-visible declaration order,
 * so its member order cannot be the wire contract. */
export function libSidecarComputedDiag(
  name: string,
  which: "conditional" | "mapped",
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC4011",
    message: `contract sidecar: '${name}' is produced by a ${which} type — a tabled or designated type needs literal, declaration-ordered members`,
    loc,
    hint:
      "table and arm order is wire contract read from the declaration site, and a computed type's member order is " +
      "checker evaluation, not source — spell the union's arms (or the record's fields) literally in one declaration",
  };
}
/** SC4012 — the library-mode host-contract violation trap a generated
 * entry wrapper raises when an inbound value falls outside its marshalling
 * class's f64-exact range: a bytes buffer's declared length past 2^53−1
 * (no real buffer), or an i64/u64 parameter past ±(2^53−1) (ask 4 — the
 * value cannot ride f64 exactly, and implicit rounding is a coercion the
 * author never wrote). In both shapes the host and the library disagree
 * about the call contract. A RUNTIME code, never a compile-time refusal:
 * it rides the structured trap-teaching message (library/trap-teaching.ts)
 * the wrapper delivers through the panic sink, alongside the trapping
 * export's C symbol and the profile's teaching and remediation text for
 * this code when the profile supplies them. */
export const LIB_INBOUND_BYTES_TRAP_CODE = "SC4012";

/** SC4013–SC4019 — the library-mode runtime detected-trap family. RUNTIME
 * codes like SC4012, never compile-time refusals: every trap the runtime
 * DETECTS in library mode reaches the panic sink as a structured
 * trap-teaching message (library/trap-teaching.ts's encoding), assembled by
 * the library trap funnel (scr_library.c) with the baseline human line
 * unchanged as field 0, one of these codes, and the trapping entry's
 * symbol; a profile may overlay teaching/remediation text per code through
 * the program TU's overlay table. The kinds are the runtime's ACTUAL trap
 * sites, classified by the funnel over the sites' message conventions:
 *
 *   SC4013  escaped exception at an entry (the "Uncaught ..." renderer,
 *           scr_library_check_exc — declared entries do not throw)
 *   SC4014  range trap ("scriptc: RangeError: ...": array/typed-array
 *           index out of bounds, pop() on empty, invalid count value)
 *   SC4015  type trap ("scriptc: TypeError: ...": a keyed read miss on a
 *           result type that cannot say undefined)
 *   SC4016  syntax trap ("scriptc: SyntaxError: ...": invalid regular
 *           expression at runtime construction)
 *   SC4017  out of memory ("scriptc: out of memory")
 *   SC4018  internal invariant failure ("scriptc: internal error: ...")
 *   SC4019  other detected trap (the family's residual: environment
 *           failures like getcwd/os lookups, unsupported regex
 *           operations, circular-structure conversion, the RC audit)
 *   SC4025  host callback invoked before registration ("scriptc: library
 *           callback ...": compiled code reached a profile-declared
 *           callback channel the host never registered through the
 *           profile's callback_register_symbol — a host-contract story
 *           like SC4012, but the trap site is inside compiled code, so
 *           the funnel assembles it and field 2 names the entry the
 *           host called)
 *   SC4026  library ABI entry invoked from a host callback ("scriptc:
 *           library entry ..."): the callback-time guard poisons the
 *           affected instance and the funnel assembles the attempted inner
 *           ABI symbol in field 2
 *
 * There is no arithmetic/div-by-zero kind: JS division never traps, so the
 * runtime has no such site. The list here is the compile-time face of the
 * family (profile overlay filtering); the funnel's classification table in
 * scr_library.c is the runtime face — keep the two in step. */
export const LIB_RUNTIME_TRAP_CODES = [
  "SC4013",
  "SC4014",
  "SC4015",
  "SC4016",
  "SC4017",
  "SC4018",
  "SC4019",
  "SC4025",
  "SC4026",
] as const;

/** SC4024 — a host-callback reference the profile cannot serve. Library
 * mode maps signature-only ambient function declarations onto the
 * profile's declared callback channels (the outbound seam: compiled code
 * delivers bytes and scalars to the embedder synchronously). When the
 * profile declares ANY callback, a call of a program-authored
 * signature-only declaration that names no channel — or whose TypeScript
 * signature does not fit the channel's declared classes — is a refusal,
 * never an inert ReferenceError lowering: the author reached for the
 * host seam and the profile does not provide it. Decorated with the
 * profile's SC4024 teaching text like every library refusal. */
export function libCallbackDiag(name: string, detail: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC4024",
    message: `library callback '${name}' cannot be compiled: ${detail}`,
    loc,
    hint:
      "profile-declared callbacks are the library's outbound seam: declare the channel in the profile's " +
      "'callbacks' array (name, params, returns) and keep the ambient TypeScript signature on the callback " +
      "marshalling classes — params f64/bool/string/bytes and the u8/u32/i32 plumbing classes, " +
      "returns f64/bool/u8/u32/i32/void; the host registers an implementation through the profile's " +
      "abi.callback_register_symbol before calling any entry that can reach the channel",
  };
}

export function libNpmIneligibleDiag(pkg: string, reason: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC4020",
    message: `library mode compiles npm packages statically or not at all, and '${pkg}' cannot compile statically: ${reason}`,
    loc,
    hint: "vendor compilable code from the package as project modules, or drop the dependency",
  };
}

/** SC4021/SC4022/SC4023 — the ask-4 integer-boundary refusals, one code
 * per failed obligation (the §2.4 check order picks exactly one). Every
 * refusal carries the teaching triple: the SLOT (its sidecar slot path +
 * the declared class), the FAILED OBLIGATION with the observed evidence
 * (`detail` — the proven range, the may-be-NaN finding, or the spelling
 * and its f64 read-back), and the AUTHOR'S FIX (`fix` — the concrete
 * edit that states intent), anchored at the offending expression.
 * Profile teachings ride any of the three codes as the attributed note
 * via the shared decoration pass. */
export function libIntBoundaryDiag(
  path: string,
  cls: "i64" | "u64",
  obligation: "representability" | "wholeness" | "range",
  detail: string,
  fix: string,
  loc: SrcLoc,
): ScrDiagnostic {
  const code =
    obligation === "representability" ? "SC4021" : obligation === "wholeness" ? "SC4022" : "SC4023";
  return {
    code,
    message: `integer slot '${path}' (${cls}) cannot be proven — ${obligation} failed: ${detail}`,
    loc,
    hint: fix,
  };
}

export function iceDiag(message: string, loc: SrcLoc): ScrDiagnostic {
  // An invariant that failed without a message still has to say that it did:
  // "internal compiler error:  — please report this" reads like a truncation.
  const detail = message.trim() === "" ? "a compiler invariant failed without a message" : message;
  return {
    code: "SC9001",
    message: `internal compiler error: ${detail} — please report this`,
    loc,
  };
}
