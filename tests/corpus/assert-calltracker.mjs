// @normalize-pid
import assert from "node:assert";

const seen = [];
process.emitWarning = (warning, type, code, ctor) => {
  seen.push([typeof warning, typeof type, typeof code, typeof ctor].join(","));
  try { ctor(); } catch (error) { seen.push("bare:" + error.name); }
  try { ctor.call(Object.create(ctor.prototype)); } catch (error) { seen.push("bound:" + error.name); }
  seen.push("new:" + typeof new ctor().calls);
};
const tracker = new assert.CallTracker();
function add(a, b) { return a + b; }
const tracked = tracker.calls(add, 2);
console.log("forwarded:", tracked(1, 2), tracked(3, 4), tracked(5, 6), tracked.name, tracked.length);
let extra = 0;
const counted = tracker.calls(1, (extra = 7));
counted(1, 2);
console.log("extra:", extra, counted.name === "" ? "(unnamed)" : counted.name, tracker.getCalls(counted)[0].arguments.length);
const calls = tracker.getCalls(tracked);
console.log("records:", calls.length, Object.isFrozen(calls), Object.isFrozen(calls[0]), calls[2].arguments.join(","));
const report = tracker.report();
report.length = 0;
const entry = tracker.report()[0];
entry.message = "changed";
console.log("report:", report.length, tracker.report().length, tracker.report()[0].operator, entry.message, Object.isFrozen(entry));
const holder = { base: 10, track(a) { return this.base + a; } };
const bound = tracker.calls(holder.track);
const receiver = bound.call(holder, 5);
tracker.reset();
console.log("receiver:", receiver, tracker.getCalls(bound).length, tracker.report().length);
try { tracker.calls(add, "1"); } catch (error) { console.log("bad:", error.code, error.message); }
try { tracker.calls(add, 0); } catch (error) { console.log("bad:", error.code, error.message); }
try { tracker.calls(add, 1_000_000_000_000); } catch (error) { console.log("bad:", error.code, error.message); }
for (const bad of ["x", null]) { try { tracker.calls(bad); } catch (error) { console.log("proxy:", error.name, JSON.stringify(error.message)); } }
const one = new assert.CallTracker();
const twice = one.calls(add, 2);
twice(1, 2);
try { one.verify(); } catch (error) { console.log("single:", error.name, error.code, error.message, error["actual 0"], typeof error.diff); }
function selfTracked() {
  const inner = new assert.CallTracker();
  const self = inner.calls(function self(next) { void next; }, 1);
  self(self);
  self(inner);
  console.log("self:", inner.getCalls(self)[0].arguments[0] === self, inner.getCalls(self)[1].arguments[0] === inner);
}
selfTracked();
try { tracker.verify(); } catch (error) { console.log("verify:", error.name, error.code, error["actual 0"], error.message); }
const quiet = new assert.CallTracker();
let hits = 0;
const bump = () => ++hits;
quiet.verify(bump(), bump());
quiet.report(bump());
const mine = quiet.calls(add, 1);
quiet.getCalls(mine, bump());
quiet.reset(mine, bump());
quiet.calls(add, 1, bump(), bump());
new assert.CallTracker(bump(), bump());
console.log("surplus:", hits);
try { quiet.report((() => { throw new Error("surplus"); })()); } catch (error) { console.log("surplus throw:", error.message); }
process.on("exit", () => { try { tracker.calls(add); } catch (error) { console.log("exit:", error.code); } });
console.log("warnings:", seen.join("|"));
