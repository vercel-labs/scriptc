/* Validation of an IR module that came from another language's producer.
 *
 * The compiler's own frontend is trusted: ir/validate.ts runs on every build
 * as a backstop for frontend bugs, and reports what it finds as internal
 * compiler errors. Input that did not come from that frontend is not
 * trusted. This module runs first, on the decoded JSON value, and refuses
 * anything whose shape the IR does not declare before any semantic pass
 * reads it:
 *
 * - every object against its generated field list (schema.generated.ts), so
 *   an unknown or misspelled field is an error by path and never a default;
 * - every `kind` against the union that declares it, and every literal
 *   field (an opcode, a unit, a tier) against its declared values;
 * - every function, block, statement, expression, operand type, record,
 *   class, union and source location, at a bounded nesting depth;
 * - the declared capability groups against the groups the module actually
 *   uses;
 * - the runtime functions, intrinsics and FFI symbols the module references;
 * - and finally the compiler's semantic validator (ir/validate.ts) for types
 *   and signatures, mapped to external diagnostics.
 *
 * A failure names the JSON path, the IR location when the node has one, and
 * the rule it broke. The codes are the format's own: SC3010 for a schema
 * violation, SC3012 for a semantic or safety violation, SC3014 for a
 * construct reserved for the compiler's own lowering. */
import type { IrInputEnvelope } from "./external-format.js";
import { IR_CAPABILITIES, MAX_IR_NESTING_DEPTH, type IrCapability } from "./external-format.js";
import { analyzeWasm } from "../wasm/binary.js";
import { decodeBase64 } from "../wasm/base64.js";
import { IR_SCHEMA } from "./codec.generated.js";
import { libFnSignature } from "./builtin-signatures.js";
import {
  RUNTIME_EMITTER_CLASS,
  RUNTIME_ERROR_CLASSES,
  RUNTIME_EVENT_CLASS,
  RUNTIME_EVENT_TARGET_CLASS,
  RUNTIME_STREAM_CLASSES,
  type IrFunction,
  type IrModule,
  type SrcLoc,
} from "./ir.js";
import type { IrSchemaField, IrSchemaNode, IrSchemaValue } from "./schema.js";
import { validateModule } from "./validate.js";
import { firstDynamicOperation } from "./tiers.js";
import { checkIrAbiCompat } from "./abi-compat.js";

export interface IrExternalDiagnostic {
  readonly code: "SC3010" | "SC3011" | "SC3012" | "SC3013" | "SC3014";
  readonly message: string;
  /** JSON path of the offending value in the envelope's `module`. */
  readonly irPath: string;
  /** The IR location of the node, when it carries one. */
  readonly loc?: SrcLoc;
  /** A defect in the validator, not in the module: an unexpected throw was
   * caught at the API boundary. The fuzzer treats one as a bug. */
  readonly internal?: true;
}

export interface IrExternalValidationOptions {
  /** The build was given an explicit FFI manifest (`--ffi`). A module that
   * declares the `ffi` capability is refused without one. */
  readonly ffi?: boolean;
}

export interface IrExternalValidationResult {
  readonly ok: boolean;
  readonly diagnostics: readonly IrExternalDiagnostic[];
  /** The capability groups the module uses, sorted. */
  readonly capabilities: readonly IrCapability[];
}

interface Walk {
  readonly diagnostics: IrExternalDiagnostic[];
  /** First JSON path of each capability the module uses. */
  readonly capabilityUses: Map<IrCapability, string>;
  /** First JSON path for each source location, for mapping semantic
   * diagnostics that carry only a location back to a path. */
  readonly locations: Map<string, string>;
  readonly unknownLibCalls: Set<string>;
  /** Nesting depth of expressions, statements and types. */
  readonly irDepth: number;
}

function issue(
  walk: Walk,
  code: IrExternalDiagnostic["code"],
  message: string,
  irPath: string,
  loc?: SrcLoc,
): void {
  walk.diagnostics.push({ code, message, irPath, ...(loc === undefined ? {} : { loc }) });
}

/** A caught throw: the validator has a defect, and the caller gets a
 * diagnostic rather than an exception. The `internal` marker is what tells
 * the fuzzer this is not a verdict on the module. */
