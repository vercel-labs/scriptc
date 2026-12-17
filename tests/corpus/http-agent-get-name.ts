// http.Agent#getName is the key the agent pools connections under, and
// https.Agent appends one field per TLS option so option sets that differ in
// any of them never share a socket. Node's shape:
//
//   host:port:localAddress[:family][:socketPath]
//
// with a falsy port or localAddress contributing nothing, and the https
// fields appended in Node's order, each after its own ':' — a truthy option
// contributes String(value) (so a ca given as a string and the same bytes as
// a Buffer key the same), arrays join with ',', sigalgs is JSON, and the
// definedness-tested options (rejectUnauthorized, honorCipherOrder,
// secureOptions, …) contribute even when falsy. ALPNProtocols and the other
// newer options are not part of the key, as in Node.
import * as http from "node:http";
import * as https from "node:https";

const agent = new http.Agent();
const secure = new https.Agent();

function show(label: string, name: string): void {
  console.log(`${label} ${JSON.stringify(name)}`);
}

show("empty", agent.getName({}));
show("host-port", agent.getName({ host: "h", port: 8080 }));
show("port-zero", agent.getName({ host: "h", port: 0 }));
show("host-only", agent.getName({ host: "h" }));
show("family-4", agent.getName({ host: "h", family: 4 }));
show("family-6", agent.getName({ host: "h", family: 6 }));
show("socket-path", agent.getName({ host: "h", socketPath: "/tmp/sock" }));
show("local-address", agent.getName({ host: "h", localAddress: "::1", family: 6 }));
show(
  "all-base",
  agent.getName({ host: "h", port: 80, localAddress: "1.2.3.4", family: 4, socketPath: "/s" }),
);

show("https-default", secure.getName({ host: "h", port: 443 }));
show("https-no-port", secure.getName({ host: "h" }));

const tls = {
  host: "h",
  port: 443,
  ca: "CA",
  cert: Buffer.from("CERT"),
  rejectUnauthorized: false,
  servername: "s",
  minVersion: "TLSv1.2",
  secureOptions: 0,
  honorCipherOrder: false,
  sigalgs: ["a", "b"],
};
show("https-tls", secure.getName(tls));

show("https-ca-buffer", secure.getName({ host: "h", port: 443, ca: Buffer.from("CA") }));
show("https-ca-array", secure.getName({ host: "h", port: 443, ca: ["A", "BB"] }));
show("https-ca-array-buffer", secure.getName({ host: "h", port: 443, ca: [Buffer.from("A")] }));
show("https-ca-empty-string", secure.getName({ host: "h", port: 443, ca: "" }));
show("https-ca-empty-array", secure.getName({ host: "h", port: 443, ca: [] }));
show(
  "https-alpn",
  secure.getName({ host: "h", port: 443, ALPNProtocols: ["h2", "http/1.1"] }),
);
show("https-servername-is-host", secure.getName({ host: "h", port: 443, servername: "h" }));
show("https-reject-true", secure.getName({ host: "h", port: 443, rejectUnauthorized: true }));
show(
  "https-everything-off",
  secure.getName({ host: "h", port: 443, rejectUnauthorized: undefined }),
);

// pfx: a single value is String(pfx) (the passphrase is not part of it); an
// array appends each entry's buf (or the entry) and passphrase (or the
// option's) between colons.
show("https-pfx-string", secure.getName({ host: "h", port: 443, pfx: "P" }));
show("https-pfx-string-pass", secure.getName({ host: "h", port: 443, pfx: "P", passphrase: "x" }));
show("https-pfx-buffer", secure.getName({ host: "h", port: 443, pfx: Buffer.from("P") }));
show("https-pfx-array", secure.getName({ host: "h", port: 443, pfx: ["A", "BB"] }));
show(
  "https-pfx-array-buffers",
  secure.getName({ host: "h", port: 443, pfx: [Buffer.from("A"), Buffer.from("BB")] }),
);
show(
  "https-pfx-entries",
  secure.getName({ host: "h", port: 443, pfx: [{ buf: "A", passphrase: "pa" }, { buf: "BB" }] }),
);
show(
  "https-pfx-entries-pass",
  secure.getName({ host: "h", port: 443, pfx: [{ buf: "A" }, { buf: "BB" }], passphrase: "x" }),
);
show(
  "https-pfx-object",
  secure.getName({ host: "h", port: 443, pfx: { buf: "A", passphrase: "p" } }),
);
