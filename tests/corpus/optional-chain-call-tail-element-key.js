// The whole tail after an optional call stays inside its guard — computed
// keys and call arguments included — when the callee is an indexed callable
// that is absent at runtime. Node runs none of those expressions when the
// chain short-circuits, and each exactly once when it is present.
let keys = 0;
const key = () => {
  keys++;
  return "k";
};
let args = 0;
const bump = () => {
  args++;
  return 0;
};

/** @type {(() => ({ p: Record<string, number> }))[]} */
const table = [() => ({ p: { k: 7 } })];
console.log(table[1]?.().p[key()], keys);
console.log(table[0]?.().p[key()], keys);

/** @type {(() => { m(v: number): number })[]} */
const calls = [() => ({ m: (v) => v })];
console.log(calls[1]?.().m(bump()), args);
console.log(calls[0]?.().m(bump()), args);

/** @type {(() => { p: Record<string, number> })[]} */
const deep = [() => ({ p: { k: 3 } })];
console.log(deep[1]?.().p[key()], keys);
