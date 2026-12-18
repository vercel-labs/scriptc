// A failing encoding coercion must not keep the options record the call
// materialized: a loop of failing calls leaves the sanitized lane's audit
// clean and the next call correct.
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";

const valueForm = realpathSync as unknown as (p: string, o: unknown) => string;
/* Path-independent: /tmp resolves to /private/tmp on macOS. */
const base = realpathSync(tmpdir());
const bad: { encoding: unknown } = { encoding: Object.create(null) };
let threw = 0;
for (let i = 0; i < 10000; i++) {
  try {
    valueForm(base, bad);
  } catch {
    threw += 1;
  }
}
console.log("threw", threw);
console.log("after", valueForm(base, { encoding: "utf8" }) === base);
