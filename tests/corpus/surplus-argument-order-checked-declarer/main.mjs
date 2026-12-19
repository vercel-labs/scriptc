// A checked-JavaScript declarer (`// @ts-check`) whose method has a prototype read (the original-method lane) and an unchecked caller passing a surplus argument with an effect: JavaScript runs that argument, so both calls count their bump().
import { Counter, Tally } from "./box.mjs";

const kept = Counter.prototype.write;
const c = new Counter();
let hits = 0;
const bump = () => {
  hits += 1;
  return 99;
};
c.write(1, bump());
console.log("hits", hits, typeof kept);

const keptTally = Tally.prototype.write;
const t = new Tally();
let hits2 = 0;
const bump2 = () => {
  hits2 += 1;
  return 99;
};
const r = t.write(1, bump2());
console.log("r", r, "hits", hits2, typeof keptTally);
