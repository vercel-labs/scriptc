// https.Agent#getName reads options.host once and keeps the value: a port
// (or an earlier TLS field) whose Symbol.toPrimitive deletes options.host
// must not free the value the key still serializes. The row checks the
// result rather than the whole key: the set of TLS fields getName appends
// differs between Node patch releases.
import https from "node:https";

const agent = new https.Agent();

const deletedByPort = {
  host: "example.test",
  port: {
    [Symbol.toPrimitive](hint) {
      delete deletedByPort.host;
      return 443;
    },
  },
  servername: "s.test",
};
const portName = agent.getName(deletedByPort);
console.log(
  "port",
  deletedByPort.host === undefined,
  portName.startsWith("example.test:443:"),
  portName.length > 0,
);

const deletedByCiphers = {
  host: "example.test",
  port: 443,
  ciphers: {
    [Symbol.toPrimitive](hint) {
      delete deletedByCiphers.host;
      return "ciphers-text";
    },
  },
  servername: "s.test",
};
const cipherName = agent.getName(deletedByCiphers);
console.log(
  "ciphers",
  deletedByCiphers.host === undefined,
  cipherName.startsWith("example.test:443:"),
  cipherName.includes("ciphers-text"),
);
