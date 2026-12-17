// A cert expression typed `Buffer | undefined` is Node's option value: it is
// evaluated ONCE, then tested and used. An expression that returns bytes on
// its first evaluation and undefined on a second must therefore still build
// the context from the bytes (evaluation count 1), not hit a narrowing trap.
import * as fs from "node:fs";
import * as tls from "node:tls";

const certs = "tests/fixtures/server/certs";
let calls = 0;
const certValue = (): Buffer | undefined => {
  calls += 1;
  return calls === 1 ? fs.readFileSync(`${certs}/localhost.pem`) : undefined;
};
const key = fs.readFileSync(`${certs}/localhost-key.pem`);

tls.createSecureContext({ cert: certValue(), key });
console.log(`cert evaluations: ${calls}`);
