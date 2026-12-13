// Six node:http2 failures the errors chapter documents and no other corpus
// program reaches: the ALTSVC and ORIGIN frame length caps, their refusals of
// an opaque origin, a peer's error GOAWAY (the session error), and the
// compatibility response's writeInformation status check. Each line carries the
// error's name, code and message, and the two ends race, so the recorded lines
// are sorted.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

type CodedError = { name: string; message: string; code: string };

const lines: string[] = [];
const show = (label: string, run: () => unknown): void => {
  try {
    const value = run();
    lines.push(`${label} ok ${value === undefined ? "" : String(value)}`);
  } catch (error) {
    const failure = error as CodedError;
    lines.push(`${label} ${failure.name} ${failure.code} ${JSON.stringify(failure.message)}`);
  }
};

const compat = http2.createServer((request, response) => {
  show("write-information", () => response.writeInformation(200));
  response.end("x");
});
compat.on("session", (session) => {
  const long = "a".repeat(16380);
  show("altsvc-length", () => session.altsvc(long, "https://x.example"));
  show("origin-length", () => session.origin("https://x.example", `https://${long}.example`));
  show("altsvc-opaque", () => session.altsvc('h3=":443"', "file:///foo"));
  show("origin-opaque", () => session.origin("file:///foo"));
});

const compatPort = await new Promise<number>((resolve) =>
  compat.listen(0, "127.0.0.1", () => resolve((compat.address() as AddressInfo).port)),
);

await new Promise<void>((resolve) => {
  const client = http2.connect(`http://127.0.0.1:${compatPort}`);
  client.on("error", () => {});
  const request = client.request({ ":path": "/" });
  request.on("error", () => {});
  request.on("response", () => request.resume());
  request.on("close", () => client.close(() => resolve(undefined)));
  request.end();
});
compat.close();

await new Promise<void>((resolve) => {
  const peer = http2.createServer();
  peer.on("session", (session) => session.goaway(1));
  peer.listen(0, "127.0.0.1", () => {
    const client = http2.connect(`http://127.0.0.1:${(peer.address() as AddressInfo).port}`);
    client.on("error", (error) => {
      const failure = error as CodedError;
      lines.push(
        `session-error ${failure.name} ${failure.code} ${JSON.stringify(failure.message)}`,
      );
      peer.close(() => resolve(undefined));
    });
    client.on("connect", () => {
      const request = client.request({ ":path": "/" });
      request.on("error", () => {});
      request.end();
    });
  });
});

console.log(lines.sort().join("\n"));
