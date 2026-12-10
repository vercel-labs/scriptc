import { shared } from "./shared.ts";

const buf = shared;
buf.fill(42);
console.log("mutate");
