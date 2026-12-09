/* The outer format of serialized IR that did not come from the compiler's
 * own frontend, and the parser that reads it without trusting its shape.
 *
 * The envelope states the format and IR versions, the runtime ABI range, and
 * the capabilities the module uses. It is UTF-8 JSON whose `module` value is
 * decoded in function-sized ranges, so a compiler-scale module never has to
 * exist as one host string. A same-release producer may send a framed binary
 * form instead: the envelope header in JSON, then the module in the binary
 * IR encoding.
 *
 * Nothing in the normal compile path imports this module. It parses and
 * reports; external-validate.ts owns schema validation, capability
 * enforcement, and the semantic pass over the decoded module. */
import { decodeModuleBinary, isIrEncoding } from "./codec.js";
import { IR_CODEC_LAYOUT } from "./codec.generated.js";
import type { IrModule } from "./ir.js";
import { IR_VERSION, deserializeModuleBytes } from "./serialize.js";

export const IR_ENVELOPE_FORMAT = "scriptc-ir" as const;
export const IR_ENVELOPE_VERSION = 1 as const;

/** The oldest IR version this compiler accepts (and would upcast). No
 * earlier version has a migration yet. */
export const MIN_SUPPORTED_IR_VERSION = 17 as const;

/** Bound on JSON nesting during envelope and chunk parsing. */
export const MAX_JSON_DEPTH = 256;

/** Bound on IR expression/statement/type nesting, enforced by the schema
 * validator (external-validate.ts). */
export const MAX_IR_NESTING_DEPTH = 128;

/** The first bytes of the framed binary form. */
export const IR_ENVELOPE_BINARY_MAGIC = [0x53, 0x43, 0x45, 0x49] as const;

/** The feature groups a module can declare. A module must declare every
 * group it uses, and a group it declares is enabled for the whole module. */
export const IR_CAPABILITIES = [
  "core-static",
  "classes",
  "records",
  "unions",
  "closures",
  "exceptions",
  "async",
  "generators",
  "dynamic-tier",
  "key-order-variants",
  "workers",
  "ffi",
  "wasm",
  "library-mode",
] as const;

export type IrCapability = (typeof IR_CAPABILITIES)[number];

/** The runtime ABI range an input module targets. `max` defaults to `min`
 * when omitted. */
export interface IrRuntimeAbiRequirement {
  readonly min: number;
  readonly max?: number;
}

export interface IrSourceMapEntry {
  /** Original source file path (matches SrcLoc.file). */
  readonly file: string;
  /** Optional UTF-8 source text for code frames, stack traces, and DWARF. */
  readonly text?: string;
  /** Optional standard v3 source map JSON. */
  readonly sourceMap?: string;
}

export interface IrInputEnvelope {
  readonly format: typeof IR_ENVELOPE_FORMAT;
  readonly formatVersion: typeof IR_ENVELOPE_VERSION;
  /** Matches IrModule.irVersion (currently 17). */
  readonly irVersion: number;
  /** Declared runtime ABI compatibility range. */
  readonly runtimeAbi: IrRuntimeAbiRequirement;
  /** Required capabilities used by `module`. Unknown names are rejected. */
  readonly capabilities: readonly IrCapability[];
  /** Optional producer identification (informational only). */
  readonly producer?: { readonly name: string; readonly version: string };
  /** Optional source texts / maps keyed by SrcLoc.file. */
  readonly sources?: readonly IrSourceMapEntry[];
  /** Optional forward-compatible metadata bag; unknown keys are ignored. */
  readonly extensions?: Readonly<Record<string, unknown>>;
  /** The IR module payload (serialized per ir/serialize.ts). */
  readonly module: IrModule;
}

export interface IrEnvelopeParseFailure {
  readonly code: "SC3010" | "SC3011";
  readonly message: string;
  /** Byte offset in the input when the failure has a position. */
  readonly byteOffset?: number;
  /** JSON path of the offending envelope field when one applies. */
  readonly irPath?: string;
}

export type IrEnvelopeParseResult =
  | { readonly ok: true; readonly envelope: IrInputEnvelope }
  | { readonly ok: false; readonly failures: readonly IrEnvelopeParseFailure[] };

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const COLON = 0x3a;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;
const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;

const MODULE_KEY = "module";
const ENVELOPE_FIELDS = [
  "format",
  "formatVersion",
  "irVersion",
  "runtimeAbi",
  "capabilities",
  "producer",
  "sources",
  "extensions",
  "module",
];

