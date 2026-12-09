// tls.connect over a socket that cannot be adopted (not connected), with the
// owned options a custom verifier and a CRL list: the call must release what
// it took (LeakSanitizer row, pairing findings 1513/1528). Node accepts the
// shape and returns a wrapper; scriptc refuses it at the call, so the loop
// only prints that it ran.
import net from "node:net";
import tls from "node:tls";
import { readFileSync } from "node:fs";

const crl = readFileSync("tests/fixtures/server/certs/crl-clean.pem");
for (let i = 0; i < 25; i++) {
  const sock = new net.Socket();
  try {
    const t = tls.connect({ socket: sock, checkServerIdentity: () => undefined, crl });
    t.on("error", () => {});
  } catch {
    /* scriptc refuses the unconnected socket at the call (SC2020) */
  }
  sock.destroy();
}
console.log("looped");
