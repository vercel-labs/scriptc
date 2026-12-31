// TLS 1.3's hybrid post-quantum group: the default handshake negotiates
// X25519MLKEM768 (RFC 10024) on both ends, getEphemeralKeyInfo reports it as a
// TLSGroup without a size, ecdhCurve selects another group by OpenSSL's name,
// and a server whose list holds only the hybrid refuses a client that offers
// only X25519 with the handshake_failure alert.
import * as tls from "node:tls";
import { readFileSync } from "node:fs";

const cert = readFileSync("tests/fixtures/server/certs/localhost.pem");
const key = readFileSync("tests/fixtures/server/certs/localhost-key.pem");

function ephemeral(socket: tls.TLSSocket): string {
  const info = socket.getEphemeralKeyInfo() as { type: string; name?: string; size?: number };
  const size = info.size === undefined ? "-" : String(info.size);
  return `${info.type} ${String(info.name ?? "-")} ${size}`;
}

function handshake(
  serverOptions: { ecdhCurve?: string },
  clientOptions: { ecdhCurve?: string },
  label: string,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const server =
      serverOptions.ecdhCurve === undefined
        ? tls.createServer({ key, cert }, (socket) => socket.end())
        : tls.createServer({ key, cert, ecdhCurve: serverOptions.ecdhCurve }, (socket) =>
            socket.end(),
          );
    server.on("tlsClientError", () => {});
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      const client =
        clientOptions.ecdhCurve === undefined
          ? tls.connect({ port, host: "127.0.0.1", rejectUnauthorized: false }, () => {
              console.log(label, client.getProtocol(), ephemeral(client));
              client.end();
            })
          : tls.connect(
              {
                port,
                host: "127.0.0.1",
                rejectUnauthorized: false,
                ecdhCurve: clientOptions.ecdhCurve,
              },
              () => {
                console.log(label, client.getProtocol(), ephemeral(client));
                client.end();
              },
            );
      client.on("data", () => {});
      client.on("error", (err: NodeJS.ErrnoException) => {
        console.log(label, "error", err.code ?? "error");
      });
      client.on("close", () => server.close(() => resolve()));
    });
  });
}

/* A server whose options carry ecdhCurve the way Node reads it: an accessor
 * runs, and a documented option inherited from the record's prototype
 * counts. */
function serveOptions(options: Record<string, unknown>, label: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const server = tls.createServer(options, (socket: tls.TLSSocket) => socket.end());
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      const client = tls.connect({ port, host: "127.0.0.1", rejectUnauthorized: false }, () => {
        console.log(label, client.getProtocol(), ephemeral(client));
        client.end();
      });
      client.on("data", () => {});
      client.on("error", (err: NodeJS.ErrnoException) => {
        console.log(label, "error", err.code ?? "error");
      });
      client.on("close", () => server.close(() => resolve()));
    });
  });
}

await handshake({}, {}, "default");
await handshake({}, { ecdhCurve: "X25519MLKEM768" }, "hybrid asked");
await handshake({}, { ecdhCurve: "X25519" }, "x25519");
await handshake({ ecdhCurve: "P-256" }, { ecdhCurve: "P-256" }, "p256 both");
await handshake({ ecdhCurve: "X25519" }, {}, "server x25519 only");
await handshake({ ecdhCurve: "X25519MLKEM768" }, { ecdhCurve: "X25519" }, "no common group");
try {
  tls.connect({ port: 1, host: "127.0.0.1", ecdhCurve: "BOGUS" });
} catch (err) {
  console.log("bad name", (err as NodeJS.ErrnoException).code ?? "error");
}

const getterOptions: Record<string, unknown> = {
  key,
  cert,
  get ecdhCurve(): string {
    return "X25519";
  },
};
await serveOptions(getterOptions, "accessor ecdhCurve");

const prototype: Record<string, unknown> = { ecdhCurve: "P-256" };
const inherited = Object.create(prototype) as Record<string, unknown>;
inherited["key"] = key;
inherited["cert"] = cert;
await serveOptions(inherited, "inherited ecdhCurve");

/* server.setSecureContext(options) builds a fresh context in Node, so the
 * group list is the new options' one — and the default order again when they
 * carry no ecdhCurve. */
function connectOnce(port: number, label: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const client = tls.connect({ port, host: "127.0.0.1", rejectUnauthorized: false }, () => {
      console.log(label, client.getProtocol(), ephemeral(client));
      client.end();
    });
    client.on("data", () => {});
    client.on("error", (err: NodeJS.ErrnoException) => {
      console.log(label, "error", err.code ?? "error");
    });
    client.on("close", () => resolve());
  });
}

await new Promise<void>((resolve) => {
  const server = tls.createServer({ key, cert }, (socket) => socket.end());
  server.listen(0, "127.0.0.1", () => {
    const port = (server.address() as { port: number }).port;
    void (async () => {
      await connectOnce(port, "setSecureContext default");
      server.setSecureContext({ key, cert, ecdhCurve: "P-256" });
      await connectOnce(port, "setSecureContext p256");
      server.setSecureContext({ key, cert });
      await connectOnce(port, "setSecureContext cleared");
      server.close(() => resolve());
    })();
  });
});