interface ScanFailure {
  readonly message: string;
  readonly byteOffset: number;
}

type ScanResult =
  | { readonly ok: true; readonly start: number; readonly end: number }
  | { readonly ok: false; readonly failure: ScanFailure };

interface ModuleSpan {
  readonly start: number;
  readonly end: number;
}

interface ParsedEnvelopeHeader {
  readonly irVersion: number;
  readonly runtimeAbi: IrRuntimeAbiRequirement;
  readonly capabilities: readonly IrCapability[];
  readonly producer: { readonly name: string; readonly version: string } | undefined;
  readonly sources: readonly IrSourceMapEntry[] | undefined;
  readonly extensions: Readonly<Record<string, unknown>> | undefined;
}

interface RawSourceEntry {
  readonly file?: unknown;
  readonly text?: unknown;
  readonly sourceMap?: unknown;
}

function isJsonSpace(byte: number): boolean {
  return byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09;
}

function skipSpace(bytes: Buffer, index: number): number {
  while (index < bytes.length && isJsonSpace(bytes[index]!)) index++;
  return index;
}

/** `index` is an opening quote; returns the index after the closing quote,
 * or -1 when the string is unterminated. */
function skipString(bytes: Buffer, index: number): number {
  let cursor = index + 1;
  while (cursor < bytes.length) {
    const byte = bytes[cursor]!;
    if (byte === BACKSLASH) {
      cursor += 2;
      continue;
    }
    if (byte === QUOTE) return cursor + 1;
    cursor++;
  }
  return -1;
}

function malformed(message: string, byteOffset: number): ScanResult {
  return { ok: false, failure: { message, byteOffset } };
}

/** The field name a quoted JSON string token spells, with its escapes
 * decoded. The scan reads the envelope's field names before JSON.parse sees
 * them, so an escape-spelled `module` has to decode here too: otherwise a
 * valid spelling is missed, and a duplicate written another way bypasses
 * detection. */
