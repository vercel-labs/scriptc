// Backpressure over a Duplex: the TLS socket's pause() has to reach the
// inner stream, so a slow reader stops the peer instead of the runtime
// queueing ciphertext without a bound. The client pauses while the server
// pushes a payload larger than the queue's high-water mark, then resumes and
// must receive every byte, in order.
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

const PAYLOAD = 512 * 1024;
const body = Buffer.alloc(PAYLOAD, 7);

const [clientSide, serverSide] = pair();
const server = new tls.TLSSocket(serverSide, { isServer: true, cert, key });
const client = tls.connect({ socket: clientSide, servername: "localhost", ca });

let got = 0;
let paused = false;

server.on("secure", () => {
  console.log("server secure", server.getProtocol(), server.authorized);
  server.end(body);
});

client.on("data", (chunk: Buffer) => {
  got += chunk.length;
  if (!paused) {
    paused = true;
    client.pause();
    console.log("client paused under the payload", got < PAYLOAD);
    setTimeout(() => {
      client.resume();
      console.log("client resumed");
      let waited = 0;
      const settle = () => {
        if (got < PAYLOAD && waited < 5000) {
          waited += 10;
          setTimeout(settle, 10);
          return;
        }
        console.log("client end with every byte", got === PAYLOAD);
        process.exit(0);
      };
      setTimeout(settle, 10);
    }, 50);
  }
});


