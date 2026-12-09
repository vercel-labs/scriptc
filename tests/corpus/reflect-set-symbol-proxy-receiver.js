// A symbol write on a Proxy runs OrdinarySetWithOwnDescriptor: the receiver's
// own descriptor decides it, so a getOwnPropertyDescriptor trap that reports a
// non-writable or accessor property (or throws) rejects the update before any
// defineProperty trap runs. The descriptor paths also pin Node's ordering: the
// target's own descriptor and extensibility are read before the trap's answer
// is normalized, each accessor field is validated as it is read, and a rejected
// definition a callback runs keeps its error.
const key = Symbol("key");

const nonWritable = new Proxy(
  {},
  {
    getOwnPropertyDescriptor(target, property) {
      console.log("non-writable gopd", property === key);
      return { value: 1, writable: false, configurable: true };
    },
    defineProperty() {
      console.log("non-writable define");
      return true;
    },
  },
);
console.log("non-writable", Reflect.set({}, key, 42, nonWritable));

const accessor = new Proxy(
  {},
  {
    getOwnPropertyDescriptor() {
      console.log("accessor gopd");
      return { get() { return 1; }, set(value) { console.log("receiver setter", value); }, configurable: true };
    },
    defineProperty() {
      console.log("accessor define");
      return true;
    },
  },
);
console.log("accessor", Reflect.set({}, key, 7, accessor));

const throwing = new Proxy(
  {},
  {
    getOwnPropertyDescriptor() {
      throw new RangeError("trap exploded");
    },
  },
);
try {
  Reflect.set({}, key, 1, throwing);
} catch (error) {
  console.log("throwing", error.name, error.message);
}

const created = new Proxy(
  {},
  {
    getOwnPropertyDescriptor() {
      return undefined;
    },
    defineProperty(target, property, descriptor) {
      console.log(
        "create define",
        property === key,
        descriptor.value,
        descriptor.writable,
        descriptor.enumerable,
        descriptor.configurable,
      );
      return true;
    },
  },
);
console.log("create", Reflect.set({}, key, 9, created));

const existing = new Proxy(
  {},
  {
    getOwnPropertyDescriptor() {
      return { value: 1, writable: true, enumerable: true, configurable: true };
    },
    defineProperty(target, property, descriptor) {
      console.log("existing define", property === key, Object.keys(descriptor).join(","), descriptor.value);
      return true;
    },
  },
);
console.log("existing", Reflect.set({}, key, 11, existing));

const refusing = new Proxy(
  {},
  { getOwnPropertyDescriptor() { return undefined; }, defineProperty() { return false; } },
);
console.log("refusing", Reflect.set({}, key, 1, refusing));

const bare = new Proxy({}, {});
console.log("bare", Reflect.set({}, key, 3, bare), Object.getOwnPropertyDescriptor(bare, key)?.value);

const targetAccessor = {};
Object.defineProperty(targetAccessor, key, { set(value) { console.log("target setter", value); }, configurable: true });
const unused = new Proxy(
  {},
  { getOwnPropertyDescriptor() { console.log("unexpected gopd"); return undefined; } },
);
console.log("target accessor", Reflect.set(targetAccessor, key, 5, unused));

const described = new Proxy(
  {},
  {
    getOwnPropertyDescriptor(target, property) {
      console.log("descriptor gopd", property === key);
      return { value: 5, writable: true, enumerable: true, configurable: true };
    },
  },
);
const descriptor = Reflect.getOwnPropertyDescriptor(described, key);
console.log("descriptor", descriptor?.value, descriptor?.writable, descriptor?.enumerable, descriptor?.configurable);

const defined = new Proxy(
  {},
  {
    defineProperty(target, property, value) {
      console.log("reflect define", property === key, value.value);
      return true;
    },
  },
);
console.log("reflect define", Reflect.defineProperty(defined, key, { value: 2 }));

const falsish = new Proxy({}, { defineProperty() { return false; } });
console.log("falsish reflect", Reflect.defineProperty(falsish, key, { value: 1 }));
try {
  Object.defineProperty(falsish, key, { value: 1 });
} catch (error) {
  console.log("falsish object", error.name, error.message);
}

// A user TypeError with the text of a rejection still propagates.
const userError = new Proxy(
  {},
  {
    defineProperty() {
      throw new TypeError("Cannot redefine property: user");
    },
  },
);
try {
  console.log("user reflect", Reflect.defineProperty(userError, key, { value: 1 }));
} catch (error) {
  console.log("user reflect", error.name, error.message);
}

// The trap receives the normalized descriptor: only present fields, with
// the attribute flags as booleans.
const normalized = new Proxy(
  {},
  {
    defineProperty(target, property, descriptor) {
      console.log("normalized fields", Object.keys(descriptor).join(","), descriptor.writable);
      return true;
    },
  },
);
console.log("normalized", Reflect.defineProperty(normalized, key, { writable: 1, unrelated: 1 }));

