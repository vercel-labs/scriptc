// Connection churn over Duplex pairs: every TLS connection wraps a stream,
// registers listeners on it, and copies its options record. A helper that
// keeps any of those retained results alive keeps the stream, the options
// record and their captured state reachable after the connection is gone, so
// the heap at the end of this run is the evidence: the three series below
// cover the plain form, the spread/merged options form, and a plain net
// server whose accepted connections publish to the diagnostics channels.
import { readFileSync } from "node:fs";
import { Duplex } from "node:stream";
import * as tls from "node:tls";
import * as net from "node:net";
import * as dc from "node:diagnostics_channel";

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
const SERIES = 3;
let done = 0;
const before = process.memoryUsage().heapUsed;

type Opener = (next: () => void) => void;

// tls.connect over a Duplex, passing the options as a literal and as a
// spread record (the merged-options path copies that record per call).
function tlsDuplex(spread: boolean): Opener {
  return (next) => {
    const [clientSide, serverSide] = pair();
    const server = new tls.TLSSocket(serverSide, { isServer: true, cert, key });
    const options = { socket: clientSide, servername: "localhost", ca };
    const client = spread ? tls.connect({ ...options }) : tls.connect(options);
    server.on("secure", () => server.end("pong"));
    client.on("data", () => {});
    client.on("end", () => {
      client.destroy();
      server.destroy();
      done++;
      setTimeout(next, 0);
    });
  };
}

// A plain net server: every accepted connection publishes to the diagnostics
// channels when that unit is linked, and to nothing when it is not.
function netAccepted(): Opener {
  return (next) => {
    dc.channel("net.server.socket").hasSubscribers;
    const server = net.createServer((sock) => sock.end("ok"));
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as net.AddressInfo;
      const sock = net.connect(address.port, "127.0.0.1", () => sock.end());
      sock.resume(); /* flow, so the peer's end and close arrive */
      sock.on("error", () => {});
      sock.on("close", () =>
        server.close(() => {
          done++;
          setTimeout(next, 0);
        }),
      );
    });
  };
}

const ops: Opener[] = [];
for (let i = 0; i < ROUNDS; i++) ops.push(tlsDuplex(false));
for (let i = 0; i < ROUNDS; i++) ops.push(tlsDuplex(true));
for (let i = 0; i < ROUNDS; i++) ops.push(netAccepted());

function series(rest: Opener[]): void {
  if (rest.length === 0) {
    console.log("churn closed every connection", done === ROUNDS * SERIES);
    // every series' per-connection state has to be gone; a leak keeps a
    // stream or an options record and its TLS state for each of them
    console.log("churn bounded", process.memoryUsage().heapUsed - before < 48 * 1024 * 1024);
    process.exit(0);
    return;
  }
  rest[0]!(() => series(rest.slice(1)));
}

series(ops);
