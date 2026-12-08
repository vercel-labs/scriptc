// tls.connect validates and orders its `ciphers` option with OpenSSL's
// cipher-string algorithm: `!` excludes a suite for the rest of the string,
// `-` removes it but a later selector can add it back, `+` moves a suite to
// the end, a name carrying a '+' intersects the operands' attribute masks
// (the operands after it still apply), and @SECLEVEL/@STRENGTH directives
// apply (an invalid directive is ERR_SSL_INVALID_COMMAND). Every dial here is
// refused on the loopback port, so only the option's synchronous validation
// shows, except the last section: it asks a listening peer for the verdict a
// TLS 1.2 bound reaches when the level leaves no suite.
import * as net from "node:net";
import { connect } from "node:tls";
const table: string[] = [
  "AES128-SHA",
  "AES256-SHA:AES128-SHA:+AES256-SHA",
  "!AES128-SHA",
  "AES128-SHA:!AES128-SHA",
  "!AES128-SHA:AES128-SHA",
  "-AES128-SHA",
  "AES128-SHA:-AES128-SHA:AES128-SHA",
  "AES128-SHA:!AES128-SHA:AES256-SHA",
  "DEFAULT:!AES128-SHA:DEFAULT",
  "DEFAULT:!kRSA:AES256-SHA",
  "AES256-SHA:AES128-SHA:@STRENGTH",
  "AES128-SHA:@SECLEVEL=0",
  "AES128-SHA:@SECLEVEL=2",
  "AES128-SHA:@SECLEVEL=5",
  "DEFAULT:@SECLEVEL=9",
  "DEFAULT:@FOO",
  "ALL",
  "HIGH:!aRSA",
  "AES128-SHA:DEFAULT",
  "!AES128-SHA:DEFAULT",
  "AES128-SHA:ALL",
  "DEFAULT:AES128-SHA",
  "AES128-SHA:COMPLEMENTOFDEFAULT",
  "DEFAULT:!@SECLEVEL=5",
  "DEFAULT:@SECLEVEL=01",
  "DEFAULTX",
  ":DEFAULT",
  "::DEFAULT",
  "DEFAULT!AES128-SHA",
  "DEFAULT@SECLEVEL=3",
  "DEFAULT!kRSA",
  "DEFAULT@SECLEVEL=01",
  "DEFAULT!@SECLEVEL=5",
  // An intersection resolves to the operands' attribute masks, so a suffix
  // after it is its own rule: `!kRSA` then empties the list, and `@BAD` is
  // the invalid command. A trailing '+' after an operand the parser cannot
  // place is part of the abandoned rule, and `kDHE+AES` names suites this
  // engine does not offer, which the option still accepts.
  "AES128-SHA:!AES+ECDHE!kRSA",
  "AES128-SHA:!AES+ECDHE@BAD",
  "AES128-SHA:!AES+ECDHE",
  "AES128-SHA:!AES+DEFAULT+",
  "AES128-SHA:!AES+CHACHA20+",
  "AES128-SHA:!kRSA+AES+ECDHE",
  "!AES+DEFAULT",
  "kDHE+AES",
  "kDHE+AES:AES128-SHA",
  // `-` deactivates a suite and moves it to the front, where the later
  // addition appends it first.
  "AES128-SHA:AES256-SHA:-AES+SHA1:AES+SHA1",
  "HIGH:-kRSA+AES:AES+SHA1",
  "AES128-SHA:!AES+ECDHE!kRSA:AES256-SHA",
];
for (const ciphers of table) {
  try {
    const socket = connect({ host: "127.0.0.1", port: 1, ciphers, rejectUnauthorized: false });
    socket.on("error", () => {});
    socket.destroy();
    console.log(JSON.stringify(ciphers), "ok");
  } catch (error) {
    console.log(JSON.stringify(ciphers), "err", (error as NodeJS.ErrnoException).code);
  }
}

// Under a TLS 1.2 bound, a suite OpenSSL carries but this engine cannot offer
// still leaves the option valid when the security level keeps it: @SECLEVEL=0
// and 2 keep DHE-RSA-AES128-GCM-SHA256, so the dial starts rather than
// reporting no ciphers available. The Suite B modes select their own TLS 1.2
// suites whichever bound the dial sets.
const tls12Table: string[] = [
  "DHE-RSA-AES128-GCM-SHA256:@SECLEVEL=0",
  "DHE-RSA-AES128-GCM-SHA256:@SECLEVEL=2",
  "DHE-RSA-AES256-GCM-SHA384",
  "SUITEB128",
];
for (const ciphers of tls12Table) {
  try {
    const socket = connect({
      host: "127.0.0.1",
      port: 1,
      ciphers,
      minVersion: "TLSv1.2",
      maxVersion: "TLSv1.2",
      rejectUnauthorized: false,
    });
    socket.on("error", () => {});
    socket.destroy();
    console.log(JSON.stringify(ciphers), "ok");
  } catch (error) {
    console.log(JSON.stringify(ciphers), "err", (error as NodeJS.ErrnoException).code);
  }
}

// A level that refuses every suite the string selects leaves OpenSSL's TLS 1.2
// list empty, and a TLS 1.2 bound then reports ERR_SSL_NO_CIPHERS_AVAILABLE
// instead of starting a handshake: NULL-SHA encrypts nothing (0 bits) and ADH
// authenticates no one, so level 1 refuses both while level 0 keeps them. The
// client builds no ClientHello, so a plain TCP listener answers the dial.
const refused: string[] = ["NULL-SHA:@SECLEVEL=1", "ADH-AES128-GCM-SHA256:@SECLEVEL=1"];
const accepted: net.Socket[] = [];
const peer = net.createServer((raw) => {
  accepted.push(raw);
});
function dialRefused(): void {
  const ciphers = refused.shift();
  if (ciphers === undefined) {
    for (const raw of accepted) raw.destroy();
    peer.close();
    return;
  }
  try {
    const socket = connect({
      host: "127.0.0.1",
      port: (peer.address() as net.AddressInfo).port,
      ciphers,
      minVersion: "TLSv1.2",
      maxVersion: "TLSv1.2",
      rejectUnauthorized: false,
    });
    socket.on("error", (error: NodeJS.ErrnoException) => {
      console.log(JSON.stringify(ciphers), "err", error.code);
      dialRefused();
    });
  } catch (error) {
    console.log(JSON.stringify(ciphers), "err", (error as NodeJS.ErrnoException).code);
    dialRefused();
  }
}
peer.listen(0, "127.0.0.1", dialRefused);
