import * as dc from "node:diagnostics_channel";

const names = [
  "net.client.socket",
  "net.server.socket",
  "http.client.request.created",
  "http.client.request.start",
  "http.client.request.error",
  "http.client.response.finish",
];
const seen: string[] = [];
for (const name of names) {
  dc.subscribe(name, () => seen.push(name));
}

await fetch("http://127.0.0.1:65533/").then(
  () => {},
  () => {},
);

console.log(`events=${seen.length === 0 ? "none" : seen.join(",")}`);
