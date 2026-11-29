// A string read from a record through its wider type, saved in a local, and
// then replaced through a narrower view of the same object (a checked
// conversion of the record's untyped box): the saved value stays the string
// it was, as under Node, while both names see the new field value.

type Wide = { id: number; label: string; extra: string };
type Narrow = { id: number; label: string };

function make(id: number): Wide {
  return { id, label: "first-" + String(id * 2), extra: "x" };
}
function viewOf(w: Wide): Narrow {
  const u: unknown = w;
  return u as Narrow;
}
function rename(n: Narrow, next: string): void {
  n.label = next + "-" + String(n.id);
}

// The write happens in a callee, and the saved value is printed after it.
function run(w: Wide, n: Narrow): void {
  const saved = w.label;
  rename(n, "second");
  console.log("saved", saved, saved.length);
}
const first = make(5);
run(first, viewOf(first));
console.log(first.label);

// The same, with both names printed beside the saved value.
function throughCallee(w: Wide, n: Narrow): void {
  const saved = w.label;
  rename(n, "second");
  console.log("callee", saved, saved.length, w.label, n.label);
}
throughCallee(make(1), viewOf(make(1)));
const shared = make(2);
throughCallee(shared, viewOf(shared));

// The write happens in the same function, in a loop.
function inLoop(w: Wide, n: Narrow): string[] {
  const seen: string[] = [];
  for (let i = 0; i < 3; i++) {
    const saved = w.label;
    n.label = "round-" + String(i) + "-" + String(w.id);
    seen.push(saved + "|" + w.label);
  }
  return seen;
}
const looped = make(3);
console.log(inLoop(looped, viewOf(looped)).join(" "));

// The narrow name reads, the wide name writes (types of their own, so this
// write does not make the first pair's field written).
type WideB = { id: number; label: string; more: boolean };
type NarrowB = { id: number; label: string };
function makeB(id: number): WideB {
  return { id, label: "first-" + String(id * 2), more: true };
}
function viewOfB(w: WideB): NarrowB {
  const u: unknown = w;
  return u as NarrowB;
}
function reverse(w: WideB, n: NarrowB): void {
  const saved = n.label;
  w.label = "wide-" + String(w.id);
  console.log("reverse", saved, n.label, w.label);
}
const back = makeB(4);
reverse(back, viewOfB(back));
console.log(JSON.stringify(back));
