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

// A trap that captures the revoke handle into a typed binding: the dynamic
// closure converts into the typed function slot and revokes on call.
const capturePair: { proxy: { g: number }; revoke: () => void } = Proxy.revocable(
  { g: 7 },
  {
    get() {
      capturedRevoke();
      throw new Error("captured revoke");
    },
  },
);
let capturedRevoke: () => void;
capturedRevoke = capturePair.revoke;
try {
  console.log(capturePair.proxy.g);
} catch (error: any) {
  console.log("captured", error.message);
}
try {
  console.log(capturePair.proxy.g);
} catch (error: any) {
  console.log("capturedAfter", error instanceof TypeError, error.message);
}

// A typed destructured assignment from the pair stores the live proxy: the
// revoked proxy reports Node's 'set' on the next write, not a 'get' at the
// assignment itself.
const destrPair: { proxy: { h?: number }; revoke: () => void } = Proxy.revocable({ h: 8 }, {});
let destrHit: { h?: number } = {};
destrPair.revoke();
try {
  ({ proxy: destrHit } = destrPair);
  console.log("destrAssign ok");
} catch (error: any) {
  console.log("destrAssign", error.message);
}
try {
  ({ h: destrHit.h } = { h: 9 });
} catch (error: any) {
  console.log("destrSet", error instanceof TypeError, error.message);
}

// A typed interface slot that receives the live proxy keeps it: the
// parameter's checked-dynamic storage avoids copying the target, so a set
// after revoke throws Node's revoked TypeError.
interface ProxySlot {
  a?: number;
}
const paramPair: { proxy: ProxySlot; revoke: () => void } = Proxy.revocable({ a: 10 }, {});
function captureIntoParam(hit: ProxySlot): void {
  hit = paramPair.proxy;
  paramPair.revoke();
  try {
    hit.a = 11;
    console.log("paramSet ok");
  } catch (error: any) {
    console.log("paramSet", error instanceof TypeError, error.message);
  }
}
captureIntoParam({});

const destrParamPair: { proxy: ProxySlot; revoke: () => void } = Proxy.revocable({ a: 12 }, {});
function destructureIntoParam(hit: ProxySlot): void {
  try {
    ({ proxy: hit } = destrParamPair);
    console.log("paramDestr ok");
  } catch (error: any) {
    console.log("paramDestr", error instanceof TypeError, error.message);
  }
  try {
    hit.a = 13;
    console.log("paramDestrSet ok");
  } catch (error: any) {
    console.log("paramDestrSet", error instanceof TypeError, error.message);
  }
}
destrParamPair.revoke();
destructureIntoParam({});
