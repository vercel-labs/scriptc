import tls from "node:tls";
import fs from "node:fs";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");

const identity = (label, host, info) => {
  const err = tls.checkServerIdentity(host, info);
  if (err === undefined) {
    console.log("identity", label, "match");
    return;
  }
  const coded = /** @type {any} */ (err);
  console.log("identity", label, coded.code, "|", coded.reason, "|", coded.message);
};

identity("idna san", "bücher.example", { subjectaltname: "DNS:xn--bcher-kva.example", subject: {} });
identity("idna cn", "bücher.example", { subject: { CN: "xn--bcher-kva.example" } });
identity("idna pattern", "bücher.example", { subjectaltname: "DNS:bücher.example", subject: {} });
identity("idna mixed case", "BÜCHER.example", { subjectaltname: "DNS:xn--bcher-kva.example", subject: {} });
identity("wildcard", "a.example.com", { subjectaltname: "DNS:*.example.com", subject: {} });
identity("wildcard deep", "a.b.example.com", { subjectaltname: "DNS:*.example.com", subject: {} });
identity("trailing dot", "example.com.", { subjectaltname: "DNS:example.com", subject: {} });
identity("upper host", "EXAMPLE.com", { subjectaltname: "DNS:example.com", subject: {} });
identity("non-canonical ip", "127.1", { subjectaltname: "IP Address:127.0.0.1", subject: {} });
identity("non-canonical hex", "0x7f.1", { subjectaltname: "IP Address:127.0.0.1", subject: {} });
identity("non-canonical int", "2130706433", { subjectaltname: "IP Address:127.0.0.1", subject: {} });
identity("ip san", "127.0.0.1", { subjectaltname: "IP Address:127.0.0.1", subject: {} });
identity("no names", "example.com", {});
identity("empty host", "", { subject: { CN: "example.com" } });

const run = (label, version) =>
  new Promise((done) => {
    const server = tls.createServer({ key, cert, minVersion: version, maxVersion: version }, (socket) => {
      socket.on("data", () => {
        const info = socket.getEphemeralKeyInfo();
        const keys = info === null ? "null" : Object.keys(info).join(",");
        socket.write(`${keys}|${typeof socket.exportKeyingMaterial(16, "label")}`);
        socket.end();
      });
    });
    server.listen(0, () => {
      const client = tls.connect(
        {
          port: server.address().port,
          host: "127.0.0.1",
          rejectUnauthorized: false,
          minVersion: version,
          maxVersion: version,
        },
        () => {
          const cipher = client.getCipher();
          console.log(label, "cipher", Object.keys(cipher).join(","), typeof cipher.version);
          const info = client.getEphemeralKeyInfo();
          console.log(
            label,
            "ephemeral",
            Object.keys(info).join(","),
            typeof info.type,
            typeof info.name,
            version === "TLSv1.2" ? `${info.type} ${info.name} ${info.size}` : "group",
          );
          console.log(
            label,
            "fragment",
            [511, 512, 16384, 16385].map((size) => client.setMaxSendFragment(size)).join(","),
          );
          for (const len of [16, 8160]) console.log(label, "keying", len, client.exportKeyingMaterial(len, "label").length);
          if (version === "TLSv1.3") {
            const hashBits = /SHA384/.test(cipher.standardName) ? 48 : 32;
            const max = 255 * hashBits;
            console.log(label, "keying suite max", client.exportKeyingMaterial(max, "label").length === max);
            try {
              client.exportKeyingMaterial(max + 1, "label");
              console.log(label, "keying suite max+1 accepted");
            } catch (e) {
              console.log(label, "keying suite max+1", e.name, e.code, e.message);
            }
          } else {
            for (const len of [8161, 20000]) {
              console.log(label, "keying", len, client.exportKeyingMaterial(len, "label").length);
            }
          }
          client.write("ping");
        },
      );
      client.on("data", (chunk) => console.log(label, "server", chunk.toString()));
      client.on("close", () => {
        console.log(label, "closed", client.getCipher(), client.getEphemeralKeyInfo());
        server.close();
        done(undefined);
      });
    });
  });

await run("tls13", "TLSv1.3");
await run("tls12", "TLSv1.2");

await new Promise((done) => {
  const server = tls.createServer({ key, cert, minVersion: "TLSv1.2", maxVersion: "TLSv1.2" }, (socket) => {
    socket.on("data", () => {});
    socket.end();
  });
  server.listen(0, () => {
    const client = tls.connect(
      {
        port: server.address().port,
        host: "127.0.0.1",
        servername: "localhost",
        rejectUnauthorized: false,
      },
      () => {
        const info = client.getEphemeralKeyInfo();
        console.log(
          "fallback ephemeral",
          Object.keys(info).join(","),
          info.type,
          info.name,
          info.size,
          client.getProtocol(),
        );
        client.end();
        server.close(() => done(undefined));
      },
    );
    client.on("error", () => {
      server.close(() => done(undefined));
    });
    client.resume();
  });
});

const pending = tls.connect({ port: 1, host: "127.0.0.1", rejectUnauthorized: false });
pending.on("error", () => {});
console.log("pre cipher", pending.getCipher(), pending.setMaxSendFragment(512));
try {
  pending.exportKeyingMaterial(16, "label");
  console.log("pre keying accepted");
} catch (e) {
  console.log("pre keying", e.name, e.code, e.message);
}
pending.on("close", () => process.exit(0));
pending.destroy();
