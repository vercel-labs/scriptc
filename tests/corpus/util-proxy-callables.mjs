// Callable Proxy values passed to util.callbackify, util.debounce and
// util.throttle run their traps and report Node's errors for revoked and
// non-callable Proxies.
import { callbackify, debounce, throttle } from "node:util";

function attempt(label, run) {
  try {
    const value = run();
    console.log(label, "ok", typeof value);
  } catch (e) {
    console.log(label, e.constructor.name, e.name, e.code, e.message);
  }
}

async function attemptAsync(label, run) {
  try {
    const value = await run();
    console.log(label, "ok", value);
  } catch (e) {
    console.log(label, e.constructor.name, e.name, e.code, e.message);
  }
}

{
  const log = [];
  const source = function source(a, b) {
    return Promise.resolve(`${a}:${b}`);
  };
  const proxy = new Proxy(source, {
    ownKeys(t) {
      log.push("ownKeys");
      return Reflect.ownKeys(t);
    },
    getOwnPropertyDescriptor(t, key) {
      log.push(`gopd:${String(key)}`);
      return Reflect.getOwnPropertyDescriptor(t, key);
    },
    apply(t, thisArg, args) {
      log.push("apply");
      return Reflect.apply(t, thisArg, args);
    },
  });
  const wrapped = callbackify(proxy);
  console.log("callbackify create", wrapped.name, wrapped.length, log.join(","));
  log.length = 0;
  await new Promise((resolve) => {
    wrapped(3, 4, (err, value) => {
      console.log("callbackify call", err, value, log.join(","));
      resolve();
    });
  });
}

{
  const log = [];
  const wrapped = callbackify(async (value) => value * 2);
  const callback = new Proxy(function callback(err, value) {
    log.push(`body:${err === null}:${value}`);
  }, {
    get(t, key, receiver) {
      log.push(`get:${String(key)}`);
      return Reflect.get(t, key, receiver);
    },
    apply(t, thisArg, args) {
      log.push("apply");
      return Reflect.apply(t, thisArg, args);
    },
  });
  wrapped(5, callback);
  await new Promise((resolve) => setTimeout(resolve, 10));
  console.log("callbackify proxy callback", log.join(","));
}

{
  const noLength = new Proxy(function target(a, b) {}, {
    ownKeys(t) {
      return Reflect.ownKeys(t).filter((key) => key !== "length");
    },
  });
  attempt("callbackify no length", () => callbackify(noLength));
  const gopdThrow = new Proxy(function target(a, b) {}, {
    getOwnPropertyDescriptor(t, key) {
      if (key === "name") throw new RangeError("gopd name boom");
      return Reflect.getOwnPropertyDescriptor(t, key);
    },
  });
  attempt("callbackify gopd throw", () => callbackify(gopdThrow));
}

{
  const log = [];
  let debounced;
  const proxy = new Proxy(function target(a, b) {
    return `${this === debounced}:${a + b}`;
  }, {
    get(t, key, receiver) {
      log.push(`get:${String(key)}`);
      return Reflect.get(t, key, receiver);
    },
    apply(t, thisArg, args) {
      log.push(`apply:${thisArg === debounced}`);
      return Reflect.apply(t, thisArg, args);
    },
  });
  debounced = debounce(proxy, 5);
  console.log("debounce create", debounced.name, debounced.length, log.join(","));
  log.length = 0;
  const promise = debounced(7, 8);
  debounced.flush();
  await attemptAsync("debounce call", async () => `${await promise} ${log.join(",")}`);
}

{
  const log = [];
  let throttled;
  const proxy = new Proxy(function target(a, b) {
    return `${this === throttled}:${a + b}`;
  }, {
    get(t, key, receiver) {
      log.push(`get:${String(key)}`);
      return Reflect.get(t, key, receiver);
    },
    apply(t, thisArg, args) {
      log.push(`apply:${thisArg === throttled}`);
      return Reflect.apply(t, thisArg, args);
    },
  });
  throttled = throttle(proxy, 1, 5);
  console.log("throttle create", throttled.name, throttled.length, log.join(","));
  log.length = 0;
  await attemptAsync("throttle call", async () => `${await throttled(2, 3)} ${log.join(",")}`);
}

{
  const odd = new Proxy(function target() {}, {
    get(t, key, receiver) {
      if (key === "length") return "odd";
      if (key === "name") return 123;
      return Reflect.get(t, key, receiver);
    },
  });
  const debounced = debounce(odd, 10);
  const throttled = throttle(odd, 1, 10);
  console.log("odd members", debounced.length, debounced.name, throttled.length, throttled.name);
  const logReads = [];
  const lengthThrow = new Proxy(function target() {}, {
    get(t, key, receiver) {
      logReads.push(String(key));
      if (key === "length") throw new RangeError("length trap boom");
      return Reflect.get(t, key, receiver);
    },
  });
  attempt("debounce length throw", () => debounce(lengthThrow, 10));
  attempt("throttle length throw", () => throttle(lengthThrow, 1, 10));
  console.log("length reads", logReads.join(","));
}

{
  const revocable = Proxy.revocable(function target() {}, {});
  revocable.revoke();
  attempt("callbackify revoked", () => callbackify(revocable.proxy));
  attempt("debounce revoked", () => debounce(revocable.proxy, 10));
  attempt("throttle revoked", () => throttle(revocable.proxy, 1, 10));
  const wrapped = callbackify(async () => 1);
  attempt("callbackify non-callable", () =>
    Reflect.apply(wrapped, undefined, [new Proxy({}, {})]),
  );
  attempt("debounce non-callable", () => debounce(new Proxy({}, {}), 10));
  attempt("throttle non-callable", () => throttle(new Proxy({}, {}), 1, 10));
}
