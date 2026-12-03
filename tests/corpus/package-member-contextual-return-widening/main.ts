import { makeRow, show } from "pkg";

console.log(makeRow().value);
console.log(show(() => makeRow()));
