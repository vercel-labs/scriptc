// WASI reactor P4 fixture: timers, microtasks, host operations and
// try/catch/finally driven by the host. summary() encodes what happened.
import { hostOperation } from "@scriptc/experimental";

let lines = 0;
let echoOk = 0;

export async function run(): Promise<void> {
  lines++; // start
  setTimeout(() => {
    lines++; // timer
  }, 0);
  const data = await hostOperation("echo", new Uint8Array([1, 2]));
  if (data[0] === 9 && data[1] === 9 && data.length === 2) echoOk = 1;
  lines++; // echo
  try {
    await Promise.reject(new Error("micro"));
  } catch {
    lines++; // caught
  }
  try {
    throw new Error("boom");
  } catch {
    lines++; // try
  } finally {
    lines++; // finally
  }
}

export function summary(): number {
  return lines * 100 + echoOk;
}

export function begin(): void {
  void hostOperation("echo");
}

function badPayload(): Uint8Array {
  throw new Error("payload");
}

export function churn(): number {
  let caught = 0;
  for (let i = 0; i < 80; i++) {
    try {
      void hostOperation("echo", badPayload());
    } catch {
      caught++;
    }
  }
  return caught;
}

let budgetRejected = 0;

export async function overflowBudget(): Promise<void> {
  for (let i = 0; i < 16; i++) void hostOperation("echo");
  try {
    await hostOperation("echo");
  } catch {
    budgetRejected = 1;
  }
}

export function overflowBudgetResult(): number {
  return budgetRejected;
}
