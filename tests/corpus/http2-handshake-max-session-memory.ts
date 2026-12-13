// performServerHandshake(socket, options) with maxSessionMemory: the budget
// bounds what the session's streams hold, so the same batch of requests that
// a 10 MB budget admits leaves a 1 MB budget refusing the ones past it with
// ENHANCE_YOUR_CALM — the session and the streams already admitted keep
// running. A budget below one megabyte counts as one (Node floors the option
// at 1), so the 1 MB and 0 rows stop at the same place.
import * as http2 from "node:http2";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
const REQUESTS = 70;
const STREAM_HEADER = "y".repeat(20_000);

function run(label: string, budget: number): Promise<void> {
  return new Promise((resolve) => {
    const sockets: import("node:net").Socket[] = [];
    let streams = 0;
    const server = createServer((socket) => {
      sockets.push(socket);
      const session = http2.performServerHandshake(socket, {
        maxSessionMemory: budget,
        settings: { maxConcurrentStreams: 100000 },
      });
      session.on("error", () => {});
      session.on("stream", (stream) => {
        streams++;
        stream.on("error", () => {});
        // never respond: the streams stay open and hold the session's memory
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      client.on("error", () => {});
      let refused = 0;
      let refusedRst = 0;
      let i = 0;
      const send = (): void => {
        if (i < REQUESTS) {
          const request = client.request({ ":path": `/r${i}`, "x": STREAM_HEADER });
          request.on("error", () => {});
          request.on("close", () => {
            if (request.rstCode !== 0) {
              refused++;
              if (refusedRst === 0) refusedRst = request.rstCode;
            }
          });
          request.resume();
          i++;
          setTimeout(send, 5);
          return;
        }
        setTimeout(() => {
          lines.push(`${label} admitted ${streams > 0}`);
          lines.push(`${label} refused ${refused > 0}`);
          lines.push(`${label} refused-rst ${refusedRst}`);
          lines.push(`${label} streams ${streams === REQUESTS ? "all" : "some"}`);
          lines.push(`${label} session alive ${!client.destroyed}`);
          client.destroy();
          setTimeout(() => {
            for (const socket of sockets) socket.destroy();
            server.close(() => resolve());
          }, 50);
        }, 800);
      };
      send();
    });
  });
}

await run("b1", 1);
await run("b10", 10);
await run("b0", 0);

for (const line of lines.sort()) console.log(line);