function decodeFieldName(bytes: Buffer, index: number, keyEnd: number): string | null {
  try {
    const value: unknown = JSON.parse(bytes.toString("utf8", index, keyEnd));
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

/** Skip one JSON value starting at `from`, counting its containers as nested
 * `baseDepth` levels deep. Structural errors are found here; the parsed
 * pieces report exact syntax errors. */
function skipJsonValue(bytes: Buffer, from: number, baseDepth: number): ScanResult {
  const start = skipSpace(bytes, from);
  if (start >= bytes.length) return malformed("unexpected end of input", start);
  const first = bytes[start]!;
  if (first === QUOTE) {
    const end = skipString(bytes, start);
    return end < 0 ? malformed("unterminated string", start) : { ok: true, start, end };
  }
  if (first === OPEN_BRACE || first === OPEN_BRACKET) {
    let depth = baseDepth + 1;
    let index = start + 1;
    while (index < bytes.length) {
      const byte = bytes[index]!;
      if (byte === QUOTE) {
        const end = skipString(bytes, index);
        if (end < 0) return malformed("unterminated string", index);
        index = end;
        continue;
      }
      if (byte === OPEN_BRACE || byte === OPEN_BRACKET) {
        depth++;
        if (depth > MAX_JSON_DEPTH) {
          return malformed(`JSON nesting exceeds ${MAX_JSON_DEPTH} levels`, index);
        }
      } else if (byte === CLOSE_BRACE || byte === CLOSE_BRACKET) {
        depth--;
        if (depth === baseDepth) return { ok: true, start, end: index + 1 };
      }
      index++;
    }
    return malformed("unterminated value", start);
  }
  let index = start;
  while (index < bytes.length) {
    const byte = bytes[index]!;
    if (byte === COMMA || byte === CLOSE_BRACE || byte === CLOSE_BRACKET || isJsonSpace(byte))
      break;
    index++;
  }
  if (index === start) return malformed("expected a JSON value", start);
  return { ok: true, start, end: index };
}

/** Locate the top-level `module` value of a JSON envelope and check the
 * document's nesting as it is walked. */
function envelopeModuleSpan(
  bytes: Buffer,
):
  | { readonly ok: true; readonly span: ModuleSpan }
  | { readonly ok: false; readonly failure: ScanFailure } {
  let index = skipSpace(bytes, 0);
  if (index >= bytes.length || bytes[index] !== OPEN_BRACE) {
    return {
      ok: false,
      failure: { message: "the envelope must be a JSON object", byteOffset: index },
    };
  }
  index = skipSpace(bytes, index + 1);
  if (index < bytes.length && bytes[index] === CLOSE_BRACE) {
    return { ok: false, failure: { message: "the envelope has no module", byteOffset: index } };
  }
  const seen = new Set<string>();
  let span: ModuleSpan | null = null;
  while (index < bytes.length) {
    if (bytes[index] !== QUOTE) {
      return { ok: false, failure: { message: "expected a field name", byteOffset: index } };
    }
    const keyEnd = skipString(bytes, index);
    if (keyEnd < 0) {
      return { ok: false, failure: { message: "unterminated field name", byteOffset: index } };
    }
    const key = decodeFieldName(bytes, index, keyEnd);
    if (key === null) {
      return { ok: false, failure: { message: "invalid field name", byteOffset: index } };
    }
    index = skipSpace(bytes, keyEnd);
    if (index >= bytes.length || bytes[index] !== COLON) {
      return { ok: false, failure: { message: `expected ':' after ${key}`, byteOffset: index } };
    }
    const value = skipJsonValue(bytes, index + 1, 1);
    if (!value.ok) return value;
    if (seen.has(key)) {
      return {
        ok: false,
        failure: { message: `duplicate envelope field ${JSON.stringify(key)}`, byteOffset: index },
      };
    }
    seen.add(key);
    if (key === MODULE_KEY) span = { start: value.start, end: value.end };
    index = skipSpace(bytes, value.end);
    if (index < bytes.length && bytes[index] === COMMA) {
      index = skipSpace(bytes, index + 1);
      continue;
    }
    if (index < bytes.length && bytes[index] === CLOSE_BRACE) {
      index = skipSpace(bytes, index + 1);
      if (index !== bytes.length) {
        return { ok: false, failure: { message: "bytes after the envelope", byteOffset: index } };
      }
      break;
    }
    return { ok: false, failure: { message: "expected ',' or '}'", byteOffset: index } };
  }
  if (span === null) {
    return { ok: false, failure: { message: "the envelope has no module", byteOffset: index } };
  }
  return { ok: true, span };
}

function failure(
  code: IrEnvelopeParseFailure["code"],
  message: string,
  byteOffset?: number,
  irPath?: string,
): IrEnvelopeParseResult {
  return {
    ok: false,
    failures: [
      {
        code,
        message,
        ...(byteOffset === undefined ? {} : { byteOffset }),
        ...(irPath === undefined ? {} : { irPath }),
      },
    ],
  };
}

function asBytes(input: string | Uint8Array): Buffer {
  if (typeof input === "string") return Buffer.from(input, "utf8");
  return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
}

function isJsonObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The first own key of `value` outside `allowed`, or null. Envelope
 * records other than `extensions` fail closed on fields the format does not
 * define. */
function firstUnknownField(value: object, allowed: readonly string[]): string | null {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) return key;
  return null;
}

function isCapability(name: string): name is IrCapability {
  return (IR_CAPABILITIES as readonly string[]).includes(name);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "the input did not parse";
}

function parseProducer(value: unknown): ParsedEnvelopeHeader["producer"] | "invalid" {
  if (value === undefined) return undefined;
  if (!isJsonObject(value)) return "invalid";
  const producer = value as { readonly name?: unknown; readonly version?: unknown };
  if (typeof producer.name !== "string" || typeof producer.version !== "string") return "invalid";
  return { name: producer.name, version: producer.version };
}

function parseSources(value: unknown): ParsedEnvelopeHeader["sources"] | "invalid" {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return "invalid";
  const sources: IrSourceMapEntry[] = [];
  for (const entry of value as readonly unknown[]) {
    if (!isJsonObject(entry)) return "invalid";
    const raw = entry as RawSourceEntry;
    if (typeof raw.file !== "string") return "invalid";
    if (raw.text !== undefined && typeof raw.text !== "string") return "invalid";
    if (raw.sourceMap !== undefined && typeof raw.sourceMap !== "string") return "invalid";
    sources.push({
      file: raw.file,
      ...(raw.text === undefined ? {} : { text: raw.text }),
      ...(raw.sourceMap === undefined ? {} : { sourceMap: raw.sourceMap }),
    });
  }
  return sources;
}

/** Validate the envelope fields other than `module` and the IR/lib/binary
 * version checks that do not need the module. */
function parseHeader(
  text: string,
  binaryHeader: boolean,
):
  | { readonly ok: true; readonly header: ParsedEnvelopeHeader }
  | { readonly ok: false; readonly result: IrEnvelopeParseResult } {
  const headerBytes = Buffer.from(text, "utf8");
  const scan = skipJsonValue(headerBytes, 0, 0);
  if (!scan.ok) {
    return {
      ok: false,
      result: failure("SC3010", scan.failure.message, scan.failure.byteOffset),
    };
  }
  if (skipSpace(headerBytes, scan.end) !== headerBytes.length) {
    return {
      ok: false,
      result: failure("SC3010", "bytes after the envelope header", scan.end),
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      result: failure("SC3010", `the envelope is not valid JSON: ${errorMessage(error)}`),
    };
  }
  if (!isJsonObject(parsed)) {
    return { ok: false, result: failure("SC3010", "the envelope must be a JSON object") };
  }
  const raw = parsed as Partial<IrInputEnvelope>;
  for (const key of Object.keys(raw)) {
    if (!ENVELOPE_FIELDS.includes(key)) {
      return {
        ok: false,
        result: failure(
          "SC3010",
          `unknown envelope field ${JSON.stringify(key)}`,
          undefined,
          `$.${key}`,
        ),
      };
    }
  }
  if (binaryHeader && Object.hasOwn(raw, MODULE_KEY)) {
    return {
      ok: false,
      result: failure(
        "SC3010",
        "the framed binary envelope must not carry module in its header",
        undefined,
        "$.module",
      ),
    };
  }
  if (raw.format !== IR_ENVELOPE_FORMAT) {
    return {
      ok: false,
      result: failure(
        "SC3010",
        `the envelope format must be ${JSON.stringify(IR_ENVELOPE_FORMAT)}`,
        undefined,
        "$.format",
      ),
    };
  }
  if (raw.formatVersion !== IR_ENVELOPE_VERSION) {
    return {
      ok: false,
      result: failure(
        "SC3011",
        `IR envelope format version ${String(raw.formatVersion)} is not supported (supported: 1)`,
        undefined,
        "$.formatVersion",
      ),
    };
  }
  const irVersion = raw.irVersion;
  if (typeof irVersion !== "number" || !Number.isSafeInteger(irVersion) || irVersion <= 0) {
    return {
      ok: false,
      result: failure("SC3010", "irVersion must be a positive integer", undefined, "$.irVersion"),
    };
  }
  if (irVersion > IR_VERSION) {
    return {
      ok: false,
      result: failure(
        "SC3011",
        `IR version ${irVersion} is newer than this compiler's ${IR_VERSION}`,
        undefined,
        "$.irVersion",
      ),
    };
  }
  if (irVersion < MIN_SUPPORTED_IR_VERSION) {
    return {
      ok: false,
      result: failure(
        "SC3011",
        `IR version ${irVersion} is outside the supported range ${MIN_SUPPORTED_IR_VERSION}..${IR_VERSION}`,
        undefined,
        "$.irVersion",
      ),
    };
  }
  const runtimeAbi = raw.runtimeAbi;
  if (!isJsonObject(runtimeAbi)) {
    return {
      ok: false,
      result: failure("SC3010", "runtimeAbi must be an object", undefined, "$.runtimeAbi"),
    };
  }
  const unknownAbiField = firstUnknownField(runtimeAbi as object, ["min", "max"]);
  if (unknownAbiField !== null) {
    return {
      ok: false,
      result: failure(
        "SC3010",
        `unknown runtimeAbi field ${JSON.stringify(unknownAbiField)}`,
        undefined,
        `$.runtimeAbi.${unknownAbiField}`,
      ),
    };
  }
  const abi = runtimeAbi as { readonly min?: unknown; readonly max?: unknown };
  const min = abi.min;
  const max = abi.max;
  if (typeof min !== "number" || !Number.isSafeInteger(min) || min <= 0) {
    return {
      ok: false,
      result: failure(
        "SC3010",
        "runtimeAbi.min must be a positive safe integer",
        undefined,
        "$.runtimeAbi.min",
      ),
    };
  }
  if (max !== undefined && (typeof max !== "number" || !Number.isSafeInteger(max) || max <= 0)) {
    return {
      ok: false,
      result: failure(
        "SC3010",
        "runtimeAbi.max must be a positive safe integer",
        undefined,
        "$.runtimeAbi.max",
      ),
    };
  }
  if (typeof max === "number" && min > max) {
    return {
      ok: false,
      result: failure(
        "SC3010",
        "runtimeAbi.min must not exceed runtimeAbi.max",
        undefined,
        "$.runtimeAbi",
      ),
    };
  }
  const capabilitiesValue: unknown = raw.capabilities;
  if (!Array.isArray(capabilitiesValue)) {
    return {
      ok: false,
      result: failure("SC3010", "capabilities must be an array", undefined, "$.capabilities"),
    };
  }
  const capabilityNames = capabilitiesValue as readonly unknown[];
  const capabilities: IrCapability[] = [];
  for (let index = 0; index < capabilityNames.length; index++) {
    const name = capabilityNames[index];
    if (typeof name !== "string" || !isCapability(name)) {
      return {
        ok: false,
        result: failure(
          "SC3011",
          `IR capability ${JSON.stringify(name)} is not supported by this compiler`,
          undefined,
          `$.capabilities[${index}]`,
        ),
      };
    }
    capabilities.push(name);
  }
  if (raw.producer !== undefined && isJsonObject(raw.producer)) {
    const unknownProducerField = firstUnknownField(raw.producer, ["name", "version"]);
    if (unknownProducerField !== null) {
      return {
        ok: false,
        result: failure(
          "SC3010",
          `unknown producer field ${JSON.stringify(unknownProducerField)}`,
          undefined,
          `$.producer.${unknownProducerField}`,
        ),
      };
    }
  }
  const producer = parseProducer(raw.producer);
  if (producer === "invalid") {
    return {
      ok: false,
      result: failure(
        "SC3010",
        "producer must have string name and version",
        undefined,
        "$.producer",
      ),
    };
  }
  if (Array.isArray(raw.sources)) {
    for (let index = 0; index < raw.sources.length; index++) {
      const entry = raw.sources[index];
      if (!isJsonObject(entry)) continue;
      const unknownSourceField = firstUnknownField(entry, ["file", "text", "sourceMap"]);
      if (unknownSourceField !== null) {
        return {
          ok: false,
          result: failure(
            "SC3010",
            `unknown sources entry field ${JSON.stringify(unknownSourceField)}`,
            undefined,
            `$.sources[${index}].${unknownSourceField}`,
          ),
        };
      }
    }
  }
  const sources = parseSources(raw.sources);
  if (sources === "invalid") {
    return {
      ok: false,
      result: failure(
        "SC3010",
        "sources must be entries with a string file and optional string text and sourceMap",
        undefined,
        "$.sources",
      ),
    };
  }
  const extensions = raw.extensions;
  if (extensions !== undefined && !isJsonObject(extensions)) {
    return {
      ok: false,
      result: failure("SC3010", "extensions must be an object", undefined, "$.extensions"),
    };
  }
  return {
    ok: true,
    header: {
      irVersion,
      runtimeAbi: typeof max === "number" ? { min, max } : { min },
      capabilities,
      producer,
      sources,
      extensions,
    },
  };
}

function assemble(header: ParsedEnvelopeHeader, module: IrModule): IrEnvelopeParseResult {
  if (module.irVersion !== header.irVersion) {
    return failure(
      "SC3010",
      `the envelope declares IR version ${header.irVersion} but module.irVersion is ${module.irVersion}`,
    );
  }
  // Build the envelope with explicit optional members. The self-hosted
  // native compiler miscompiles nested conditional spreads in this shape
  // (the `module` member went missing and validation then saw null), so the
  // parser writes each optional field on its own.
  const envelope: {
    format: typeof IR_ENVELOPE_FORMAT;
    formatVersion: typeof IR_ENVELOPE_VERSION;
    irVersion: number;
    runtimeAbi: ParsedEnvelopeHeader["runtimeAbi"];
    capabilities: ParsedEnvelopeHeader["capabilities"];
    producer?: NonNullable<ParsedEnvelopeHeader["producer"]>;
    sources?: NonNullable<ParsedEnvelopeHeader["sources"]>;
    extensions?: NonNullable<ParsedEnvelopeHeader["extensions"]>;
    module: IrModule;
  } = {
    format: IR_ENVELOPE_FORMAT,
    formatVersion: IR_ENVELOPE_VERSION,
    irVersion: header.irVersion,
    runtimeAbi: header.runtimeAbi,
    capabilities: header.capabilities,
    module,
  };
  if (header.producer !== undefined) envelope.producer = header.producer;
  if (header.sources !== undefined) envelope.sources = header.sources;
  if (header.extensions !== undefined) envelope.extensions = header.extensions;
  return { ok: true, envelope };
}

function parseJsonEnvelope(bytes: Buffer): IrEnvelopeParseResult {
  const span = envelopeModuleSpan(bytes);
  if (!span.ok) return failure("SC3010", span.failure.message, span.failure.byteOffset);
  const headerText = `${bytes.toString("utf8", 0, span.span.start)}null${bytes.toString("utf8", span.span.end)}`;
  const header = parseHeader(headerText, false);
  if (!header.ok) return header.result;
  const moduleStart = skipSpace(bytes, span.span.start);
  if (moduleStart >= bytes.length || bytes[moduleStart] !== OPEN_BRACE) {
    return failure("SC3010", "the module must be a JSON object", span.span.start, "$.module");
  }
  let module: IrModule;
  try {
    module = deserializeModuleBytes(bytes.subarray(span.span.start, span.span.end));
  } catch (error) {
    return failure(
      "SC3010",
      `the module did not parse: ${errorMessage(error)}`,
      span.span.start,
      "$.module",
    );
  }
  return assemble(header.header, module);
}

function readVarint(
  bytes: Buffer,
  offset: number,
): { readonly value: number; readonly next: number } | null {
  let value = 0;
  let shift = 0;
  let index = offset;
  while (index < bytes.length && shift <= 28) {
    const byte = bytes[index]!;
    index++;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) {
      return Number.isSafeInteger(value) ? { value, next: index } : null;
    }
    shift += 7;
  }
  return null;
}

