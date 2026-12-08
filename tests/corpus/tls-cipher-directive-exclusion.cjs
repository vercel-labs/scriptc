// A cipher-string class exclusion after an @ directive still applies: the
// directive carries no suite, and the tokens that follow it are read.
const tls = require("node:tls");
function attempt(label, ciphers) {
  try {
    const socket = tls.connect({ host: "127.0.0.1", port: 1, ciphers });
    socket.on("error", (error) => console.log(label, "error", error.code));
    socket.on("connect", () => console.log(label, "connected"));
  } catch (error) {
    console.log(label, "threw", error.code);
  }
}
attempt("comma-after-directive", "AES128-SHA:@SECLEVEL=0,!AES128-SHA");
attempt("space-after-directive", "AES128-SHA:@STRENGTH !AES128-SHA");
setTimeout(() => console.log("done"), 120);