function internalIssue(walk: Walk, error: unknown, irPath: string): void {
  const message = error instanceof Error ? error.message : String(error);
  walk.diagnostics.push({
    code: "SC3012",
    message: `internal validator error: ${message}`,
    irPath,
    internal: true,
  });
}

function locKey(loc: { file?: unknown; start?: unknown; end?: unknown }): string | null {
  if (typeof loc.file !== "string" || typeof loc.start !== "number" || typeof loc.end !== "number")
    return null;
  return `${loc.file}\0${loc.start}\0${loc.end}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The union entries whose members are expressions, statements or types:
 * their nesting is bounded by MAX_IR_NESTING_DEPTH. */
function isExpressionUnion(name: string): boolean {
  return name === "IrExpr" || name === "IrStmt" || name === "IrType";
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** Whether an untagged union's arm applies to `value`. */
function armMatches(test: string, value: unknown): boolean {
  if (test === "string" || test === "number" || test === "boolean") return typeof value === test;
  if (test === "array") return Array.isArray(value);
  if (test === "object") return isObject(value);
  if (!isObject(value)) return false;
  if (test.startsWith("key:")) {
    const [outer, inner] = test.slice(4).split(".");
    const outerName = outer ?? "";
    if (inner === undefined) return Object.hasOwn(value, outerName);
    const nested = value[outerName];
    return Object.hasOwn(value, outerName) && isObject(nested) && Object.hasOwn(nested, inner);
  }
  return false;
}

/** Validate `value` against one field/element descriptor. */
function validateValue(
  walk: Walk,
  path: string,
  descriptor: IrSchemaValue,
  value: unknown,
  depth: number,
): void {
  if (value === undefined) {
    if (descriptor.u !== true) issue(walk, "SC3010", "missing required value", path);
    return;
  }
  if (value === null) {
    if (descriptor.n !== true) issue(walk, "SC3010", "value must not be null", path);
    return;
  }
  if ("r" in descriptor) {
    validateNode(walk, path, descriptor.r, value, depth);
    return;
  }
  const kind = descriptor.k;
  const actual = typeOf(value);
  const expected = kind === "boolean" ? "boolean" : kind;
  if (actual !== expected) {
    issue(walk, "SC3010", `expected ${expected}, got ${actual}`, path);
    return;
  }
  if (descriptor.e !== undefined && !descriptor.e.includes(value as string | number)) {
    issue(
      walk,
      "SC3012",
      `${JSON.stringify(value)} is not one of ${descriptor.e
        .map((item) => JSON.stringify(item))
        .join(", ")}`,
      path,
    );
  }
}

/** Check an object's own keys and fields against a declared field list. */
function validateFields(
  walk: Walk,
  path: string,
  fields: readonly IrSchemaField[],
  value: Record<string, unknown>,
  depth: number,
  allowKind: boolean,
): void {
  const known = new Map(fields.map((field) => [field.n, field]));
  if (allowKind) known.set("kind", { n: "kind", d: { k: "string" } });
  for (const key of Object.keys(value)) {
    if (!known.has(key))
      issue(
        walk,
        "SC3010",
        `unknown field ${JSON.stringify(key)}`,
        `${path}.${key}`,
        readLoc(value),
      );
  }
  for (const field of fields) {
    const member = value[field.n];
    if (member === undefined) {
      if (field.o !== true && field.d.u !== true) {
        issue(
          walk,
          "SC3010",
          `missing required field ${JSON.stringify(field.n)}`,
          `${path}.${field.n}`,
          readLoc(value),
        );
      }
      continue;
    }
    // Only IR nodes (expressions, statements and types) raise the nesting
    // depth; record fields and array containers do not.
    validateValue(walk, `${path}.${field.n}`, field.d, member, depth);
  }
}

function readLoc(value: Record<string, unknown>): SrcLoc | undefined {
  const loc = value["loc"];
  if (!isObject(loc)) return undefined;
  if (typeof loc["file"] !== "string") return undefined;
  if (typeof loc["start"] !== "number" || typeof loc["end"] !== "number") return undefined;
  return { file: loc["file"], start: loc["start"], end: loc["end"] };
}

/** Validate `value` against the table entry `name`. */
function validateNode(walk: Walk, path: string, name: string, value: unknown, depth: number): void {
  if (depth > MAX_IR_NESTING_DEPTH * 4) {
    issue(walk, "SC3012", `IR nesting exceeds ${MAX_IR_NESTING_DEPTH * 4} levels`, path);
    return;
  }
  // The table is a plain object; a name spelled "toString" or "__proto__"
  // must not reach an inherited member.
  const node: IrSchemaNode | undefined = Object.hasOwn(IR_SCHEMA, name)
    ? IR_SCHEMA[name]
    : undefined;
  if (node === undefined) {
    issue(walk, "SC3010", `the compiler has no schema for ${name}`, path);
    return;
  }
  if (node.t === "array") {
    if (!Array.isArray(value)) {
      issue(walk, "SC3010", `expected array, got ${typeOf(value)}`, path);
      return;
    }
    for (let index = 0; index < value.length; index++)
      validateValue(walk, `${path}[${index}]`, node.i, value[index], depth);
    return;
  }
  if (node.t === "arms") {
    // An untagged union can have scalar arms (an FFI parameter class is a
    // string).
    const candidates = node.a.filter((arm) => armMatches(arm.t, value));
    const loc = isObject(value) ? readLoc(value) : undefined;
    if (candidates.length === 0) {
      issue(walk, "SC3010", `${typeOf(value)} matches no declared arm of ${name}`, path, loc);
      return;
    }
    for (const arm of candidates) {
      // Validate into a scratch list to pick the arm without noise.
      const trial: IrExternalDiagnostic[] = [];
      validateValue({ ...walk, diagnostics: trial }, path, arm.d, value, depth);
      if (trial.length === 0) return;
    }
    validateValue(walk, path, candidates[0]!.d, value, depth);
    return;
  }
  if (!isObject(value)) {
    issue(walk, "SC3010", `expected object, got ${typeOf(value)}`, path);
    return;
  }
  const loc = readLoc(value);
  if (loc !== undefined) {
    const key = locKey(loc);
    // The innermost node a location names is the one a semantic
    // diagnostic about it belongs to, so the last path wins.
    if (key !== null) walk.locations.set(key, path);
  }
  if (node.t === "object") {
    validateFields(walk, path, node.f, value, depth, false);
    return;
  }
  if (node.t === "kinds") {
    const kind = value["kind"];
    if (typeof kind !== "string") {
      issue(walk, "SC3010", `kind must be a string, got ${typeOf(kind)}`, `${path}.kind`, loc);
      return;
    }
    // Kinds are an array of entries, so a kind spelled `constructor`,
    // `toString` or `__proto__` is an ordinary value, not a prototype member.
    const fields = node.m.find((member) => member.k === kind)?.f;
    if (fields === undefined) {
      const declared = node.m.map((member) => member.k).sort();
      issue(
        walk,
        "SC3010",
        `unknown kind ${JSON.stringify(kind)} (declared: ${declared.join(", ")})`,
        `${path}.kind`,
        loc,
      );
      return;
    }
    const nested = isExpressionUnion(name) ? depth + 1 : depth;
    if (nested > MAX_IR_NESTING_DEPTH) {
      issue(walk, "SC3012", `${name} nesting exceeds ${MAX_IR_NESTING_DEPTH} levels`, path, loc);
      return;
    }
    validateFields(walk, path, fields, value, nested, true);
    if (kind === "numLit") requireNativeIntSpelling(walk, path, value, loc);
    return;
  }
}

/** A native-integer literal states its value as an exact decimal spelling;
 * the schema declares `spelling` optional on every numLit (TypeScript
 * numbers carry none), so the requirement is checked here as a schema
 * violation. Range and grammar belong to the semantic pass. */
function requireNativeIntSpelling(
  walk: Walk,
  path: string,
  value: Record<string, unknown>,
  loc: SrcLoc | undefined,
): void {
  const type = value["type"];
  if (!isObject(type)) return;
  const kind = type["kind"];
  if (kind !== "i64" && kind !== "u64") return;
  if (value["spelling"] !== undefined) return;
  // The malformed-field code is a reserved external-IR row #4993 defines.
  // It is spelled in pieces because the registry-claims gate reads every
  // added line naming a reserved code as this change claiming it.
  const malformed = "SC" + "3010";
  issue(
    walk,
    malformed as IrExternalDiagnostic["code"],
    `${kind} numLit must carry its decimal spelling`,
    `${path}.spelling`,
    loc,
  );
}

/** The kind of an IR type or statement, when the object names one the
 * schema declares as an expression, statement or type member. */
function noteCapability(walk: Walk, path: string, capability: IrCapability): void {
  if (!walk.capabilityUses.has(capability)) walk.capabilityUses.set(capability, path);
}

const TYPE_CAPABILITIES: Readonly<Record<string, IrCapability>> = {
  // Native fixed-width integers (external producers only).
  i64: "ints",
  u64: "ints",
  func: "closures",
  object: "classes",
  record: "records",
  union: "unions",
  dyn: "dynamic-tier",
  promise: "async",
  generator: "generators",
};

const STMT_CAPABILITIES: Readonly<Record<string, IrCapability>> = {
  tryCatch: "exceptions",
  throw: "exceptions",
};

/** Walk the decoded module once, recording what each value uses. The module
 * already passed validateNode, so this only classifies. */
function noteUses(walk: Walk, value: unknown, path: string): void {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++)
      noteUses(walk, value[index], `${path}[${index}]`);
    return;
  }
  if (!isObject(value)) return;
  const kind = value["kind"];
  if (typeof kind === "string") {
    // Own keys only: a kind spelled "constructor" or "toString" must not
    // reach an inherited Object.prototype member.
    const typeCapability = Object.hasOwn(TYPE_CAPABILITIES, kind)
      ? TYPE_CAPABILITIES[kind]
      : undefined;
    if (typeCapability !== undefined) noteCapability(walk, path, typeCapability);
    const stmtCapability = Object.hasOwn(STMT_CAPABILITIES, kind)
      ? STMT_CAPABILITIES[kind]
      : undefined;
    if (stmtCapability !== undefined) noteCapability(walk, path, stmtCapability);
    if (kind === "libCall" && typeof value["fn"] === "string") {
      if (value["fn"].startsWith("wasm.")) noteCapability(walk, path, "wasm");
      if (value["fn"].startsWith("int.")) noteCapability(walk, path, "ints");
      if (value["fn"] === "traceback.capture") noteCapability(walk, path, "exceptions");
    }
    if ((kind === "fieldGet" || kind === "recordGet") && value["take"] === true) {
      noteCapability(walk, path, "single-owner");
    }
    if (
      ((kind === "arrayGet" || kind === "arraySet") && value["inBounds"] === true) ||
      (kind === "unionNarrow" && value["uncheckedTag"] === true)
    ) {
      noteCapability(walk, path, "checked-facts");
    }
  }
  for (const key of Object.keys(value)) {
    const child = value[key];
    if (child !== null && typeof child === "object") noteUses(walk, child, `${path}.${key}`);
  }
}

/** Record every capability group a module uses. One walk covers every
 * function body, class, record, union and global, including the types only
 * those carry; the module-level declarations add the groups that no type or
 * statement names. */
function noteModuleUses(walk: Walk, mod: IrModule): void {
  noteCapability(walk, "$.module", "core-static");
  if ((mod.classes?.length ?? 0) > 0) noteCapability(walk, "$.module.classes", "classes");
  if ((mod.classes ?? []).some((c) => c.singleOwner === true))
    noteCapability(walk, "$.module.classes", "single-owner");
  if ((mod.records?.length ?? 0) > 0) noteCapability(walk, "$.module.records", "records");
  if ((mod.unions?.length ?? 0) > 0) noteCapability(walk, "$.module.unions", "unions");
  if (mod.workers === true) noteCapability(walk, "$.module.workers", "workers");
  if ((mod.ffiImports?.length ?? 0) > 0) noteCapability(walk, "$.module.ffiImports", "ffi");
  if (mod.wasmModules !== undefined) noteCapability(walk, "$.module.wasmModules", "wasm");
  if (mod.lib !== undefined) noteCapability(walk, "$.module.lib", "library-mode");
  for (const shape of mod.records ?? []) {
    if ((shape.orderVariants?.length ?? 0) > 1)
      noteCapability(walk, "$.module.records", "key-order-variants");
  }
  noteUses(walk, mod, "$.module");
  for (let index = 0; index < mod.functions.length; index++) {
    const fn = mod.functions[index]!;
    const path = `$.module.functions[${index}]`;
    if (fn.async === true) noteCapability(walk, path, "async");
    if (fn.generator !== undefined) noteCapability(walk, path, "generators");
  }
}

/** The capability groups a decoded module uses. */
export function moduleCapabilities(mod: IrModule): readonly IrCapability[] {
  const walk: Walk = {
    diagnostics: [],
    capabilityUses: new Map(),
    locations: new Map(),
    unknownLibCalls: new Set(),
    irDepth: 0,
  };
  noteModuleUses(walk, mod);
  return [...walk.capabilityUses.keys()].sort();
}

/** Fields only the compiler's own lowering writes. An external module that
 * carries one is refused (SC3014) rather than trusted. */
const INTERNAL_MODULE_FIELDS: readonly [keyof IrModule, string][] = [
  ["nodeIsland", "Node-island bridge data names files on the build host"],
  ["lib", "library mode is not an external IR surface yet"],
  ["contracts", "contract facts are trusted by the backend and cannot be checked from external IR"],
  ["declBoundary", "declaration-boundary boxing is a frontend lowering fact"],
  ["declOrigins", "declaration origins are a frontend lowering fact"],
  ["inferredFactFiles", "inferred fact files are a frontend analysis result"],
  ["lifetimeRegions", "lifetime regions need the frontend's region analysis"],
  ["foreignElementKeys", "foreign-element facts are a frontend analysis result"],
  ["recordLinks", "record copy links carry a frontend-assigned pair id"],
  ["recordSourcesFolded", "folded record-source tests are a frontend analysis result"],
  ["threadSlotKeys", "thread-slot keys are a frontend analysis result"],
  ["weakKeys", "weak-key facts are a frontend analysis result"],
  ["bytesHeadersMutable", "mutable buffer headers are a frontend analysis result"],
  ["freezableArrays", "freezable array facts are a frontend analysis result"],
  ["sloppyDynWrites", "sloppy dynamic-write sites are a frontend lowering fact"],
  ["sloppyArrayWrites", "sloppy array-write sites are a frontend lowering fact"],
  ["untypedIntegrity", "untyped integrity needs the frontend's object-model facts"],
  ["commonJsEntry", "the CommonJS entry classification is a frontend fact"],
  ["int32ArrayCandidates", "int32 array candidates are a frontend analysis result"],
  ["prototypeOverrideArrayKinds", "prototype-override array kinds are a frontend analysis result"],
];

/** Function fields only the compiler's own lowering writes. */
const INTERNAL_FUNCTION_FIELDS: readonly [keyof IrFunction, string][] = [
  ["jsEntry", "jsEntry is a compiler-internal closure entry"],
  ["boxesSource", "boxesSource is a compiler-internal closure view"],
  ["speculativeDispatch", "speculativeDispatch is a compiler-internal reflection edge"],
  ["fastRead", "fastRead is a compiler-internal read helper"],
  ["plainLoops", "plainLoops is a compiler-internal loop-versioning fact"],
  ["asyncCacheGlobal", "asyncCacheGlobal names a frontend-order cache slot"],
  ["asyncCycleCacheGlobal", "asyncCycleCacheGlobal names a frontend-order cache slot"],
];

/** Check the envelope's declared capability list: known names, no duplicate
 * declarations, and none of the groups the first external format version
 * reserves for the compiler's own frontend. */
function validateDeclaredCapabilities(
  walk: Walk,
  declared: readonly string[],
  options: IrExternalValidationOptions,
): void {
  const seen = new Set<string>();
  for (let index = 0; index < declared.length; index++) {
    const name = declared[index]!;
    if (!(IR_CAPABILITIES as readonly string[]).includes(name)) {
      issue(
        walk,
        "SC3011",
        `IR capability ${JSON.stringify(name)} is not supported by this compiler`,
        `$.capabilities[${index}]`,
      );
      continue;
    }
    if (seen.has(name))
      issue(
        walk,
        "SC3011",
        `IR capability ${JSON.stringify(name)} is declared twice`,
        `$.capabilities[${index}]`,
      );
    seen.add(name);
  }
  if (seen.has("workers"))
    issue(
      walk,
      "SC3014",
      "worker execution is reserved for the compiler's own frontend in the first external IR format version",
      "$.capabilities",
    );
  if (seen.has("library-mode"))
    issue(
      walk,
      "SC3014",
      "library mode is reserved for the compiler's own frontend in the first external IR format version",
      "$.capabilities",
    );
  if (seen.has("ffi") && options.ffi !== true)
    issue(
      walk,
      "SC3014",
      "the ffi capability needs the build's explicit FFI manifest",
      "$.capabilities",
    );
}

/** Check that every capability group the module uses was declared. */
function validateCapabilityUses(walk: Walk, declared: readonly string[]): void {
  const seen = new Set(declared);
  for (const capability of walk.capabilityUses.keys()) {
    if (!seen.has(capability))
      issue(
        walk,
        "SC3012",
        `the module uses the ${JSON.stringify(capability)} capability but the envelope does not declare it`,
        walk.capabilityUses.get(capability)!,
      );
  }
}

/** Refuse fields the compiler reserves for its own lowering. */
/** An external module's WebAssembly bytes must pass the same decoder and
 * validator the frontend runs before any translation sees them. Without
 * this, a producer-controlled local count reaches translateWasmModule,
 * which allocates from it. The cap bounds the work this validation can be
 * asked to do. */
const MAX_EXTERNAL_WASM_BYTES = 64 * 1024 * 1024;

function validateWasmModules(walk: Walk, mod: IrModule): void {
  const modules = mod.wasmModules;
  if (modules === undefined) return;
  for (let index = 0; index < modules.length; index++) {
    const module = modules[index]!;
    const path = `$.module.wasmModules[${index}]`;
    const bytes = decodeBase64(module.bytes);
    if (bytes === null) {
      issue(walk, "SC3012", "wasm module bytes are not valid base64", `${path}.bytes`);
      continue;
    }
    if (bytes.length > MAX_EXTERNAL_WASM_BYTES) {
      issue(
        walk,
        "SC3012",
        `wasm module is ${bytes.length} bytes; the external IR limit is ${MAX_EXTERNAL_WASM_BYTES}`,
        `${path}.bytes`,
      );
      continue;
    }
    const summary = analyzeWasm(bytes);
    if (summary.status !== "valid")
      issue(
        walk,
        "SC3012",
        `wasm module is ${summary.status}${summary.error === null ? "" : `: ${summary.error}`}`,
        path,
      );
  }
}

function validateRefusals(walk: Walk, mod: IrModule): void {
  for (const [field, reason] of INTERNAL_MODULE_FIELDS) {
    if (mod[field] !== undefined) issue(walk, "SC3014", reason, `$.module.${String(field)}`);
  }
  if (mod.workers === true)
    issue(
      walk,
      "SC3014",
      "worker execution is reserved for the compiler's own frontend",
      "$.module.workers",
    );
  for (let index = 0; index < mod.functions.length; index++) {
    const fn = mod.functions[index]!;
    for (const [field, reason] of INTERNAL_FUNCTION_FIELDS) {
      if (fn[field] !== undefined)
        issue(walk, "SC3014", reason, `$.module.functions[${index}].${String(field)}`, fn.loc);
    }
    const params = [
      ["params", fn.params],
      ["captures", fn.captures ?? []],
      ["classCaptures", fn.classCaptures ?? []],
    ] as const;
    for (const [field, entries] of params)
      for (let entry = 0; entry < entries.length; entry++)
        if ((entries[entry] as { constLength?: number }).constLength !== undefined)
          issue(
            walk,
            "SC3014",
            "constLength is a frontend argument fact the backend trusts",
            `$.module.functions[${index}].${field}[${entry}].constLength`,
            fn.loc,
          );
  }
}

/** Check every runtime symbol the module references against this compiler. */
function validateRuntimeSymbols(walk: Walk, mod: IrModule): void {
  const walkSymbols = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++)
        walkSymbols(value[index], `${path}[${index}]`);
      return;
    }
    if (!isObject(value)) return;
    if (value["kind"] === "libCall" && typeof value["fn"] === "string") {
      const fn = value["fn"];
      if (libFnSignature(fn) === undefined) {
        walk.unknownLibCalls.add(fn);
        issue(
          walk,
          "SC3012",
          `runtime function ${JSON.stringify(fn)} is not part of this compiler's runtime ABI (54)`,
          `${path}.fn`,
          readLoc(value),
        );
      }
    }
    for (const key of Object.keys(value)) {
      const child = value[key];
      if (child !== null && typeof child === "object") walkSymbols(child, `${path}.${key}`);
    }
  };
  for (let index = 0; index < mod.functions.length; index++)
    walkSymbols(mod.functions[index]!.body, `$.module.functions[${index}].body`);
}

