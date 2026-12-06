// requestTls's TLS client settings reach the origin dial through a CONNECT
// proxy: a client certificate satisfies an origin that demands one, a
// version bound changes the negotiated protocol, and an invalid version is
// rejected by the dial. The proxy and the origins run in this program; the
// certificates are the tests directory's (an authority for the origins and
// a separate authority for the client certificates). The expected output
// is undici 5.29.0's under Node 24: the built-in undici must answer the
// same.
import { readFileSync } from "node:fs";
import * as https from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import * as net from "node:net";
import * as tls from "node:tls";
import { ProxyAgent, request } from "undici";

const pem = (name: string): string => readFileSync(`tls/${name}`, "utf8");
const ca = pem("ca.pem");

const answer =
  (label: string) =>
  (req: IncomingMessage, res: ServerResponse): void => {
    res.end(`${label} ${req.method} ${req.url}`);
  };
// An origin that requires a client certificate from the client authority.
const mutual = https.createServer(
  {
    key: pem("named.key"),
    cert: pem("named.pem"),
    requestCert: true,
    rejectUnauthorized: true,
    ca: pem("client-ca.pem"),
  },
  answer("mutual"),
);
// An origin that speaks TLS through a raw socket, so the answer can name
// the protocol the handshake negotiated.
const versioned = tls.createServer({ key: pem("named.key"), cert: pem("named.pem") }, (socket) => {
  const body = `version ${String(socket.getProtocol())}`;
  socket.once("data", () => {
    socket.end(
      `HTTP/1.1 200 OK\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`,
    );
  });
  socket.on("error", () => {});
});

const tunnel = (socket: net.Socket): void => {
  let head = "";
  let tunnelled = false;
  socket.on("data", (chunk: Buffer) => {
    if (tunnelled) return;
    head += chunk.toString("latin1");
    const end = head.indexOf("\r\n\r\n");
    if (end < 0) return;
    tunnelled = true;
    const target = head.split(" ")[1] ?? "";
    const upstream = net.connect(Number(target.slice(target.lastIndexOf(":") + 1)), "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    open.push(upstream);
    upstream.on("error", () => socket.destroy());
    upstream.on("close", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
    socket.on("close", () => upstream.destroy());
  });
  socket.on("error", () => {});
};
const proxy = net.createServer(tunnel);
// An accepted connection that never speaks: the origin TLS handshake stalls.
const silent = net.createServer((socket) => socket.on("error", () => {}));
// Every accepted and tunnelled socket, destroyed at the end so a failed or
// stalled handshake cannot keep the program alive.
const open: net.Socket[] = [];
for (const server of [proxy, silent]) {
  server.on("connection", (socket: net.Socket) => {
    open.push(socket);
  });
}

function listen(server: net.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port));
  });
}

