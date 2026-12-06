/* A streamed body whose Symbol.asyncIterator throws fails the request with
 * that error, as undici's writeIterable does — it must not escape the
 * dispatch path and kill the process. */
import { request } from "undici";
import * as net from "node:net";

const peer = net.createServer((sock) => {
  sock.on("error", () => {});
  sock.on("data", () => {});
});

peer.listen(0, "127.0.0.1", () => {
  const address = peer.address();
  if (address === null || typeof address === "string") return;
  const body = {
    [Symbol.asyncIterator]() {
      throw new Error("iter fail");
    },
  };
  request(`http://127.0.0.1:${address.port}/`, { method: "POST", body })
    .then(() => {
      console.log("resolved");
    })
    .catch((err: Error) => {
      console.log("rejected", err.message);
    });
  setTimeout(() => {
    peer.close();
  }, 200);
});
