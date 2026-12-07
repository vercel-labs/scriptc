// A Proxy handler whose traps declare the target's record type still
// receives the live target: a write through the trap parameter reaches the
// object the proxy and the program hold, and the other traps answer from it.
interface Row {
  a: number;
}

const target: Row = { a: 1 };
const proxy = new Proxy(target, {
  get(t: Row, k: string | symbol, r: any) {
    return t.a;
  },
  set(t: Row, k: string | symbol, v: number) {
    t.a = v;
    return true;
  },
  has(t: Row, k: string | symbol) {
    return k === "a";
  },
  ownKeys(t: Row) {
    return ["a"];
  },
});
proxy.a = 5;
console.log("proxy", proxy.a, target.a);
console.log("has", "a" in proxy, "b" in proxy);
console.log("keys", Object.keys(proxy).join(","));

function makeRow(): Row {
  return { a: 2 };
}
const capsule = makeRow();
const capsuleProxy = new Proxy(capsule, {
  get(t: Row, k: string | symbol, r: any) {
    return t.a;
  },
  set(t: Row, k: string | symbol, v: number) {
    t.a = v;
    return true;
  },
});
capsuleProxy.a = 7;
console.log("capsule", capsuleProxy.a, capsule.a);

const readOnly = new Proxy(target, {
  get(t: Row, k: string | symbol, r: any) {
    return t.a;
  },
});
console.log("read only", readOnly.a);
