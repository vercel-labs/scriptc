import { checkIrAbiCompat } from "../../../packages/compiler/src/ir/abi-compat.js";
import {
  IR_ENVELOPE_FORMAT,
  IR_ENVELOPE_VERSION,
  MAX_JSON_DEPTH,
  parseIrEnvelope,
  type IrInputEnvelope,
} from "../../../packages/compiler/src/ir/external-format.js";

/** The external envelope parser must stay inside the static subset: this
 * fixture imports it so the self-hosting analysis covers every function it
 * adds. */
export function envelopeSummary(input: string): string {
  const parsed = parseIrEnvelope(input);
  if (!parsed.ok) {
    const first = parsed.failures[0];
    return first === undefined ? "SC3010" : first.code;
  }
  const envelope: IrInputEnvelope = parsed.envelope;
  return `${envelope.format} ${envelope.formatVersion} ${envelope.irVersion} ${envelope.capabilities.length} ${envelope.module.irVersion} ${MAX_JSON_DEPTH} ${IR_ENVELOPE_FORMAT} ${IR_ENVELOPE_VERSION}`;
}

export function abiSummary(input: string): string {
  const parsed = parseIrEnvelope(input);
  if (!parsed.ok) return "SC3010";
  const compat = checkIrAbiCompat({ header: parsed.envelope });
  if (!compat.ok) {
    const first = compat.failures[0];
    return first === undefined ? "SC3013" : first.code;
  }
  return `${compat.minAbi}..${compat.maxAbi}`;
}
