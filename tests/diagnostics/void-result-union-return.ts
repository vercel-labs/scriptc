// A predicate passed through a callback parameter typed `() => void` and
// returned by a function declared `boolean | void`: Node answers the
// predicate's value, so a guard that rejects on truthy answers must see it.

const isTrue = () => true;
const isFalse = () => false;

function wrap(pred: () => void): boolean | void {
  return pred();
}

function guard(pred: () => void): boolean | void {
  return pred();
}

console.log("true", Boolean(wrap(isTrue)), wrap(isTrue));
console.log("false", Boolean(wrap(isFalse)), wrap(isFalse));
console.log("arrow", Boolean(guard(() => true)), guard(() => true));
console.log("empty", Boolean(guard(() => {})), guard(() => {}));

// A function declared void that returns the callback's answer forwards it to
// whoever reads its own result.
function forward(h: () => void): void {
  return h();
}
console.log("forward", forward(() => 42), forward(() => {}));
