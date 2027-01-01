// A throwing getter in the options record of tls.connect: the exception is
// what the caller sees, and the merge path must not touch the record the
// throwing getter never produced.
import { readFileSync } from "node:fs";
import { Duplex } from "node:stream";
import * as tls from "node:tls";
const certs = "tests/fixtures/server/certs";
const ca = readFileSync(`${certs}/ca.pem`);
let l: Duplex; let r: Duplex;
l = new Duplex({ read() {}, write(c: Buffer, _e: string, d: () => void) { r.push(c); d(); } });
r = new Duplex({ read() {}, write(c: Buffer, _e: string, d: () => void) { l.push(c); d(); } });
const opts = {
  socket: l,
  get servername(): string {
    throw new Error("boom");
  },
  ca,
};
try {
  tls.connect(opts);
  console.log("no throw");
} catch (e) {
  console.log("threw", (e as Error).message);
}
console.log("after");
