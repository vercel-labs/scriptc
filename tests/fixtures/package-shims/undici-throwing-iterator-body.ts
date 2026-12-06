/* A streamed body whose Symbol.asyncIterator method throws: the request must
 * reject (the thrown error reaches the caller) and the process must keep
 * running, as undici does — the throw must not escape the upload path. */
import { request } from "undici";
import * as http from "node:http";

const healthy = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    res.statusCode = 204;
    res.end();
  });
});

healthy.listen(0, "127.0.0.1", () => {
  const address = healthy.address();
  if (address === null || typeof address === "string") return;
  // The protocol check reads the property once; the upload path reads it
  // again. A second access that throws must still reject, not escape.
  let reads = 0;
  const body = {
    get [Symbol.asyncIterator](): () => AsyncIterator<Uint8Array> {
      reads++;
      if (reads > 1) throw new Error("iterator getter boom");
      return function (this: unknown): AsyncIterator<Uint8Array> {
        return {
          next: () => Promise.resolve({ done: true, value: undefined as never }),
        };
      };
    },
  };
  void (async () => {
    try {
      const res = await request(`http://127.0.0.1:${address.port}/`, {
        method: "POST",
        body: body as never,
      });
      console.log(`response ${res.statusCode}`);
      await res.body.dump();
    } catch (error) {
      console.log(`rejected ${(error as Error).name}:${(error as Error).message}`);
    }
    healthy.close(() => {
      console.log("survived");
    });
  })();
});
