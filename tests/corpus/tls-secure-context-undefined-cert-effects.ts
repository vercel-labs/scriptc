// An undefined cert/key expression is Node's absent option, but Node still
// EVALUATES the initializer: its side effects run (and its throw propagates)
// before the context is built without material. A call typed undefined (the
// compiler maps it to void) is the same absent value.
import * as fs from "node:fs";
import * as tls from "node:tls";

const certs = "tests/fixtures/server/certs";
const key = fs.readFileSync(`${certs}/localhost-key.pem`);

function checkedCert(): undefined {
  console.log("checked initializer");
  return undefined;
}

function failingCert(): undefined {
  console.log("auth check");
  throw new Error("auth failed");
}

tls.createSecureContext({ cert: (console.log("cert initializer"), undefined), key });
console.log("after effect");

tls.createSecureContext({ cert: checkedCert(), key });
console.log("after checked");

try {
  tls.createSecureContext({ cert: failingCert(), key });
  console.log("no throw");
} catch (err: unknown) {
  console.log(`caught: ${err instanceof Error ? err.message : String(err)}`);
}
