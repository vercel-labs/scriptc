// A clock chosen at run time is a value, so `clock.now()` is one dynamic
// call site for both choices: the performance object's unbound method and
// Date's clock. Node's method checks its receiver (a detached call or
// another receiver throws ERR_INVALID_THIS), `performance.now` reads the
// same function, and `.bind(performance)` builds a different, receiver-free
// one. The bounds and the identities are node:assert checks (issue #5660).
import assert from "node:assert";

function clockNow(usePerformance) {
  const clock = usePerformance ? performance : Date;
  return clock.now();
}

const usePerformance = Date.now() > 0;
const useWallClock = Date.now() < 0;

// The held reading of the performance clock, bracketed by direct readings.
const before = performance.now();
const performanceReading = clockNow(usePerformance);
const after = performance.now();
assert.ok(typeof performanceReading === "number");
assert.ok(performanceReading >= before && performanceReading <= after);

// The same call site with Date reads the wall clock.
const wallBefore = Date.now();
const wallReading = clockNow(useWallClock);
const wallAfter = Date.now();
assert.ok(typeof wallReading === "number");
assert.ok(wallReading >= wallBefore && wallReading <= wallAfter);
assert.ok(Date.now() - wallReading < 5000);

// Both unbound spellings are one function; bind builds a receiver-free one.
const clock = usePerformance ? performance : Date;
assert.ok(clock.now === performance.now);
assert.ok(clock.now === clock.now);
assert.ok(clock.now.name === "now" && clock.now.length === 0);
assert.ok(performance.now.bind(performance) !== clock.now);

// The method checks its receiver; the bound wrapper does not.
const now = clock.now;
let detached = null;
try {
  now();
} catch (error) {
  detached = error;
}
assert.ok(detached instanceof TypeError);
assert.ok(detached.code === "ERR_INVALID_THIS");
assert.ok(detached.message === 'Value of "this" must be of type Performance');
let wrongReceiver = null;
try {
  now.call({});
} catch (error) {
  wrongReceiver = error;
}
assert.ok(wrongReceiver instanceof TypeError);
assert.ok(wrongReceiver.code === "ERR_INVALID_THIS");
assert.ok(typeof now.call(clock) === "number");
assert.ok(typeof now.call(performance) === "number");
assert.ok(typeof performance.now.bind(performance)() === "number");

console.log("clock choices ok");
