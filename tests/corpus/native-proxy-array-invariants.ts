// Array targets keep their non-configurable length property through the
// getOwnPropertyDescriptor and ownKeys invariant checks.
const target = [1, 2];
const forwarding = new Proxy(target as unknown as object, {
  getOwnPropertyDescriptor(table, key) {
    return Reflect.getOwnPropertyDescriptor(table, key);
  },
});
const length = Object.getOwnPropertyDescriptor(forwarding, "length");
console.log(length?.value, length?.writable, length?.enumerable, length?.configurable);

const hiding = new Proxy(target as unknown as object, {
  getOwnPropertyDescriptor(table, key) {
    return key === "length" ? undefined : Reflect.getOwnPropertyDescriptor(table, key);
  },
});
try {
  Object.getOwnPropertyDescriptor(hiding, "length");
  console.log("hidden-length-accepted");
} catch (error) {
  console.log("hidden-length-typeerror", error instanceof TypeError);
}

const omitting = new Proxy(target as unknown as object, {
  ownKeys() {
    return ["0", "1"];
  },
});
try {
  Reflect.ownKeys(omitting);
  console.log("omitted-length-accepted");
} catch (error) {
  console.log("omitted-length-typeerror", error instanceof TypeError);
}

const mark = Symbol("mark");
const keeping = new Proxy(target as unknown as object, {
  ownKeys() {
    return ["0", "1", "length", mark];
  },
});
const kept = Reflect.ownKeys(keeping);
console.log(kept[0] === "0", kept[1] === "1", kept[2] === "length", typeof kept[3], kept[3] === mark);

const untrappedTarget = [1, 2] as unknown as Record<PropertyKey, unknown>;
untrappedTarget[mark] = true;
const untrapped = new Proxy(untrappedTarget, {});
const forwardedKeys = Reflect.ownKeys(untrapped);
console.log(forwardedKeys.length, typeof forwardedKeys[3], forwardedKeys[3] === mark);
