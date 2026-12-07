import { open } from "./host.mjs";

console.log(open({ ready: true }));
console.log(open({ ready: false }));
