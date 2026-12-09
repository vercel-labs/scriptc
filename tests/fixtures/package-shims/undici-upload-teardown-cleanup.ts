// A streamed upload torn down while a chunk is in flight closes its source:
// the write loop's early exit runs the iterator's return(), as a for-await
// loop does, instead of leaving the cleanup to a later socket event.
import { Agent, request } from "undici";
import * as net from "node:net";

const chunk = Buffer.alloc(64 * 1024, 97);

let cleaned = false;
let pulls = 0;
const peer = net.createServer((sock) => {
  sock.on("error", () => {});
  sock.on("data", () => {});
});

peer.listen(0, "127.0.0.1", () => {
  const address = peer.address();
  if (address === null || typeof address === "string") return;
  const agent = new Agent({ connections: 1 });
  const body = {
    [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
      return {
        next(): Promise<IteratorResult<Uint8Array>> {
          pulls++;
          if (pulls === 3) agent.destroy();
          return Promise.resolve({ value: chunk, done: false });
        },
        return(): Promise<IteratorResult<Uint8Array>> {
          cleaned = true;
          return Promise.resolve({ value: undefined as never, done: true });
        },
      };
    },
  };
  request(`http://127.0.0.1:${address.port}/`, {
    method: "POST",
    body: body as never,
    dispatcher: agent,
  }).catch(() => {
    /* the teardown rejects the request */
  });
  setTimeout(() => {
    console.log("cleaned", cleaned, "pulls", pulls > 0);
    peer.close();
  }, 300);
});
