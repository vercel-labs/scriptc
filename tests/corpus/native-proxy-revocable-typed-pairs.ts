// A revocable pair passed as a typed parameter stays checked-dynamic: its
// `proxy` member is the live Proxy identity, so every typed get and set path
// after revoke runs through the traps and throws Node's revoked TypeError.
interface RevocableSlot {
  a?: number;
}
interface RevocablePair {
  proxy: RevocableSlot;
  revoke: () => void;
}

function attempt(label: string, write: () => void): void {
  try {
    write();
    console.log(label, "assigned 2");
  } catch (error: any) {
    console.log(label, error instanceof TypeError, error.message);
  }
}

function exercisePair(pair: RevocablePair): void {
  const typedSlot: RevocableSlot = pair.proxy;
  const { proxy: destructuredSlot } = pair;

  function interfaceParam(hit: RevocableSlot): void {
    hit = pair.proxy;
    hit.a = 2;
  }

  function destructuredParam(hit: RevocableSlot): void {
    ({ proxy: hit } = pair);
    hit.a = 2;
  }

  pair.revoke();
  attempt("typedSlot", () => {
    typedSlot.a = 2;
  });
  attempt("destructuredSlot", () => {
    destructuredSlot.a = 2;
  });
  attempt("interfaceParam", () => {
    interfaceParam({});
  });
  attempt("destructuredParam", () => {
    destructuredParam({});
  });
}

exercisePair(Proxy.revocable({ a: 1 }, {}));

function makeRevocablePair(): RevocablePair {
  return Proxy.revocable({ a: 2 }, {});
}
exercisePair(makeRevocablePair());

// A cast of the revocable pair to the typed interface keeps the live pair
// (checked-dynamic ABI), so the same four paths throw on revoke.
exercisePair(Proxy.revocable({ a: 3 }, {}) as unknown as RevocablePair);

// A revoked proxy member passed to an uncast interface-typed parameter is
// still the live proxy: the callee's write throws Node's revoked set.
function writeThroughParam(hit: RevocableSlot): void {
  hit.a = 2;
}
const uncastPair: RevocablePair = Proxy.revocable({ a: 4 }, {});
uncastPair.revoke();
attempt("uncastParam", () => {
  writeThroughParam(uncastPair.proxy);
});