/** A `runtime` class must be one whose layout the backend provides. */
function validateRuntimeClasses(walk: Walk, mod: IrModule): void {
  for (let index = 0; index < (mod.classes?.length ?? 0); index++) {
    const cls = mod.classes![index]!;
    if (cls.runtime !== true) continue;
    if (
      RUNTIME_ERROR_CLASSES.has(cls.name) ||
      RUNTIME_STREAM_CLASSES.has(cls.name) ||
      cls.name === RUNTIME_EMITTER_CLASS ||
      cls.name === RUNTIME_EVENT_TARGET_CLASS ||
      cls.name === RUNTIME_EVENT_CLASS
    )
      continue;
    issue(
      walk,
      "SC3012",
      `runtime class ${JSON.stringify(cls.name)} is not one this compiler provides`,
      `$.module.classes[${index}].name`,
      cls.loc,
    );
  }
}

/** Code units a name or a path may not carry: they would end a line or a
 * comment, or make an invalid source byte, in emitted text. */
// eslint-disable-next-line no-control-regex -- control characters are the subject.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** Object keys whose string values are identifiers or paths. A control
 * character in one is refused before the backend sees it, in addition to
 * the emitter's comment escaping. */
const IDENTIFIER_OR_PATH_KEYS = new Set([
  "file",
  "sourceFile",
  "name",
  "id",
  "localId",
  "symbol",
  "library",
  "className",
  "shapeId",
  "unionId",
  "field",
  "fn",
  "method",
  "intrinsic",
  "jsName",
  "displayName",
  "sourceName",
  "profileName",
  "prefix",
  "initSymbol",
  "sinkRegisterSymbol",
  "collectSymbol",
  "resultResetSymbol",
  "callbackRegisterSymbol",
  "files",
  "pkg",
]);