async function main(): Promise<void> {
  const mutualPort = await listen(mutual);
  const versionedPort = await listen(versioned);
  const silentPort = await listen(silent);
  const proxyPort = await listen(proxy);
  const uri = `http://127.0.0.1:${proxyPort}`;

  async function cell(label: string, target: string, make: () => ProxyAgent): Promise<void> {
    try {
      const agent = make();
      try {
        const res = await request(target, { dispatcher: agent });
        console.log(`${label}: ${res.statusCode} ${await res.body.text()}`);
      } finally {
        await agent.close().catch(() => {});
      }
    } catch (err) {
      const error = err as { name?: string; code?: unknown; message?: string };
      console.log(
        `${label}: threw ${String(error.name)} ${String(error.code ?? "-")}: ${String(error.message)}`,
      );
    }
  }

  /** Whether the request answered at all, for a failure whose TLS error text
   * is OpenSSL's under Node and the engine's here. */
  async function outcome(label: string, target: string, make: () => ProxyAgent): Promise<void> {
    let answered = false;
    try {
      const agent = make();
      try {
        const res = await request(target, { dispatcher: agent });
        await res.body.text();
        answered = true;
      } finally {
        await agent.close().catch(() => {});
      }
    } catch {
      answered = false;
    }
    console.log(`${label}: ${answered ? "answered" : "rejected"}`);
  }

  /** An error whose message carries OpenSSL's per-connection text: compare
   * the name and code only. */
  async function codeCell(label: string, target: string, make: () => ProxyAgent): Promise<void> {
    try {
      const agent = make();
      try {
        const res = await request(target, { dispatcher: agent });
        await res.body.text();
        console.log(`${label}: answered`);
      } finally {
        await agent.close().catch(() => {});
      }
    } catch (err) {
      const error = err as { name?: string; code?: unknown };
      console.log(`${label}: threw ${String(error.name)} ${String(error.code ?? "-")}`);
    }
  }

  const mutualUrl = `https://origin.test:${mutualPort}/m`;
  const versionedUrl = `https://origin.test:${versionedPort}/v`;
  const silentUrl = `https://origin.test:${silentPort}/s`;
  await cell("client certificate", mutualUrl, () =>
    new ProxyAgent({
      uri,
      requestTls: { ca, cert: pem("client.pem"), key: pem("client.key") },
    }),
  );
  await cell("version bound", versionedUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, maxVersion: "TLSv1.2" } }),
  );
  await cell("version default", versionedUrl, () => new ProxyAgent({ uri, requestTls: { ca } }));
  await cell("cipher offered", versionedUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, ciphers: "TLS_AES_256_GCM_SHA384" } }),
  );
  await outcome("cipher excluded", versionedUrl, () =>
    new ProxyAgent({
      uri,
      requestTls: {
        ca,
        ciphers: "ECDHE-RSA-AES256-GCM-SHA384",
        maxVersion: "TLSv1.2",
      },
    }),
  );
  await cell("cipher TLS 1.2 only", versionedUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, ciphers: "ECDHE-ECDSA-AES256-GCM-SHA384" } }),
  );
  await cell("cipher empty", versionedUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, ciphers: "" } }),
  );
  await cell("cipher keyword", versionedUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, ciphers: "DEFAULT:!aNULL:!MD5" } }),
  );
  await cell("cipher CBC name", versionedUrl, () =>
    new ProxyAgent({
      uri,
      requestTls: { ca, ciphers: "ECDHE-ECDSA-AES128-SHA", maxVersion: "TLSv1.2" },
    }),
  );
  await cell("cipher no match", versionedUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, ciphers: "NOT-A-CIPHER" } }),
  );
  // A list that only removes names starts from nothing, so the dial rejects
  // it; whitespace is not the empty string, and a tab is a bad command.
  await cell("cipher removal only", versionedUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, ciphers: "!aNULL:!MD5" } }),
  );
  await cell("cipher spaces", versionedUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, ciphers: "   " } }),
  );
  await cell("cipher tab", versionedUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, ciphers: "\t" } }),
  );
  await cell("ciphersuites TLS 1.3", versionedUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, ciphersuites: "TLS_AES_256_GCM_SHA384" } }),
  );
  // `ciphersuites` is not a tls.connect option: Node ignores it entirely,
  // whatever it names, so the TLS 1.3 defaults always stay.
  await cell("ciphersuites unknown", versionedUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, ciphersuites: "NOT-A-SUITE" } }),
  );
  await cell("ciphersuites TLS 1.2 name", versionedUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, ciphersuites: "ECDHE-RSA-AES256-GCM-SHA384" } }),
  );
  await cell("ciphersuites removal", versionedUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, ciphersuites: "!TLS_AES_128_GCM_SHA256" } }),
  );
  // A string of separators is Node's invalid-argument TypeError. A ciphers
  // string whose only names are TLS 1.3 suites takes every TLS 1.2 suite
  // away, so a TLS 1.2 version bound has nothing to negotiate.
  await cell("cipher colon only", versionedUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, ciphers: ":" } }),
  );
  await codeCell("cipher TLS 1.3 only max 1.2", versionedUrl, () =>
    new ProxyAgent({
      uri,
      requestTls: { ca, ciphers: "TLS_AES_128_GCM_SHA256", maxVersion: "TLSv1.2" },
    }),
  );
  await cell("connect timeout", silentUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, timeout: 50 } }),
  );
  await cell("keepAlive", versionedUrl, () =>
    new ProxyAgent({ uri, requestTls: { ca, keepAlive: true } }),
  );

  for (const socket of open) socket.destroy();
  proxy.close();
  mutual.close();
  versioned.close();
  silent.close();
}

void main();
