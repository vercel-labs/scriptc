// @exit: 0
// A top-level-await module does deep synchronous work before its first await,
// in a program that uses node:test subtests (which keeps every async body on a
// fiber). The module initializer's fiber carries the process stack budget, as
// Node's main stack does, so the 2,000 frames of 30 live values each fit.
import { test } from "node:test";

let seed = 0;

function down(n: number): number {
  seed += 1;
  if (n === 0) return 0;
  const a0 = Math.sin(seed + 0);
  const a1 = Math.sin(seed + 1);
  const a2 = Math.sin(seed + 2);
  const a3 = Math.sin(seed + 3);
  const a4 = Math.sin(seed + 4);
  const a5 = Math.sin(seed + 5);
  const a6 = Math.sin(seed + 6);
  const a7 = Math.sin(seed + 7);
  const a8 = Math.sin(seed + 8);
  const a9 = Math.sin(seed + 9);
  const a10 = Math.sin(seed + 10);
  const a11 = Math.sin(seed + 11);
  const a12 = Math.sin(seed + 12);
  const a13 = Math.sin(seed + 13);
  const a14 = Math.sin(seed + 14);
  const a15 = Math.sin(seed + 15);
  const a16 = Math.sin(seed + 16);
  const a17 = Math.sin(seed + 17);
  const a18 = Math.sin(seed + 18);
  const a19 = Math.sin(seed + 19);
  const a20 = Math.sin(seed + 20);
  const a21 = Math.sin(seed + 21);
  const a22 = Math.sin(seed + 22);
  const a23 = Math.sin(seed + 23);
  const a24 = Math.sin(seed + 24);
  const a25 = Math.sin(seed + 25);
  const a26 = Math.sin(seed + 26);
  const a27 = Math.sin(seed + 27);
  const a28 = Math.sin(seed + 28);
  const a29 = Math.sin(seed + 29);
  const inner = down(n - 1);
  if (inner < 0 && a0 + a1 + a2 + a3 + a4 + a5 + a6 + a7 + a8 + a9 + a10 + a11 + a12 + a13 + a14 + a15 + a16 + a17 + a18 + a19 + a20 + a21 + a22 + a23 + a24 + a25 + a26 + a27 + a28 + a29 > 0) return -1;
  return inner + 1;
}

const value = down(2000);
await Promise.resolve();

test("the module initialized before its tests ran", async (t) => {
  await t.test("deep initialization completed", () => {
    if (value !== 2000) throw new Error(`unexpected depth ${value}`);
  });
});
