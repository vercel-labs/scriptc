// A checked record target frozen after the Proxy exists keeps Node's target
// invariants: a get or set trap may not report a result that conflicts with
// the target's non-configurable, non-writable property, and the descriptor
// traps may not invent a configurable property for it.
function makeTarget(): { a: number } {
  return { a: 1 };
}

const openTarget = makeTarget();
const openProxy = new Proxy(openTarget, {
  get(t: any, p: any, r: any) {
    return 2;
  },
});
console.log("open", openProxy.a);

const getTarget = makeTarget();
const getProxy = new Proxy(getTarget, {
  get(t: any, p: any, r: any) {
    return 2;
  },
});
Object.freeze(getTarget);
try {
  console.log("get", getProxy.a);
} catch (error) {
  console.log("get", (error as Error).name);
}

const setTarget = makeTarget();
const setProxy = new Proxy(setTarget, {
  set(t: any, p: any, v: any, r: any) {
    return true;
  },
});
Object.freeze(setTarget);
try {
  setProxy.a = 2;
  console.log("set ok");
} catch (error) {
  console.log("set", (error as Error).name);
}

const defineTarget = makeTarget();
const defineProxy = new Proxy(defineTarget, {
  defineProperty(t: any, p: any, d: any) {
    return true;
  },
});
Object.freeze(defineTarget);
try {
  Object.defineProperty(defineProxy, "a", { value: 2 });
  console.log("define ok");
} catch (error) {
  console.log("define", (error as Error).name);
}

const descTarget = makeTarget();
const descProxy = new Proxy(descTarget, {
  getOwnPropertyDescriptor(t: any, p: any) {
    return { value: 1, writable: true, enumerable: true, configurable: true };
  },
});
Object.freeze(descTarget);
try {
  Object.getOwnPropertyDescriptor(descProxy, "a");
  console.log("desc ok");
} catch (error) {
  console.log("desc", (error as Error).name);
}

// A trap result equal to the frozen target's value keeps the invariant.
const sameGetTarget = makeTarget();
const sameGetProxy = new Proxy(sameGetTarget, {
  get(t: any, p: any, r: any) {
    return 1;
  },
});
Object.freeze(sameGetTarget);
console.log("same get", sameGetProxy.a);

const sameSetTarget = makeTarget();
const sameSetProxy = new Proxy(sameSetTarget, {
  set(t: any, p: any, v: any, r: any) {
    return true;
  },
});
Object.freeze(sameSetTarget);
try {
  sameSetProxy.a = 1;
  console.log("same set ok", sameSetTarget.a);
} catch (error) {
  console.log("same set", (error as Error).name);
}

// A trap that rejects the definition throws from Object.defineProperty and
// answers false from Reflect.defineProperty; an accepted definition answers
// the object from Object.defineProperty and true from Reflect.defineProperty.
const rejectTarget = makeTarget();
const rejectProxy = new Proxy(rejectTarget, {
  defineProperty(t: any, p: any, d: any) {
    return false;
  },
});
console.log("define rejected", Reflect.defineProperty(rejectProxy, "a", { value: 2 }));
try {
  Object.defineProperty(rejectProxy, "a", { value: 2 });
  console.log("define object ok");
} catch (error) {
  console.log("define object", (error as Error).name);
}

const acceptTarget = makeTarget();
const acceptProxy = new Proxy(acceptTarget, {
  defineProperty(t: any, p: any, d: any) {
    return true;
  },
});
console.log("define accepted", Reflect.defineProperty(acceptProxy, "a", { value: 2 }));
console.log("define object accepted", Object.defineProperty(acceptProxy, "a", { value: 3 }) === acceptProxy);
