// A member-token chain whose receiver the checker types present folds its
// guard, and a multi-step tail then reads the call's result without
// re-entering the optional member. Read, call and computed-key tails, plus
// the same shape behind a nullable receiver.
const record = { b: () => ({ p: { q: 1 } as Record<string, number> }) };
console.log(record?.b().p.q);

const call = { b: () => ({ m: () => 2 }) };
console.log(call?.b().m());

let keys = 0;
const key = () => {
  keys++;
  return "q";
};
console.log(record?.b().p[key()], keys);

class Holder {
  b() {
    return { d: 3 };
  }
}
const holder = new Holder();
console.log(holder?.b().d);

function pick(v: { b: () => { p: { q: number } } } | undefined): number | undefined {
  return v?.b().p.q;
}
console.log(pick(undefined), pick({ b: () => ({ p: { q: 4 } }) }));

const nested = { b: { c: () => ({ d: 5 }) } };
console.log(nested?.b.c().d);
