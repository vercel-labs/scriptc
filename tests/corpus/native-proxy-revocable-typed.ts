// Typed bindings of Proxy.revocable keep the live Proxy identity: the
// checker's target layout must not be materialized at the construction
// site, so revoking before first use throws, and a trap's throw stays at
// the operation inside the caller's try/catch.
const target: { a: number } = { a: 1 };
const { proxy, revoke } = Proxy.revocable(target, {});
revoke();
try {
  console.log(proxy.a);
} catch (error: any) {
  console.log("destructured", error instanceof TypeError, error.message);
}

const pair: { proxy: { c: number }; revoke: () => void } = Proxy.revocable({ c: 3 }, {});
pair.revoke();
try {
  console.log(pair.proxy.c);
} catch (error: any) {
  console.log("record", error instanceof TypeError, error.message);
}

const callback: () => number = () => 1;
const throwing: { proxy: { d: number }; revoke: () => void } = Proxy.revocable(
  { d: 4 },
  {
    get(_target: { d: number }, _key: string | symbol) {
      callback();
      throw new Error("trap boom");
    },
  },
);
try {
  console.log("value", throwing.proxy.d);
} catch (error: any) {
  console.log("trap", error.message);
}

const during: { proxy: { e: number }; revoke: () => void } = Proxy.revocable(
  { e: 5 },
  {
    get() {
      during.revoke();
      throw new Error("revoked in trap");
    },
  },
);
try {
  console.log(during.proxy.e);
} catch (error: any) {
  console.log("during", error.message);
}
try {
  console.log(during.proxy.e);
} catch (error: any) {
  console.log("after", error instanceof TypeError, error.message);
}

// The same record assigned to a typed binding declared earlier: the write
// itself must not materialize the proxy's target.
let assignedLater: { proxy: { f: number }; revoke: () => void };
assignedLater = Proxy.revocable({ f: 6 }, {});
assignedLater.revoke();
try {
  console.log(assignedLater.proxy.f);
} catch (error: any) {
  console.log("assigned", error instanceof TypeError, error.message);
}

// Non-destructured member reads keep the live revocable values: reading
// pair.proxy (or pair.revoke) must not copy the target or wrap the closure.
const pairB = Proxy.revocable({ b: 1 }, {});
const onlyProxy = pairB.proxy;
pairB.revoke();
try {
  console.log(onlyProxy.b);
} catch (error: any) {
  console.log("member", error instanceof TypeError, error.message);
}

const pairC = Proxy.revocable({ c: 2 }, {});
const revokeC = pairC.revoke;
const proxyC = pairC.proxy;
revokeC();
try {
  console.log(proxyC.c);
} catch (error: any) {
  console.log("closure", error instanceof TypeError, error.message);
}

const pairD: { proxy: { d: number }; revoke: () => void } = Proxy.revocable({ d: 3 }, {});
const onlyTyped: { d: number } = pairD.proxy;
pairD.revoke();
try {
  console.log(onlyTyped.d);
} catch (error: any) {
  console.log("typedMember", error instanceof TypeError, error.message);
}