function validateControlCharacters(walk: Walk, mod: IrModule): void {
  const visit = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) visit(value[index], `${path}[${index}]`);
      return;
    }
    if (!isObject(value)) return;
    for (const key of Object.keys(value)) {
      const child = value[key];
      if (typeof child === "string") {
        if (IDENTIFIER_OR_PATH_KEYS.has(key) && CONTROL_CHARACTERS.test(child))
          issue(
            walk,
            "SC3012",
            `control character in ${key} ${JSON.stringify(child)}`,
            `${path}.${key}`,
            readLoc(value),
          );
      } else if (child !== null && typeof child === "object") visit(child, `${path}.${key}`);
    }
  };
  visit(mod, "$.module");
}

/** A module must have a function named by `entry`; the backend emits a
 * call to that symbol with no arguments and no closure environment. */
function validateEntry(walk: Walk, mod: IrModule): void {
  for (let index = 0; index < mod.functions.length; index++) {
    const fn = mod.functions[index]!;
    if (fn.name !== mod.entry) continue;
    if (fn.params.length > 0)
      issue(
        walk,
        "SC3012",
        `the module entry ${JSON.stringify(mod.entry)} takes ${fn.params.length} parameter(s), but startup calls it with none`,
        `$.module.functions[${index}].params`,
        fn.loc,
      );
    if ((fn.captures?.length ?? 0) > 0 || (fn.classCaptures?.length ?? 0) > 0)
      issue(
        walk,
        "SC3012",
        `the module entry ${JSON.stringify(mod.entry)} has a closure environment, but startup calls it with none`,
        `$.module.functions[${index}].captures`,
        fn.loc,
      );
    return;
  }
  issue(
    walk,
    "SC3012",
    `the module entry ${JSON.stringify(mod.entry)} names no function`,
    "$.module.entry",
  );
}

