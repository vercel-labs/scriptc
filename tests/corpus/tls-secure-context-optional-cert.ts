// tls.createSecureContext's cert/key options accept the `Uint8Array |
// undefined` a Promise.all destructuring types (the element reads as
// optional even though the fulfilled tuple always carries the Buffer):
// undefined is Node's absent option, so the context builds without it.
import * as fs from "node:fs";
import * as tls from "node:tls";

const certs = "tests/fixtures/server/certs";
const [cert, key] = await Promise.all([
  fs.promises.readFile(`${certs}/localhost.pem`),
  fs.promises.readFile(`${certs}/localhost-key.pem`),
]);

tls.createSecureContext({ cert, key });
console.log("pair ok");

// An explicit undefined cert is the absent option, like Node.
tls.createSecureContext({ cert: undefined, key });
console.log("undefined cert ok");

tls.createSecureContext({
  cert: fs.readFileSync(`${certs}/localhost.pem`, "utf8"),
  key: fs.readFileSync(`${certs}/localhost-key.pem`, "utf8"),
});
console.log("strings ok");
