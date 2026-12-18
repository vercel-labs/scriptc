// cluster.fork converts each env value with ToString on a value the env
// object holds. This one's Symbol.toPrimitive getter deletes the only entry
// that owns it and answers the converter, so the conversion still runs on a
// live receiver, as it does in Node.

const cluster = require("node:cluster");

if (cluster.isPrimary) {
  const env = {};
  env.X = Object.defineProperty({}, Symbol.toPrimitive, {
    get() {
      delete env.X;
      return (hint) => `sole-${hint}`;
    },
  });
  const worker = cluster.fork(env);
  worker.on("exit", (code) => {
    console.log("primary saw exit", code);
    process.exit(0);
  });
} else {
  console.log("worker sees", process.env.X);
  process.exit(0);
}
