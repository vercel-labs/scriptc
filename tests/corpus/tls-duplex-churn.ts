// Connection churn over Duplex pairs: every TLS connection wraps a stream and
// registers listeners on it, so a helper that keeps the retained results of
// those registrations alive keeps the stream and its captured state reachable
// after the connection is gone. Each pair is closed before the next starts; a
// bounded heap at the end means the per-connection state was reclaimed.
import { readFileSync } from "node:fs";
import { Duplex } from "node:stream";
import * as tls from "node:tls";

const certs = "tests/fixtures/server/certs";
const ca = readFileSync(`${certs}/ca.pem`);
const cert = readFileSync(`${certs}/localhost.pem`);
const key = readFileSync(`${certs}/localhost-key.pem`);

function pair(): [Duplex, Duplex] {
  let left: Duplex;
  let right: Duplex;
  left = new Duplex({
    read() {},
    write(chunk: Buffer, _enc: string, done: () => void) {
      right.push(chunk);
      done();
    },
  });
  right = new Duplex({
    read() {},
    write(chunk: Buffer, _enc: string, done: () => void) {
      left.push(chunk);
      done();
    },
  });
  return [left, right];
}

const ROUNDS = 120;
const before = process.memoryUsage().heapUsed;
let done = 0;

function round(left: number): void {
  if (left === 0) {
    const after = process.memoryUsage().heapUsed;
    console.log("churn closed every connection", done === ROUNDS);
    console.log("churn bounded", after - before < 24 * 1024 * 1024);
    process.exit(0);
  }
  const [clientSide, serverSide] = pair();
  const server = new tls.TLSSocket(serverSide, { isServer: true, cert, key });
  const client = tls.connect({ socket: clientSide, servername: "localhost", ca });
  server.on("secure", () => server.end("pong"));
  client.on("data", () => {});
  client.on("end", () => {
    client.destroy();
    server.destroy();
    done++;
    setTimeout(() => round(left - 1), 0);
  });
}

round(ROUNDS);