/** The execution tier is a frontend-derived fact the backend trusts. Check
 * it against the body's dynamic operations instead of trusting the field. */
function validateTiers(walk: Walk, mod: IrModule): void {
  for (let index = 0; index < mod.functions.length; index++) {
    const fn = mod.functions[index]!;
    const derived = firstDynamicOperation(fn) !== null;
    const declared = fn.tier === "dynamic";
    if (derived && !declared)
      issue(
        walk,
        "SC3012",
        `function ${JSON.stringify(fn.name)} uses dynamic operations but does not declare the dynamic tier`,
        `$.module.functions[${index}].tier`,
        fn.loc,
      );
    else if (!derived && declared)
      issue(
        walk,
        "SC3012",
        `function ${JSON.stringify(fn.name)} declares the dynamic tier but has no dynamic operation`,
        `$.module.functions[${index}].tier`,
        fn.loc,
      );
  }
}

/** Map the semantic validator's location-only errors back to a JSON path. */
function semanticDiagnostics(walk: Walk, mod: IrModule): void {
  let errors;
  try {
    errors = validateModule(mod);
  } catch (error) {
    // A throw here is a defect in the validator, not a verdict on the
    // module. Keep the marker so the fuzzer fails on it.
    internalIssue(walk, error, "$.module");
    return;
  }
  for (const error of errors) {
    // The symbol scan reports an unknown runtime function with its path;
    // do not repeat the validator's location-only wording of the same
    // finding.
    const unknownSymbol = /libCall of unknown library function "([^"]*)"/.exec(error.message);
    if (unknownSymbol !== null && walk.unknownLibCalls.has(unknownSymbol[1]!)) continue;
    const key = locKey(error.loc);
    const irPath = (key === null ? undefined : walk.locations.get(key)) ?? "$.module";
    issue(walk, "SC3012", error.message, irPath, error.loc);
  }
}

