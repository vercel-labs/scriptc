/* Compatibility between a serialized IR module and the runtime that runs its
 * output. Every IR version maps to the range of runtime ABIs whose runtime
 * can run what that IR describes, plus per-capability floors for features
 * that need a newer runtime. The table is the single place a new IR version
 * records that mapping; checkIrAbiCompat compares an input header, this
 * table, the compiler's own runtime ABI, and an optional runtime pack
 * manifest, and reports each problem with the diagnostic code for it.
 *
 * Nothing in the normal compile path imports this module: it exists for a
 * build that receives IR from outside its own frontend. */
import { RUNTIME_ABI_MARKER, RUNTIME_ABI_VERSION } from "../backend/runtime-abi.js";
import {
  IR_CAPABILITIES,
  type IrCapability,
  type IrRuntimeAbiRequirement,
} from "./external-format.js";

/** The part of an input header that decides runtime compatibility. */
export interface IrAbiHeader {
  readonly irVersion: number;
  readonly runtimeAbi: IrRuntimeAbiRequirement;
  readonly capabilities: readonly string[];
}

/** One IR version's runtime ABI support: the range of ABIs that can run its
 * output and the capabilities with a higher floor inside that range. */
export interface IrAbiCompatRange {
  readonly irVersion: number;
  readonly minAbi: number;
  readonly maxAbi: number;
  readonly capabilityMinAbi: Readonly<Partial<Record<IrCapability, number>>>;
}

/** IR version 18 targets the runtime ABI this compiler emits against. A new
 * IR version adds a row here; bumping RUNTIME_ABI_VERSION without widening
 * the rows that support it fails abi-compat.test.ts. */
export const IR_ABI_COMPAT_TABLE: readonly IrAbiCompatRange[] = [
  {
    irVersion: 17,
    minAbi: 54,
    maxAbi: 54,
    capabilityMinAbi: {},
  },
  {
    irVersion: 18,
    minAbi: 54,
    maxAbi: 54,
    capabilityMinAbi: {},
  },
];

/** The ABI fields of a runtime-pack.json manifest. */
export interface IrRuntimePackManifest {
  readonly runtime_abi: { readonly version: number; readonly marker: string };
  /** The manifest path, used in messages when the caller has one. */
  readonly path?: string;
}

export interface IrAbiCheckInput {
  readonly header: IrAbiHeader;
  /** This compiler's runtime ABI. Defaults to the compiler's constants. */
  readonly compilerAbi?: { readonly version: number; readonly marker: string };
  /** The runtime pack an executable build will link, when one was selected. */
  readonly runtimePack?: IrRuntimePackManifest;
  /** The table to check against. Defaults to IR_ABI_COMPAT_TABLE. */
  readonly table?: readonly IrAbiCompatRange[];
}

export interface IrAbiCompatFailure {
  readonly code: "SC3003" | "SC3010" | "SC3011" | "SC3013";
  readonly message: string;
}

export type IrAbiCheckResult =
  | {
      readonly ok: true;
      readonly irVersion: number;
      /** The lowest ABI the header, table, and capability floors allow. */
      readonly minAbi: number;
      readonly maxAbi: number;
    }
  | { readonly ok: false; readonly failures: readonly IrAbiCompatFailure[] };

function failure(code: IrAbiCompatFailure["code"], message: string): IrAbiCheckResult {
  return { ok: false, failures: [{ code, message }] };
}

/** The declared range with `max` resolved, or null when it is not a range of
 * positive safe integers. */
function declaredRange(range: IrRuntimeAbiRequirement): { min: number; max: number } | null {
  const max = range.max ?? range.min;
  if (
    !Number.isSafeInteger(range.min) ||
    range.min <= 0 ||
    !Number.isSafeInteger(max) ||
    max <= 0 ||
    range.min > max
  ) {
    return null;
  }
  return { min: range.min, max };
}

/**
 * Check an input header against the IR-to-ABI table, this compiler's runtime
 * ABI, and an optional runtime pack manifest. Pure: it reads no files and
 * throws for no input.
 *
 * A header passes when its declared range intersects the range the table
 * supports for its IR version (raised by the floors of the capabilities it
 * declares), when this compiler's ABI lies in the intersection, and, when a
 * pack is supplied, when that pack matches the compiler's ABI and lies in the
 * declared range.
 */
