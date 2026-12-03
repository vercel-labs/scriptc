// A JavaScript binding takes the storage its writes require: a reused local
// assigned a member read through an untyped receiver, an array literal
// holding that local, a member write of the literal, and callers (local,
// module-level, const/let) of a function that answers such an array. Node's
// output is the oracle; a typed slot converts on the way in or out and
// throws where Node stores the value.
function processUpdateQueue(u) {
  var lane = u.lane & -536870913;
  var pendingQueue = u.update;
  lane = pendingQueue.callback;
  if (lane !== null) return [lane, "hidden"];
  return "none";
}

console.log(typeof processUpdateQueue({ lane: 3, update: { callback: () => 1 } })[0]);
console.log(processUpdateQueue({ lane: 3, update: { callback: null } }));

function caller(u) {
  var out = processUpdateQueue(u);
  return [typeof out[0], out[1]];
}
console.log(caller({ lane: 3, update: { callback: () => 1 } }).join(":"));

function constCaller(u) {
  const out = processUpdateQueue(u);
  return typeof out[0];
}
console.log(constCaller({ lane: 3, update: { callback: () => 1 } }));

function letCaller(u) {
  let out = processUpdateQueue(u);
  return typeof out[0];
}
console.log(letCaller({ lane: 3, update: { callback: () => 1 } }));

var moduleOut = processUpdateQueue({ lane: 3, update: { callback: () => 1 } });
console.log(typeof moduleOut[0], moduleOut[1]);

var q = { callbacks: null };
function writeMember(u) {
  var lane = u.lane & -536870913;
  var pendingQueue = u.update;
  lane = pendingQueue.callback;
  if (lane !== null) q.callbacks = [lane];
  return q;
}
console.log(typeof writeMember({ lane: 1, update: { callback: function () {} } }).callbacks[0]);

function first(u) {
  var x = 0;
  for (x of u.list) {
    if (typeof x === "string") break;
  }
  return x;
}
console.log(typeof first({ list: ["a", "b"] }));

// A spread element that reads a raw value takes the dynamic array build (and
// must not re-enter the literal rule on its own fixed-shape rebuild).
function spreadRaw(u) {
  var parts = u.parts;
  return [...parts];
}
console.log(Array.isArray(spreadRaw({ parts: [1, 2, 3] })), spreadRaw({ parts: [1, 2, 3] }).length);
