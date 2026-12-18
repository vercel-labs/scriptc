// The global Blob keeps one identity across bindings and runtime-built blobs.
import { Blob as BufferBlob } from "node:buffer";
const b = new BufferBlob(["x"]);
console.log("buffer-binding", b instanceof Blob, b instanceof BufferBlob, Blob === BufferBlob, b.size);
const g = new globalThis.Blob(["y"]);
console.log("globalThis", g instanceof Blob, g.size);
const r = new Response("hi", { headers: { "content-type": "text/plain" } });
r.blob().then((bl) => console.log("response-blob", bl instanceof Blob, bl.size, bl.type));