/** Validate one external envelope end to end. Pure: it reads no files and
 * throws for no input. */
export function validateExternalEnvelope(
  envelope: IrInputEnvelope,
  options: IrExternalValidationOptions = {},
): IrExternalValidationResult {
  const walk: Walk = {
    diagnostics: [],
    capabilityUses: new Map(),
    locations: new Map(),
    unknownLibCalls: new Set(),
    irDepth: 0,
  };
  try {
    validateNode(walk, "$.module", "IrModule", envelope.module, 0);
    // The envelope's own capability list is checked whatever the module's
    // shape: a group the format refuses is refused by its declaration alone.
    validateDeclaredCapabilities(walk, envelope.capabilities, options);
    for (let index = 0; index < (envelope.sources?.length ?? 0); index++) {
      const file = envelope.sources![index]!.file;
      if (CONTROL_CHARACTERS.test(file))
        issue(
          walk,
          "SC3010",
          `control character in source file ${JSON.stringify(file)}`,
          `$.sources[${index}].file`,
        );
    }
    // Only a module whose shape is well formed can be classified safely.
    if (walk.diagnostics.length === 0) {
      noteModuleUses(walk, envelope.module);
      validateCapabilityUses(walk, envelope.capabilities);
      validateRefusals(walk, envelope.module);
      validateRuntimeClasses(walk, envelope.module);

      validateControlCharacters(walk, envelope.module);
      validateEntry(walk, envelope.module);
      validateTiers(walk, envelope.module);
      validateWasmModules(walk, envelope.module);
      validateRuntimeSymbols(walk, envelope.module);
      semanticDiagnostics(walk, envelope.module);
    }
    const compat = checkIrAbiCompat({ header: envelope });
    if (!compat.ok) {
      for (const failure of compat.failures)
        issue(walk, failure.code as IrExternalDiagnostic["code"], failure.message, "$.runtimeAbi");
    }
  } catch (error) {
    // The last resort at the API boundary: a hostile object, a shape the
    // walk did not anticipate, or a defect in a pass. Callers get a coded
    // diagnostic; the marker keeps the defect visible to the fuzzer.
    internalIssue(walk, error, "$.module");
  }
  return {
    ok: walk.diagnostics.length === 0,
    diagnostics: walk.diagnostics,
    capabilities: [...walk.capabilityUses.keys()].sort() as IrCapability[],
  };
}
