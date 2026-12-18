// A null- or undefined-typed callee can never be called: `?.()` short-
// circuits the whole tail without a compile refusal, and neither the tail's
// arguments nor a later member run.
let calls = 0;
const bump = () => {
  calls++;
  return 0;
};
const nulls = [null];
const undefineds = [undefined];

console.log(nulls[0]?.().p);
console.log(undefineds[0]?.().p);
console.log(nulls[0]?.().m(bump()), undefineds[0]?.().m(bump()), calls);
console.log([null][0]?.().p.q);
