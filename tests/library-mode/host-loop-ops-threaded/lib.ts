// Thread-instanced host operations: every thread owns its loop instance and
// claims operation slots from the process-wide table.
import { hostOperation } from "@scriptc/experimental";

let done = 0;

export async function one(): Promise<void> {
  const out = await hostOperation("echo", new Uint8Array([1, 2]));
  if (out.length === 2 && out[0] === 9 && out[1] === 9) done++;
}

export function summary(): number {
  return done;
}
