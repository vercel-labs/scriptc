// Object rest and spread over a native Proxy honor its ownKeys and
// getOwnPropertyDescriptor traps for typed bindings: the hidden property is
// omitted instead of being read, and the typed rest record holds the
// remaining own enumerable fields.
interface Row {
  a: number;
  b: number;
}

const target: Row = { a: 1, b: 2 };
const handler: ProxyHandler<Row> = {
  ownKeys(t) {
    return Reflect.ownKeys(t);
  },
  getOwnPropertyDescriptor(t, k) {
    if (k === "b") return undefined;
    return Reflect.getOwnPropertyDescriptor(t, k);
  },
};
const proxy: Row = new Proxy(target, handler);
const { a, ...rest } = proxy;
console.log(a, Object.keys(rest).join(","));

const copy = { ...proxy };
console.log(Object.keys(copy).join(","), copy.a);

const recordProxy = new Proxy(
  { a: 1, b: 2, c: 3 },
  {
    ownKeys(t: any) {
      return Reflect.ownKeys(t);
    },
    getOwnPropertyDescriptor(t: any, k: any) {
      if (k === "c") return undefined;
      return Reflect.getOwnPropertyDescriptor(t, k);
    },
  },
);
const { ...typedRest } = recordProxy;
console.log(Object.keys(typedRest).join(","), typedRest.a, typedRest.b);

// A `proxy` binding destructured from Proxy.revocable is the live identity:
// the rest pattern and spread read it through the traps, and revoking it
// afterwards takes effect.
const revocableTarget: Row = { a: 7, b: 8 };
const { proxy: revocableProxy, revoke } = Proxy.revocable(revocableTarget, handler);
const { a: revocableA, ...revocableRest } = revocableProxy;
console.log(revocableA, Object.keys(revocableRest).join(","));
const revocableCopy = { ...revocableProxy };
console.log(Object.keys(revocableCopy).join(","), revocableCopy.a);
revoke();
try {
  console.log(revocableProxy.a);
} catch (error: any) {
  console.log("revoked", error instanceof TypeError);
}
