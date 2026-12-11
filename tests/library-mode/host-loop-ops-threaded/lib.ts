// Thread-instanced host operations: every thread owns its loop instance and
// its dispatch registration, while the settlement registry is process-wide.
import { hostOperation } from "@scriptc/experimental";

let seen = 0;
let overflowed = 0;

export async function one(expected: number): Promise<void> {
  const out = await hostOperation("echo", new Uint8Array([1, 2]));
  if (out.length === 2 && out[0] === expected && out[1] === 9) seen++;
}

export function holdOne(): void {
  void hostOperation("echo");
}

export async function overflow(): Promise<void> {
  for (let i = 0; i < 16; i++) void hostOperation("echo");
  try {
    await hostOperation("echo");
  } catch {
    overflowed = 1;
  }
}

export function summary(): number {
  return seen;
}

export function overflowResult(): number {
  return overflowed;
}

export function holdAll(): void {
  for (let i = 0; i < 16; i++) void hostOperation("echo");
}

let capacity = 0;

export async function takeCapacity(): Promise<void> {
  try {
    await hostOperation("echo");
    capacity = 1;
  } catch {
    capacity = 0;
  }
}

export function capacityResult(): number {
  return capacity;
}
