// @exit: 0
// mock.timers on two trackers at once — the module's `mock` and a test's t.mock — each keeping its own queue, so a tick advances only the calling tracker's entries and clearTimeout and clearImmediate remove a timer from the queue of the tracker whose enable() installed that clear.
// A mock Timeout's close() and [Symbol.dispose]() clear the entry of the tracker that made it, across the stack.
import assert from "node:assert";
import { mock, test } from "node:test";

test("a tick advances only the calling tracker's queue", (t) => {
  const log: string[] = [];
  mock.timers.enable({ apis: ["setTimeout"] });
  setTimeout(() => log.push("module"), 10);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  setTimeout(() => log.push("test"), 10);
  t.mock.timers.tick(10);
  assert.deepStrictEqual(log, ["test"]);
  mock.timers.tick(10);
  assert.deepStrictEqual(log, ["test", "module"]);
  t.mock.timers.reset();
  mock.timers.reset();
});

test("clearTimeout clears only in the tracker that installed it", (t) => {
  const log: string[] = [];
  mock.timers.enable({ apis: ["setTimeout"] });
  const moduleTimer = setTimeout(() => log.push("module"), 10);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const testTimer = setTimeout(() => log.push("test"), 10);
  clearTimeout(moduleTimer);
  clearTimeout(testTimer);
  t.mock.timers.tick(10);
  assert.deepStrictEqual(log, []);
  t.mock.timers.reset();
  mock.timers.tick(10);
  assert.deepStrictEqual(log, ["module"]);
  mock.timers.reset();
});

test("clearImmediate clears only in the tracker that installed it", (t) => {
  const log: string[] = [];
  mock.timers.enable({ apis: ["setImmediate"] });
  const moduleImmediate = setImmediate(() => log.push("module"));
  t.mock.timers.enable({ apis: ["setImmediate"] });
  const testImmediate = setImmediate(() => log.push("test"));
  clearImmediate(moduleImmediate);
  clearImmediate(testImmediate);
  t.mock.timers.tick(5);
  assert.deepStrictEqual(log, []);
  t.mock.timers.reset();
  mock.timers.tick(5);
  assert.deepStrictEqual(log, ["module"]);
  mock.timers.reset();
});

test("close and dispose clear the entry of the tracker that made it", (t) => {
  const log: string[] = [];
  mock.timers.enable({ apis: ["setTimeout"] });
  const closed = setTimeout(() => log.push("closed"), 5);
  const disposed = setTimeout(() => log.push("disposed"), 5);
  const kept = setTimeout(() => log.push("kept"), 5);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  closed.close();
  disposed[Symbol.dispose]();
  clearTimeout(kept);
  t.mock.timers.reset();
  mock.timers.tick(10);
  assert.deepStrictEqual(log, ["kept"]);
  mock.timers.reset();
});