// A Proxy defineProperty invariant violation throws rather than answering false.
const invariantTarget = {};
Object.defineProperty(invariantTarget, key, { value: 1, configurable: false });
const invariant = new Proxy(invariantTarget, { defineProperty() { return true; } });
try {
  console.log("invariant", Reflect.defineProperty(invariant, key, { configurable: true }));
} catch (error) {
  console.log("invariant", error.name);
}

// ToPropertyDescriptor reads inherited fields of the trap's answer.
const inherited = Object.create({ value: 3, writable: true, enumerable: true, configurable: true });
const inheritedProxy = new Proxy(
  {},
  { getOwnPropertyDescriptor() { return inherited; } },
);
console.log("inherited", Reflect.getOwnPropertyDescriptor(inheritedProxy, key)?.value);

// A descriptor cannot invent an own property on a non-extensible target.
const invented = new Proxy(
  Object.preventExtensions({}),
  { getOwnPropertyDescriptor() { return { value: 1, configurable: true }; } },
);
try {
  Reflect.getOwnPropertyDescriptor(invented, key);
} catch (error) {
  console.log("invented", error.name);
}

// The keyed write goes through a dynamic receiver so the compiler takes the
// computed-write path this program is about.
function write(target, property, value) {
  target[property] = value;
}

const assigned = new Proxy(
  {},
  {
    set(target, property, value, receiver) {
      console.log("set trap", property === key, value, receiver === assigned);
      return true;
    },
  },
);
write(assigned, key, 11);

const silent = new Proxy(
  {},
  { getOwnPropertyDescriptor() { return { value: 1, writable: false, configurable: true }; } },
);
try {
  write(silent, key, 4);
} catch (error) {
  console.log("silent", error.name);
}
const muted = new Proxy({}, { set() { return false; } });
try {
  write(muted, key, 5);
} catch (error) {
  console.log("muted", error.name);
}
const plain = new Proxy({}, {});
write(plain, key, 6);
console.log("assignment", Object.getOwnPropertyDescriptor(plain, key)?.value);

// ToPropertyDescriptor validates each accessor field as it reads it: an
// invalid `get` throws before `set` is read, for a plain target and for a
// Proxy's getOwnPropertyDescriptor answer alike.
let fieldReads = "";
const orderedDescriptor = {};
Object.defineProperty(orderedDescriptor, "get", {
  get() {
    fieldReads += "get";
    return 1;
  },
});
Object.defineProperty(orderedDescriptor, "set", {
  get() {
    fieldReads += "set";
    return function () {};
  },
});
try {
  Object.defineProperty({}, key, orderedDescriptor);
} catch (error) {
  console.log("field order", error.name, fieldReads);
}

fieldReads = "";
const orderedAnswer = new Proxy({}, {
  getOwnPropertyDescriptor() {
    return orderedDescriptor;
  },
});
try {
  Reflect.getOwnPropertyDescriptor(orderedAnswer, key);
} catch (error) {
  console.log("trap field order", error.name, fieldReads);
}

// The target's own descriptor and its extensibility are read before the trap's
// answer is normalized, so a field getter that rewrites the target, reallocates
// its symbol table, or makes it non-extensible does not change what the answer
// is checked against.
const capturedTarget = {};
Object.defineProperty(capturedTarget, key, {
  value: 1,
  writable: false,
  enumerable: true,
  configurable: true,
});
const rewriting = new Proxy(capturedTarget, {
  getOwnPropertyDescriptor() {
    const answer = { writable: false, enumerable: true, configurable: true };
    Object.defineProperty(answer, "value", {
      get() {
        Object.defineProperty(capturedTarget, key, { value: 2 });
        for (let index = 0; index < 64; index++) capturedTarget[Symbol(`extra${index}`)] = index;
        return 1;
      },
    });
    return answer;
  },
});
console.log("captured target", Reflect.getOwnPropertyDescriptor(rewriting, key)?.value);

const lateTarget = {};
const lateExtensible = new Proxy(lateTarget, {
  getOwnPropertyDescriptor() {
    const answer = { writable: true, enumerable: true, configurable: true };
    Object.defineProperty(answer, "value", {
      get() {
        Object.preventExtensions(lateTarget);
        return 1;
      },
    });
    return answer;
  },
});
console.log("extensible before fields", Reflect.getOwnPropertyDescriptor(lateExtensible, key)?.value);

// A rejected definition that a descriptor getter or a defineProperty trap runs
// keeps its own TypeError: Reflect.defineProperty propagates it instead of
// answering false for the outer operation.
const hostile = Object.preventExtensions({});
const scopedDescriptor = {};
Object.defineProperty(scopedDescriptor, "value", {
  get() {
    Object.defineProperty(hostile, "inner", { value: 1 });
    return 1;
  },
});
try {
  console.log("getter rejection scope", Reflect.defineProperty({}, key, scopedDescriptor));
} catch (error) {
  console.log("getter rejection scope", error.name);
}

