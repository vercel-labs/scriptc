// JSON.stringify over native Proxies: object proxies walk ownKeys,
// getOwnPropertyDescriptor and get in Node's order; array proxies read length
// and indexes; nested proxies and toJSON work through the trap helpers.
type Log = string[];

function objectProxy(target: any, log: Log, name: string): any {
  return new Proxy(target, {
    get(t: any, k: any, r: any) {
      log.push(name + ":get:" + String(k));
      return Reflect.get(t, k, r);
    },
    ownKeys(t: any) {
      log.push(name + ":ownKeys");
      return Reflect.ownKeys(t);
    },
    getOwnPropertyDescriptor(t: any, k: any) {
      log.push(name + ":gopd:" + String(k));
      return Reflect.getOwnPropertyDescriptor(t, k);
    },
  });
}

function arrayProxy(target: any, log: Log, name: string): any {
  return new Proxy(target, {
    get(t: any, k: any, r: any) {
      log.push(name + ":get:" + String(k));
      return Reflect.get(t, k, r);
    },
  });
}

function errorText(run: () => any): string {
  try {
    return String(run());
  } catch (error: any) {
    return error.name + ": " + error.message;
  }
}

const sym = Symbol("s");
const objLog: Log = [];
const objTarget: any = { b: 2, a: 1, [sym]: 3 };
Object.defineProperty(objTarget, "hidden", { value: 4, enumerable: false, configurable: true, writable: true });
const obj: any = objectProxy(objTarget, objLog, "obj");
console.log(JSON.stringify(obj), objLog.join("|"));

const keyLog: Log = [];
const keyTarget: any = { a: 1, b: 2 };
const keyProxy: any = new Proxy(keyTarget, {
  get(t: any, k: any, r: any) {
    keyLog.push("keys:get:" + String(k));
    return Reflect.get(t, k, r);
  },
  ownKeys(t: any) {
    keyLog.push("keys:ownKeys");
    return ["b", "ghost", sym, "a"];
  },
  getOwnPropertyDescriptor(t: any, k: any) {
    keyLog.push("keys:gopd:" + String(k));
    return Reflect.getOwnPropertyDescriptor(t, k);
  },
});
console.log(JSON.stringify(keyProxy), keyLog.join("|"));

const arrLog: Log = [];
const arr: any = arrayProxy([1, 2], arrLog, "arr");
console.log(JSON.stringify(arr), arrLog.join("|"));

const lengths: any[] = [1, 2.7, "2", -1, undefined, null];
const lengthTexts: string[] = [];
for (const length of lengths) {
  const p: any = new Proxy([10, 20, 30], {
    get(t: any, k: any, r: any) {
      if (k === "length") return length;
      return Reflect.get(t, k, r);
    },
  });
  lengthTexts.push(JSON.stringify(p));
}
const valueLength: any = new Proxy([7, 8], {
  get(t: any, k: any, r: any) {
    if (k === "length") return { valueOf() { return 1; } };
    return Reflect.get(t, k, r);
  },
});
lengthTexts.push(JSON.stringify(valueLength));
console.log(lengthTexts.join("|"));

const lenLog: Log = [];
const lenProxy: any = new Proxy({ valueOf() { lenLog.push("valueOf"); return 1; } }, {
  get(t: any, k: any, r: any) {
    lenLog.push("lenget:" + String(k));
    return Reflect.get(t, k, r);
  },
});
const arrLen: any = new Proxy([1, 2], {
  get(t: any, k: any, r: any) {
    lenLog.push("arrget:" + String(k));
    if (k === "length") return lenProxy;
    return Reflect.get(t, k, r);
  },
});
console.log(JSON.stringify(arrLen), lenLog.join("|"));

const callableLengthTexts: string[] = [];
for (const method of ["valueOf", "toString"]) {
  const hook: any = new Proxy(function () { return method === "valueOf" ? 1 : "1"; }, {
    apply() { return method === "valueOf" ? 1 : "1"; },
  });
  const p: any = new Proxy([4, 5], {
    get(t: any, k: any, r: any) {
      if (k === "length") return method === "valueOf" ? { valueOf: hook } : { toString: hook };
      return Reflect.get(t, k, r);
    },
  });
  callableLengthTexts.push(JSON.stringify(p));
}
console.log(callableLengthTexts.join("|"));

