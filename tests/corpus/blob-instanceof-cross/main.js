import { make } from "./mod.js";
const b = make();
console.log(b instanceof Blob, b.size, b.type);