const scopedTrap = new Proxy({}, {
  defineProperty() {
    Object.defineProperty(hostile, "inner", { value: 1 });
    return true;
  },
});
try {
  console.log("trap rejection scope", Reflect.defineProperty(scopedTrap, key, { value: 1 }));
} catch (error) {
  console.log("trap rejection scope", error.name);
}

// A trapless Proxy receiver forwards [[DefineOwnProperty]] to its target, so a
// new symbol property on a non-extensible target fails the write without an
// exception: Reflect.set and Reflect.defineProperty answer false, the Object
// operation reports the refusal, and strict assignment throws.
const sealedTarget = Object.preventExtensions({});
const sealedProxy = new Proxy(sealedTarget, {});
console.log(
  "sealed reflect",
  Reflect.set(sealedProxy, key, 1),
  Object.getOwnPropertyDescriptor(sealedTarget, key),
);
console.log("sealed receiver reflect", Reflect.set({}, key, 1, sealedProxy));
console.log("sealed reflect define", Reflect.defineProperty(sealedProxy, key, { value: 1 }));
try {
  Object.defineProperty(sealedProxy, key, { value: 1 });
} catch (error) {
  console.log("sealed object define", error.name);
}
function strictSealedWrite(target, property, value) {
  "use strict";
  target[property] = value;
}
try {
  strictSealedWrite(sealedProxy, key, 3);
} catch (error) {
  console.log("sealed strict", error instanceof TypeError, error.message);
}
console.log("sealed untouched", Object.getOwnPropertyDescriptor(sealedTarget, key));

// Strict assignment through a Proxy reports why the write failed as Node
// does: the target, or the prototype that holds the refusing property, is
// named the way V8 names it, and a defineProperty trap that answers false
// gets the Proxy wording.
function strictWrite(label, target) {
  try {
    strictSealedWrite(target, key, 4);
    console.log(label, "written");
  } catch (error) {
    console.log(label, error instanceof TypeError, error.message);
  }
}
const getterOnly = (object) => Object.defineProperty(object, key, { get() { return 1; }, configurable: true });
const readOnly = (object) => Object.defineProperty(object, key, { value: 1, writable: false, configurable: true });
class Holder {}
strictWrite("getter plain", new Proxy(getterOnly({}), {}));
strictWrite("getter null-prototype", new Proxy(getterOnly(Object.create(null)), {}));
strictWrite("getter function", new Proxy(getterOnly(function named() {}), {}));
strictWrite("getter class instance", new Proxy(getterOnly(new Holder()), {}));
strictWrite("read-only null-prototype", new Proxy(readOnly(Object.create(null)), {}));
strictWrite("read-only function", new Proxy(readOnly(function named() {}), {}));
strictWrite("define refused", new Proxy({}, { defineProperty() { return false; } }));
const refusedTarget = { [key]: 0 };
strictWrite("define refused existing", new Proxy(refusedTarget, { defineProperty() { return false; } }));
console.log("define refused untouched", refusedTarget[key]);
strictWrite("inherited read-only", new Proxy(Object.create(readOnly({})), {}));
strictWrite("inherited getter", new Proxy(Object.create(getterOnly({})), {}));
strictWrite("inherited read-only null-prototype", new Proxy(Object.create(readOnly(Object.create(null))), {}));
strictWrite("inherited getter class", new Proxy(Object.create(getterOnly(new Holder())), {}));

// The refusal is decided once, where the write fails: an accessor
// defineProperty trap is read once, a trap that deletes itself before
// answering false keeps the Proxy wording, a getter-only static inherited
// from a parent function names the parent, and a plain object inheriting a
// read-only symbol from an Array is named itself (its toString is the
// Array's), while an inherited getter-only names the Array.
let defineTrapReads = 0;
const accessorDefineHandler = {};
Object.defineProperty(accessorDefineHandler, "defineProperty", {
  get() {
    defineTrapReads++;
    return () => false;
  },
});
strictWrite("define accessor trap", new Proxy({}, accessorDefineHandler));
console.log("define accessor trap reads", defineTrapReads);
const selfDeletingHandler = {
  defineProperty() {
    delete selfDeletingHandler.defineProperty;
    return false;
  },
};
strictWrite("define self-deleting trap", new Proxy({}, selfDeletingHandler));
console.log("define self-deleting trap gone", !("defineProperty" in selfDeletingHandler));
function parentStatics() {}
getterOnly(parentStatics);
function childStatics() {}
Object.setPrototypeOf(childStatics, parentStatics);
strictWrite("inherited getter parent function", new Proxy(childStatics, {}));
strictWrite("inherited read-only array", new Proxy(Object.create(readOnly([])), {}));
strictWrite("inherited getter array", new Proxy(Object.create(getterOnly([])), {}));
