// @requires-libnode
// A tuple an island returns, destructured at its declaration: React's
// `const [state, setState] = useState(initial)` shape, typed by a
// declaration package beside the island's implementation. The state value
// and the dispatch function stay island values — the state is read through
// the bridge, the updater is an island function the program calls — so the
// destructuring reads the tuple's elements instead of materializing a
// native tuple, which would need a native form for the dispatch function.
import { useState, loadPart } from "fakereact";

type Test = { id: number; title: string };

const [tests, setTests] = useState<Test[]>([{ id: 0, title: "zero" }]);
console.log("start", tests.length, tests[0]?.title);

setTests(previous => [...previous, { id: 1, title: "one" }]);
const [updated] = useState<Test[]>([]);
console.log("updated", updated.length, updated[1]?.title);

async function main(): Promise<void> {
  console.log("part", await loadPart("a"));
}
void main();
