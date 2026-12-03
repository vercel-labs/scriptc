// A member target in a for-of head: `for (o.p of xs)` assigns the member
// once per pass, evaluating the receiver each iteration.
const o: { p: number } = { p: 0 };
for (o.p of [4, 5]) console.log("member", o.p);

interface Holder {
  value: unknown;
}
const box: Holder = { value: undefined };
for (box.value of [10, "x"]) console.log("dynamic", box.value);

let receiverCalls = 0;
const target: { q: number } = { q: 0 };
function boxed(): { q: number } {
  receiverCalls++;
  return target;
}
for (boxed().q of [6]) console.log("receiver", target.q, receiverCalls);
