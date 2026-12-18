// Spreading and assigning from plain objects with only data members (the
// objects JSX props and option bags are): own-key order puts integer-like
// keys first in ascending order, then the rest in insertion order; values
// are read in that order; and a setter on an Object.assign target that
// changes the source affects the keys not copied yet, as it does in Node.
"use strict";

function show(label, value) {
  console.log(label, JSON.stringify(value), Object.keys(value).join(","));
}

// Integer-like keys first, ascending; "01" and "-1" are not array indices.
const mixed = { b: 1, 10: "ten", a: 2, 2: "two", "01": "zero-one", "-1": "neg", 4294967294: "max" };
show("spread mixed:", { ...mixed });
show("assign mixed:", Object.assign({}, mixed));

// Spread into a literal with members before and after the spread.
const props = { id: "x", role: "button", tabIndex: 0, disabled: false };
show("literal:", { kind: "a", ...props, role: "link", extra: 1 });
show("override first:", { id: "keep", ...props });
show("two sources:", { ...props, ...{ role: "menu", 7: "seven" } });

// Nested values are shared, not copied.
const inner = { n: 1 };
const outer = { inner, list: [1, 2] };
const copy = { ...outer };
console.log("shared:", copy.inner === inner, copy.list === outer.list);

// A source copied onto itself keeps its keys and values.
const self = { p: 1, q: 2 };
Object.assign(self, self);
show("self assign:", self);

// A setter on the target writes a later source member before it is read:
// the copy reads the new value.
const source = { first: 1, second: 2, third: 3 };
const target = {
  set first(value) {
    source.second = "changed by setter";
    this._first = value;
  },
};
Object.assign(target, source);
console.log("setter changes later value:", target._first, target.second, target.third);

// A setter that deletes a later member: the deleted key is skipped.
const source2 = { a: 1, b: 2, c: 3 };
const target2 = {
  set a(value) {
    delete source2.b;
    this._a = value;
  },
};
Object.assign(target2, source2);
console.log("setter deletes later key:", target2._a, "b" in target2, target2.c);

// A setter that adds members to the source: keys added after the copy
// started are not copied, and the remaining keys still are.
const source3 = { a: 1, b: 2 };
const target3 = {
  set a(value) {
    source3.late = "late";
    source3.b = "b after add";
    this._a = value;
  },
};
Object.assign(target3, source3);
console.log("setter adds key:", target3._a, target3.b, "late" in target3);

// A setter that turns a later member into an accessor: the getter runs.
const source4 = { a: 1, b: 2 };
const target4 = {
  set a(value) {
    Object.defineProperty(source4, "b", { get: () => "from getter", enumerable: true, configurable: true });
    this._a = value;
  },
};
Object.assign(target4, source4);
console.log("setter makes getter:", target4._a, target4.b);

// A setter that makes a later member non-enumerable: it is skipped.
const source5 = { a: 1, b: 2, c: 3 };
const target5 = {
  set a(value) {
    Object.defineProperty(source5, "b", { enumerable: false });
    this._a = value;
  },
};
Object.assign(target5, source5);
console.log("setter hides key:", target5._a, "b" in target5, target5.c);

// A frozen target throws on the first copied key.
try {
  Object.assign(Object.freeze({ a: 0 }), { a: 1 });
} catch (err) {
  console.log("frozen:", err instanceof TypeError);
}

// Wide sources (more members than fit one layout) keep their order.
const wide = {};
for (let i = 0; i < 300; i++) wide["k" + i] = i;
const wideCopy = { ...wide };
const keys = Object.keys(wideCopy);
console.log("wide:", keys.length, keys[0], keys[299], wideCopy.k150);

// Spreading many sources into a growing object.
let acc = {};
for (let i = 0; i < 5; i++) acc = { ...acc, ["f" + i]: i, ...(i % 2 ? { odd: i } : {}) };
show("growing:", acc);
