// @scriptc/experimental/ir — the stable entry for other languages that
// produce scriptc IR.
//
// This is the compiler's own external-IR entry, re-exported so a producer
// depends on @scriptc/experimental rather than on an internal compiler
// module. buildFromIr takes an envelope (UTF-8 JSON text, or the framed
// binary form), validates it, and produces a native binary or object. The
// error model is a list of diagnostics that name the JSON path, the source
// location when there is one, and the rule that failed.
//
// The compiler package is loaded when this module is imported: a producer
// that only writes IR pays nothing until it builds.
export {
  buildFromIr,
  moduleCapabilities,
  parseIrEnvelope,
  validateExternalEnvelope,
} from "@scriptc/compiler";