export function checkIrAbiCompat(input: IrAbiCheckInput): IrAbiCheckResult {
  const { header } = input;
  const compilerAbi = input.compilerAbi ?? {
    version: RUNTIME_ABI_VERSION,
    marker: RUNTIME_ABI_MARKER,
  };
  const table = input.table ?? IR_ABI_COMPAT_TABLE;

  if (!Number.isSafeInteger(header.irVersion) || header.irVersion <= 0) {
    return failure("SC3010", `IR version ${String(header.irVersion)} is not a positive integer`);
  }
  const declared = declaredRange(header.runtimeAbi);
  if (declared === null) {
    return failure(
      "SC3010",
      "IR runtime ABI requirement must have positive safe-integer bounds with min <= max",
    );
  }
  if (!Array.isArray(header.capabilities)) {
    return failure("SC3010", "IR capabilities must be an array");
  }
  const unknown = header.capabilities.filter(
    (name) => !(IR_CAPABILITIES as readonly string[]).includes(name),
  );
  if (unknown.length > 0) {
    return failure(
      "SC3011",
      `IR capability ${unknown.map((name) => JSON.stringify(name)).join(", ")} is not supported by this compiler`,
    );
  }

  const row = table.find((candidate) => candidate.irVersion === header.irVersion);
  if (row === undefined) {
    const supported = table.map((candidate) => candidate.irVersion).join(", ");
    return failure(
      "SC3011",
      `IR version ${header.irVersion} is not supported by this compiler (supported: ${supported})`,
    );
  }

  let minAbi = row.minAbi;
  const floors: { capability: IrCapability; abi: number }[] = [];
  for (const name of header.capabilities) {
    const capability = name as IrCapability;
    const floor = row.capabilityMinAbi[capability] ?? 0;
    if (floor > 0) floors.push({ capability, abi: floor });
    if (floor > minAbi) minAbi = floor;
  }
  const floorNote =
    floors.length === 0
      ? ""
      : ` (capability floors: ${floors.map(({ capability, abi }) => `${capability} ${abi}`).join(", ")})`;

  const failures: IrAbiCompatFailure[] = [];
  if (declared.max < minAbi || declared.min > row.maxAbi) {
    failures.push({
      code: "SC3013",
      message: `IR runtime ABI range ${declared.min}..${declared.max} does not intersect the supported range ${minAbi}..${row.maxAbi} for IR version ${row.irVersion}${floorNote}`,
    });
  }
  const compilerInDeclared =
    compilerAbi.version >= declared.min && compilerAbi.version <= declared.max;
  const compilerInSupported = compilerAbi.version >= minAbi && compilerAbi.version <= row.maxAbi;
  if (!compilerInDeclared || !compilerInSupported) {
    failures.push({
      code: "SC3013",
      message: `IR runtime ABI range ${declared.min}..${declared.max} is incompatible with this compiler's runtime ABI ${compilerAbi.version} (${compilerAbi.marker})${floorNote}`,
    });
  }
  const manifest = input.runtimePack;
  if (manifest !== undefined) {
    const pack = manifest.runtime_abi;
    const where = manifest.path === undefined ? "runtime pack" : `runtime pack ${manifest.path}`;
    if (pack.version !== compilerAbi.version || pack.marker !== compilerAbi.marker) {
      failures.push({
        code: "SC3003",
        message: `${where} declares runtime ABI ${pack.version} (${pack.marker}), which does not match this compiler's ${compilerAbi.version} (${compilerAbi.marker})`,
      });
    } else if (
      pack.version < declared.min ||
      pack.version > declared.max ||
      pack.version < minAbi
    ) {
      failures.push({
        code: "SC3013",
        message: `${where} runtime ABI ${pack.version} is outside the IR runtime ABI range ${declared.min}..${declared.max}${floorNote}`,
      });
    }
  }

  if (failures.length > 0) return { ok: false, failures };
  return { ok: true, irVersion: row.irVersion, minAbi, maxAbi: row.maxAbi };
}
