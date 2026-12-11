/** The stable external-IR entry (@scriptc/experimental/ir).
 *
 * A producer for another language builds an envelope (docs: IR Input
 * Format), then calls `buildFromIr` to get a native binary or object. The
 * envelope is validated before code generation; every refusal is a
 * diagnostic in the result, never a thrown error. `parseIrEnvelope` and
 * `validateExternalEnvelope` are exposed for producers that validate at a
 * distance, and `moduleCapabilities` reports the capability groups a module
 * uses so the envelope can declare them. */
export {
  buildFromIr,
  moduleCapabilities,
  parseIrEnvelope,
  validateExternalEnvelope,
} from "@scriptc/compiler";
export type {
  IrExpr,
  IrFunction,
  IrLocal,
  IrModule,
  IrParam,
  IrRecordField,
  IrRecordShape,
  IrStmt,
  IrType,
  SrcLoc,
} from "@scriptc/compiler";
export type {
  IrBuildDiagnostic,
  IrBuildOptions,
  IrBuildResult,
  IrCapability,
  IrEnvelopeParseFailure,
  IrEnvelopeParseResult,
  IrExternalDiagnostic,
  IrExternalValidationOptions,
  IrExternalValidationResult,
  IrInputEnvelope,
} from "@scriptc/compiler";
