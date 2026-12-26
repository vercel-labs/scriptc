// Trap results must satisfy the target invariants (ECMA-262 §10.5).
const list = [1, 2, 3];

function report(error: any): void {
  console.log(error instanceof TypeError, error.message);
}

const hidden = new Proxy(list, {
  has(t: any, p: any) {
    return p === "length" ? false : Reflect.has(t, p);
  },
});
try {
  console.log("length" in hidden);
} catch (error: any) {
  report(error);
}

const missing = new Proxy(list, {
  getOwnPropertyDescriptor(t: any, p: any) {
    return p === "length" ? undefined : Reflect.getOwnPropertyDescriptor(t, p);
  },
});
try {
  Object.getOwnPropertyDescriptor(missing, "length");
} catch (error: any) {
  report(error);
}

const undeletable = new Proxy(list, {
  deleteProperty(t: any, p: any) {
    return p === "length" ? true : Reflect.deleteProperty(t, p);
  },
});
try {
  Reflect.deleteProperty(undeletable, "length");
} catch (error: any) {
  report(error);
}

// A descriptor may not turn an array's non-configurable, writable length
// into a non-writable one.
const narrowedLength = new Proxy(list, {
  getOwnPropertyDescriptor(t: any, p: any) {
    if (p !== "length") return Reflect.getOwnPropertyDescriptor(t, p);
    return { value: 3, writable: false, enumerable: false, configurable: false };
  },
});
try {
  Object.getOwnPropertyDescriptor(narrowedLength, "length");
} catch (error: any) {
  report(error);
}

// Defining { configurable: false } for a new property on an extensible
// target violates the defineProperty invariant.
const newLocked = new Proxy({}, {
  defineProperty(t: any, p: any, d: any) {
    return true;
  },
});
try {
  Object.defineProperty(newLocked, "x", { value: 1, configurable: false });
} catch (error: any) {
  report(error);
}

// A non-extensible target rejects a has trap that hides a configurable own
// property, and an ownKeys trap that omits one.
const sealedTarget: any = { a: 1 };
Reflect.preventExtensions(sealedTarget);
const sealed = sealedTarget;
const hidesConfigurable = new Proxy(sealed, {
  has() {
    return false;
  },
});
try {
  console.log("a" in hidesConfigurable);
} catch (error: any) {
  report(error);
}

const omitsOwnKey = new Proxy(sealed, {
  ownKeys() {
    return [];
  },
});
try {
  Reflect.ownKeys(omitsOwnKey);
} catch (error: any) {
  report(error);
}

// isExtensible and preventExtensions must agree with the target.
const sealedTarget2: any = { a: 1 };
Reflect.preventExtensions(sealedTarget2);
const saysExtensible = new Proxy(sealedTarget2, {
  isExtensible() {
    return true;
  },
});
try {
  Object.isExtensible(saysExtensible);
} catch (error: any) {
  report(error);
}

const staysExtensible = new Proxy({ a: 1 }, {
  preventExtensions() {
    return true;
  },
});
try {
  Object.preventExtensions(staysExtensible);
} catch (error: any) {
  report(error);
}

// A non-extensible target fixes its prototype.
const sealedTarget3: any = { a: 1 };
Reflect.preventExtensions(sealedTarget3);
const pinned = new Proxy(sealedTarget3, {
  setPrototypeOf() {
    return true;
  },
});
try {
  Object.setPrototypeOf(pinned, null);
} catch (error: any) {
  report(error);
}

// A construct trap must answer an object.
function Box(this: any): void {}
const badConstruct = new Proxy(Box as any, {
  construct() {
    return 1 as any;
  },
});
try {
  new badConstruct();
} catch (error: any) {
  report(error);
}
