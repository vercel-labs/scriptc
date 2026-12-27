// RegExp.prototype.test (22.2.6.3) over RegExpExec (22.2.5.2): step 2 asks
// IsCallable(exec), which a Proxy whose target is callable answers yes. A
// proxy-wrapped exec runs like a plain function exec — the target absorbs the
// call when the proxy has no apply trap, the trap receives (target, thisArg,
// argsList) when it has one — and the row it returns is judged the same way.
// A proxy whose target is not callable is not an exec at all, so the step
// reports the receiver's brand TypeError instead of a "not a function" one.
// The scriptc brand message differs from Node's, so an error prints its name.

function report(label, fn) {
  try {
    console.log(label, "value=" + String(fn()));
  } catch (e) {
    console.log(label, "ERR " + e.name);
  }
}

const test = RegExp.prototype.test;

report("proxy-target-hit", () => test.call({ exec: new Proxy(function () { return ["ok"]; }, {}) }, "hello"));
report("proxy-target-miss", () => test.call({ exec: new Proxy(function () { return null; }, {}) }, "hello"));
report(
  "proxy-arrow",
  () => test.call({ exec: new Proxy((subject) => (subject === "hello" ? ["hello"] : null), {}) }, "hello"),
);

// The apply trap sees the target, the receiver as thisArg, and the one
// ToString'ed subject test passed to exec.
const trapped = [];
const trappedTarget = function (subject) {
  trapped.push("target-called:" + subject);
  return null;
};
const receiver = {
  exec: new Proxy(trappedTarget, {
    apply(target, thisArg, argsList) {
      trapped.push(
        "trap:" + (target === trappedTarget) + ":" + argsList.length + ":" + typeof argsList[0] + ":" + argsList[0],
      );
      trapped.push("this-is-receiver:" + (thisArg === receiver));
      return ["hit"];
    },
  }),
};
report("proxy-apply-trap", () => test.call(receiver, "hello"));
console.log("trapped", trapped.join(" "));

// A proxy around a bound function is callable too.
report("proxy-bound", () => test.call({ exec: new Proxy(function () { return ["b"]; }.bind(null), {}) }, "x"));

// The row a proxy returns is still held to null or an object.
report("proxy-number-result", () => test.call({ exec: new Proxy(function () { return 7; }, {}) }, "x"));
report("proxy-undefined-result", () => test.call({ exec: new Proxy(function () {}, {}) }, "x"));

// IsCallable(proxy of an object) is false, so the receiver is not an
// executable one and the brand check answers the TypeError.
report("proxy-target-object", () => test.call({ exec: new Proxy({}, {}) }, "hello"));

// A native RegExp keeps its own exec.
console.log("native", /l+/.test("hello"), /q/.test("hello"));