function parseBinaryEnvelope(bytes: Buffer): IrEnvelopeParseResult {
  let offset: number = IR_ENVELOPE_BINARY_MAGIC.length;
  const version = readVarint(bytes, offset);
  if (version === null)
    return failure("SC3010", "truncated binary envelope format version", offset);
  offset = version.next;
  if (version.value !== IR_ENVELOPE_VERSION) {
    return failure(
      "SC3011",
      `IR envelope format version ${version.value} is not supported (supported: 1)`,
    );
  }
  const layoutLength = readVarint(bytes, offset);
  if (layoutLength === null || layoutLength.value > bytes.length - layoutLength.next) {
    return failure("SC3010", "truncated binary envelope codec layout", offset);
  }
  offset = layoutLength.next;
  const layout = bytes.toString("utf8", offset, offset + layoutLength.value);
  offset += layoutLength.value;
  if (layout !== IR_CODEC_LAYOUT) {
    return failure(
      "SC3011",
      `the binary envelope uses codec layout ${JSON.stringify(layout)} but this compiler reads ${JSON.stringify(IR_CODEC_LAYOUT)}; send UTF-8 JSON for cross-version portability`,
    );
  }
  const headerLength = readVarint(bytes, offset);
  if (headerLength === null || headerLength.value > bytes.length - headerLength.next) {
    return failure("SC3010", "truncated binary envelope header", offset);
  }
  offset = headerLength.next;
  const headerText = bytes.toString("utf8", offset, offset + headerLength.value);
  offset += headerLength.value;
  const header = parseHeader(headerText, true);
  if (!header.ok) return header.result;
  if (!isIrEncoding(bytes.subarray(offset))) {
    return failure("SC3010", "the binary envelope has no SCIR module payload", offset);
  }
  let module: IrModule;
  try {
    module = decodeModuleBinary(bytes.subarray(offset));
  } catch (error) {
    return failure("SC3010", `the module did not parse: ${errorMessage(error)}`, offset);
  }
  return assemble(header.header, module);
}

/** Read an IR input envelope from UTF-8 JSON or from the framed binary form.
 * Pure: it reads no files and reports every failure instead of throwing. */
export function parseIrEnvelope(input: string | Uint8Array): IrEnvelopeParseResult {
  const bytes = asBytes(input);
  for (let index = 0; index < IR_ENVELOPE_BINARY_MAGIC.length; index++) {
    if (bytes[index] !== IR_ENVELOPE_BINARY_MAGIC[index]) return parseJsonEnvelope(bytes);
  }
  return parseBinaryEnvelope(bytes);
}
