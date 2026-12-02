// A copy takes the source's own ENUMERABLE keys only: a declared member the
// source holds non-enumerable stays out of a spread, a rest binding and an
// Object.assign result even when the source is frozen, and a non-enumerable
// getter is never invoked by a copy. A proxy's ownKeys and
// getOwnPropertyDescriptor traps decide the same set.
import { frozenHidden, getterReadCount, hiddenData, hiddenGetter, visibleOnly } from "./helpers.mjs";

interface Declared { visible?: string; secret?: string }

function spreadOf(rec: Declared): Record<string, string> {
  return { ...rec };
}
function restOf(rec: Declared): Record<string, string> {
  const { visible, ...rest } = rec;
  return rest;
}
function show(label: string, rec: Declared): void {
  console.log(label, "spread", JSON.stringify(spreadOf(rec)));
  console.log(label, "rest", JSON.stringify(restOf(rec)));
  console.log(label, "assign", JSON.stringify(Object.assign({}, rec)));
  console.log(label, "entries", JSON.stringify(Object.entries(rec)));
  console.log(label, "json", JSON.stringify(rec));
}

show("data", hiddenData() as Declared);
show("frozen", frozenHidden() as Declared);
// The checked conversion reads a declared field (a later typed read must
// answer the getter's value), so the copy's own count starts after it.
const getterSource = hiddenGetter() as Declared;
const before = getterReadCount();
console.log("getter", "spread", JSON.stringify(spreadOf(getterSource)), "reads", getterReadCount() - before);
const target = hiddenData();
show("proxy", new Proxy(target, {}) as Declared);
show("plain", visibleOnly() as Declared);
const source = hiddenData() as Declared;
console.log("twice", JSON.stringify(spreadOf(source)), JSON.stringify(spreadOf(source)));