const nestLog: Log = [];
const inner: any = objectProxy({ y: 5 }, nestLog, "inner");
const outer: any = objectProxy({ x: inner, z: 6 }, nestLog, "outer");
console.log(JSON.stringify(outer), nestLog.join("|"));
console.log(JSON.stringify({ p: arrayProxy([inner], [], "hidden") }));
const chainLog: Log = [];
const chainedInner: any = objectProxy({ q: 1 }, chainLog, "chain");
const chainedOuter: any = new Proxy(chainedInner, {});
console.log(JSON.stringify(chainedOuter), chainLog.join("|"));

const jsonLog: Log = [];
let jsonProxy: any = null;
const jsonTarget: any = { a: 1, toJSON(k: any) { jsonLog.push("toJSON:" + String(k) + ":" + String(this === jsonProxy)); return { b: 2 }; } };
jsonProxy = objectProxy(jsonTarget, jsonLog, "tojson");
console.log(JSON.stringify(jsonProxy), jsonLog.join("|"));

const leafLog: Log = [];
const leaf: any = objectProxy({ z: 3 }, leafLog, "leaf");
const wrapper: any = new Proxy({ toJSON() { return leaf; } }, {
  get(t: any, k: any, r: any) {
    leafLog.push("wrap:get:" + String(k));
    return Reflect.get(t, k, r);
  },
});
console.log(JSON.stringify(wrapper), leafLog.join("|"));

const elLog: Log = [];
const elArr: any = arrayProxy([{ toJSON(k: any) { elLog.push("toJSON:" + String(k)); return 7; } }], elLog, "el");
console.log(JSON.stringify(elArr), elLog.join("|"));

const nonCallLog: Log = [];
const nonCall: any = objectProxy({ a: 1, toJSON: 42 }, nonCallLog, "nc");
console.log(JSON.stringify(nonCall), nonCallLog.join("|"));

function innerFn(): void {}
const fnProxy: any = new Proxy(innerFn as any, {});
console.log(JSON.stringify(fnProxy), JSON.stringify({ f: fnProxy }), JSON.stringify([fnProxy]));

const bag: { a: number; [key: string]: unknown } = { a: 1 };
const callable: any = new Proxy(function () {}, {
  get(t: any, k: any, r: any) {
    return k === "toJSON" ? () => 9 : Reflect.get(t, k, r);
  },
});
bag.proxied = callable;
bag.nested = { inner: callable };
bag.list = [callable];
console.log(JSON.stringify(bag));

const revoked: any = Proxy.revocable({ a: 1 }, {});
revoked.revoke();
console.log(errorText(() => JSON.stringify(revoked.proxy)));
console.log(errorText(() => JSON.stringify({ x: revoked.proxy })));
console.log(errorText(() => JSON.stringify([revoked.proxy])));
const revokedArr: any = Proxy.revocable([1], {});
revokedArr.revoke();
console.log(errorText(() => JSON.stringify(revokedArr.proxy)));
let revokeDuring: any;
revokeDuring = Proxy.revocable({ a: 1 }, { ownKeys() { revokeDuring.revoke(); return ["a"]; } });
console.log(errorText(() => JSON.stringify(revokeDuring.proxy)));
let revokeDescriptor: any;
revokeDescriptor = Proxy.revocable({ a: 1 }, {
  ownKeys() { return ["a"]; },
  getOwnPropertyDescriptor() {
    revokeDescriptor.revoke();
    return { value: 1, enumerable: true, configurable: true };
  },
});
console.log(errorText(() => JSON.stringify(revokeDescriptor.proxy)));

const replLog: Log = [];
const repl: any = objectProxy({ a: 1, b: 2 }, replLog, "repl");
console.log(JSON.stringify(repl, ["b"]), replLog.join("|"));
replLog.length = 0;
console.log(
  JSON.stringify(repl, (k: any, v: any) => {
    replLog.push("repl:" + String(k));
    return v;
  }),
  replLog.join("|"),
);

const proto: any = { toJSON() { return { viaProto: true }; } };
const protoTarget: any = Object.create(proto);
const protoProxy: any = objectProxy(protoTarget, [], "proto");
console.log(JSON.stringify(protoProxy));
