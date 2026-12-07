// tls.connect validates and orders its `ciphers` option with OpenSSL's
// cipher-string algorithm: `!` excludes a suite for the rest of the string,
// `-` removes it but a later selector can add it back, `+` moves a suite to
// the end, and @SECLEVEL/@STRENGTH directives apply (an invalid directive is
// ERR_SSL_INVALID_COMMAND). Every connection here is refused on the loopback
// port, so only the synchronous validation shows.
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
