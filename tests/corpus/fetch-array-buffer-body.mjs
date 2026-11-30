// A fetch body that is binary storage: an ArrayBuffer, a DataView and a
// typed array are sent as their bytes; a SharedArrayBuffer is not BodyInit,
// so Node stringifies it.
import { createServer } from "node:http";

const server = createServer((req, res) => {
  if (req.url === "/start") {
    res.writeHead(307, { location: "/target" });
    res.end();
    return;
  }
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => res.end(`got ${Buffer.concat(chunks).toString("hex")}`));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const url = `http://127.0.0.1:${port}/`;

const buffer = new Uint8Array([0x61, 0x62]).buffer;
console.log("arraybuffer", await (await fetch(url, { method: "POST", body: buffer })).text());

const view = new DataView(new Uint8Array([0x63, 0x64]).buffer);
console.log("dataview", await (await fetch(url, { method: "POST", body: view })).text());

const typed = new Uint8Array([0x65, 0x66]);
console.log("typedarray", await (await fetch(url, { method: "POST", body: typed })).text());

const shared = new SharedArrayBuffer(2);
new Uint8Array(shared).set([0x67, 0x68]);
console.log("sharedarraybuffer", await (await fetch(url, { method: "POST", body: shared })).text());

console.log("request", await (await fetch(new Request(url, { method: "POST", body: buffer }))).text());

// fetch() copies the body when it is called: a mutation afterwards must not
// reach the body a 307 replays.
const replayed = new Uint8Array([0x61, 0x62]).buffer;
const pending = fetch(`http://127.0.0.1:${port}/start`, { method: "POST", body: replayed });
new Uint8Array(replayed)[0] = 0x7a;
console.log("redirect replay", await (await pending).text());

server.close();
