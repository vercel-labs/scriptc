// @exit: 0
// The guard page a fiber stack gets for translated wasm must be installed
// again when the mapping is reused: a spare fiber finishes and its stack is
// unmapped by the idle trim, a fresh fiber maps at that address (above a
// parked fiber) and recurses deep in wasm. With the guard page the recursion
// traps on its own lowest page (Node's RangeError, as here); without it the
// frames would run past the mapping into the parked fiber's stack.
import { test } from "node:test";

const moduleBytes = Buffer.from(
  "AGFzbQEAAAABBgFgAX8BfwMCAQAHBwEDcmVjAAAKFwEVACAARQR/QQAFIABBAWsQAEEBagsL",
  "base64",
);
const instance = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes));
const rec = instance.exports.rec as (n: number) => number;

async function probe(): Promise<string> {
  if (process.platform === "win32") {
    // Windows executables do not check the stack (documented): keep the
    // Windows lane shallow, where both lanes return the same value.
    return `returned ${rec(10)}`;
  }
  try {
    return `returned ${rec(2_000_000)}`;
  } catch (error) {
    const e = error as Error;
    return `${e.name}: ${e.message}`;
  }
}

// The spare fiber is created first, so its stack maps above the parked one.
let releaseSpare!: () => void;
const spareGate = new Promise<void>((resolve) => {
  releaseSpare = resolve;
});
const spareJob = (async () => {
  await spareGate;
})();

// The parked fiber below it. Its frame values must survive every probe.
let releaseParked!: () => void;
const parkedGate = new Promise<void>((resolve) => {
  releaseParked = resolve;
});
let parkedIntact = false;
const parkedJob = (async () => {
  const v0 = 1.5, v1 = 2.5, v2 = 3.5, v3 = 4.5, v4 = 5.5, v5 = 6.5, v6 = 7.5, v7 = 8.5;
  await parkedGate;
  parkedIntact =
    v0 === 1.5 && v1 === 2.5 && v2 === 3.5 && v3 === 4.5 && v4 === 5.5 && v5 === 6.5 && v6 === 7.5 && v7 === 8.5;
})();

releaseSpare();
await spareJob;

const outcomes: string[] = [];
for (let cycle = 0; cycle < 3; cycle++) {
  // Longer than twice the spare-pool trim interval: every spare stack is
  // unmapped, so the next fiber maps into that hole above the parked fiber.
  await new Promise<void>((resolve) => setTimeout(resolve, 2_200));
  outcomes.push(await probe());
}
releaseParked();
await parkedJob;

test("wasm stack exhaustion traps on a reused fiber stack", async (t) => {
  await t.test("each initializer trapped with Node's RangeError", () => {
    const expected =
      process.platform === "win32" ? "returned 10" : "RangeError: Maximum call stack size exceeded";
    for (const outcome of outcomes) {
      if (outcome !== expected) throw new Error(outcome);
    }
    if (!parkedIntact) throw new Error("the parked fiber's frame changed");
  });
});
