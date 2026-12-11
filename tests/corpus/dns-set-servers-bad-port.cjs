// dns.setServers rejects a port outside 0..65535 with ERR_SOCKET_BAD_PORT
// before it touches the resolver. The message renders the rejected number
// through the runtime's argument-error ladder, which borrows the value it
// renders, so this program pins the error shape and message for both address
// families, on the module setter and on a Resolver, and confirms a rejected
// list leaves the resolver's servers unchanged — including a valid prefix
// before the bad entry.
const dns = require("node:dns");

function attempt(label, run) {
  try {
    run();
    console.log(label, "accepted");
  } catch (e) {
    console.log(label, e.name, e.code, e.message);
  }
}

const before = dns.getServers().join(",");
for (const entry of ["127.0.0.1:70000", "127.0.0.1:65536", "1.2.3.4:4294967295", "[::1]:70000", "[::1]:65536"]) {
  attempt(`set ${entry}`, () => dns.setServers([entry]));
}

const resolver = new dns.Resolver();
resolver.setServers(["127.0.0.1"]);
attempt("resolver", () => resolver.setServers(["127.0.0.1:70000"]));
console.log("resolver kept", resolver.getServers().join(","));

const prefix = ["127.0.0.2", "127.0.0.1:99999"];
for (let i = 0; i < 3; i++) attempt("prefix", () => dns.setServers(prefix));
console.log("kept", dns.getServers().join(",") === before);
