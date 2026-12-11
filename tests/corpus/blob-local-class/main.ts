import { Blob as DomBlob } from "./dom.ts";
const local = new DomBlob(["x"]);
const native = new globalThis.Blob(["y"]);
console.log("local", local instanceof DomBlob, local instanceof Blob, local.size);
console.log("native", native instanceof Blob, native instanceof DomBlob, native.size);
