// tls.connect rejects an invalid `ciphers` value synchronously. The
// connect listener is registered on the socket first, so a rejected call
// has to release it exactly once: the socket it was moved to releases it,
// and the rejection path must not release it again. The loop repeats the
// call enough for a sanitized build to report a double release.
const tls = require("node:tls");

let invoked = 0;
for (let i = 0; i < 2000; i++) {
  const connectListener = () => {
    invoked += i;
  };
  try {
    tls.connect(
      {
        host: "127.0.0.1",
        port: 1,
        ciphers: "NOT-A-CIPHER",
        rejectUnauthorized: false,
      },
      connectListener,
    );
  } catch (err) {
    if (err.code !== "ERR_SSL_NO_CIPHER_MATCH") throw err;
  }
}
console.log("done", invoked);
