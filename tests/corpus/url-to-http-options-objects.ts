import { createRequire } from "node:module";
const url: any = createRequire(import.meta.url)("node:url");

const show = (label: string, value: any): void => {
  const shown = Object.keys(value)
    .map((key) => {
      const member = value[key];
      const text = typeof member === "number" && Number.isNaN(member) ? "NaN" : JSON.stringify(member);
      return `${key}=${text}`;
    })
    .join(" ");
  console.log(`${label} ${Object.getPrototypeOf(value) === null} ${shown}`);
};
const attempt = (label: string, fn: () => any): any => {
  try {
    const value = fn();
    if (value && Object.getPrototypeOf(value) === null) show(label, value);
    else console.log(`${label} returned ${String(value)}`);
    return value;
  } catch (error) {
    console.log(`${label} ${(error as Error).name}: ${(error as Error).message}`);
    return undefined;
  }
};

show("empty", url.urlToHttpOptions({}));
show("hostname", url.urlToHttpOptions({ hostname: "h" }));
show("ipv6", url.urlToHttpOptions({ hostname: "[::1]", port: "" }));
show("lone bracket", url.urlToHttpOptions({ hostname: "[", port: "" }));
show("bracket accent", url.urlToHttpOptions({ hostname: "[\u00e9", port: "" }));
show("bracket astral", url.urlToHttpOptions({ hostname: "[\u{1f600}", port: "" }));
show("port text", url.urlToHttpOptions({ hostname: "h", port: "0x10" }));
show("port null", url.urlToHttpOptions({ hostname: "h", port: null }));
show("numeric path", url.urlToHttpOptions({ hostname: "h", port: "", pathname: 5, search: 6 }));
show("credentials", url.urlToHttpOptions({ hostname: "h", port: "", username: "%20u", password: "p%20" }));
show("extended", url.urlToHttpOptions({ hostname: "h", port: "", extra: 42, pathname: "/x" }));
show("accessors", url.urlToHttpOptions({ get protocol() { return "http:"; }, get hostname() { return "[::1]"; }, port: "" }));

attempt("string", () => url.urlToHttpOptions("http://a/"));
attempt("number", () => url.urlToHttpOptions(5));
attempt("null", () => url.urlToHttpOptions(null));
attempt("boolean", () => url.urlToHttpOptions(true));
attempt("symbol", () => url.urlToHttpOptions(Symbol("s")));
attempt("function", () => url.urlToHttpOptions(function named() {}));
attempt("bad username", () => url.urlToHttpOptions({ hostname: "h", port: "", username: "%" }));
attempt("symbol password", () => url.urlToHttpOptions({ hostname: "x", username: "u", password: Symbol("p") }));

const reader = (steps: string[], members: any): any => {
  const object: any = {};
  for (const name of ["hostname", "pathname", "port", "username", "password", "search", "protocol", "hash", "href"]) {
    Object.defineProperty(object, name, {
      enumerable: true,
      configurable: true,
      get: () => {
        steps.push(name);
        const member = members[name];
        if (member instanceof Error) throw member;
        return member;
      },
    });
  }
  return object;
};
const members: any = { hostname: "h", pathname: "/p", port: "", username: "u", password: "p", search: "?s", protocol: "http:", hash: "", href: "h" };
for (const broken of ["none", "hostname", "pathname", "hash", "href"]) {
  const steps: string[] = [];
  const failing: any = Object.assign({}, members, broken === "none" ? {} : { [broken]: new Error(broken) });
  attempt(`throws ${broken}`, () => url.urlToHttpOptions(reader(steps, failing)));
  console.log(`throws ${broken} read ${steps.join(" ")}`);
}
show("bracket interior", url.urlToHttpOptions({ hostname: "[a\u{1f600}b]", port: "" }));

const pathnameSteps: string[] = [];
const throwing = { toString() { pathnameSteps.push("toString"); throw new Error("pathname toString"); } };
attempt("pathname toString", () => url.urlToHttpOptions(reader(pathnameSteps, Object.assign({}, members, { pathname: throwing }))));
console.log(`pathname toString read ${pathnameSteps.join(" ")}`);

show("proxy", url.urlToHttpOptions(new Proxy({ extra: 42 }, {})));
show("proxy trap", url.urlToHttpOptions(new Proxy({ hostname: "h", port: "" }, { get: (target: any, key: any): any => (key === "protocol" ? "https:" : target[key]) })));
const proxySymbol = Symbol("proxy");
const proxySymbolOptions = url.urlToHttpOptions(new Proxy({ hostname: "h", port: "", [proxySymbol]: 3 }, {}));
console.log(`proxy symbol ${Object.getOwnPropertySymbols(proxySymbolOptions).length} ${String(proxySymbolOptions[proxySymbol])}`);
const symbolTraps: string[] = [];
const symbolTrapped = new Proxy(
  { hostname: "h", port: "", [proxySymbol]: 4 },
  {
    ownKeys(target: any): any { return Reflect.ownKeys(target); },
    getOwnPropertyDescriptor(target: any, key: any): any {
      symbolTraps.push(`descriptor:${String(key)}`);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    get(target: any, key: any): any {
      symbolTraps.push(`get:${String(key)}`);
      return target[key];
    },
  },
);
const symbolTrappedOptions = url.urlToHttpOptions(symbolTrapped);
console.log(`proxy symbol trap ${String(symbolTrappedOptions[proxySymbol])} order ${symbolTraps.join(" ")}`);
const requiredSymbol = Symbol("required");
const reorderedTarget: any = {};
Object.defineProperty(reorderedTarget, "fixed", { value: 1, enumerable: true, configurable: false, writable: true });
const reorderedOptions = url.urlToHttpOptions(new Proxy(reorderedTarget, { ownKeys(target: any): any { return [requiredSymbol, "fixed"]; } }));
console.log(`proxy required ${String(requiredSymbol in reorderedOptions)} ${reorderedOptions.fixed}`);
attempt("proxy throws", () => url.urlToHttpOptions(new Proxy({}, { get: (target: any, key: any): any => { if (key === "pathname") throw new Error("pathname"); return target[key]; } })));

const symbol = Symbol("extra");
const symbolSource: any = { hostname: "h", port: "", plain: 1 };
symbolSource[symbol] = 2;
const symbolOptions = url.urlToHttpOptions(symbolSource);
console.log(`symbol copied ${Object.getOwnPropertySymbols(symbolOptions).length} ${String(symbolOptions[symbol])} plain=${symbolOptions.plain}`);
const late = Symbol("late");
const lateSource: any = {};
Object.defineProperty(lateSource, "first", {
  enumerable: true,
  configurable: true,
  get() {
    lateSource[late] = 42;
    return 1;
  },
});
const lateOptions = url.urlToHttpOptions(lateSource);
console.log(`late symbol ${String(late in lateOptions)} ${String(lateSource[late])} first=${lateOptions.first}`);
const trapLog: string[] = [];
const trapped = new Proxy(
  { a: 1, b: 2, c: 3 },
  {
    ownKeys(target: any): any { trapLog.push("ownKeys"); return Reflect.ownKeys(target); },
    getOwnPropertyDescriptor(target: any, key: any): any { trapLog.push(`descriptor:${String(key)}`); return Reflect.getOwnPropertyDescriptor(target, key); },
    get(target: any, key: any): any {
      trapLog.push(`get:${String(key)}`);
      if (key === "b") throw new Error("b");
      return target[key];
    },
  },
);
attempt("proxy interleaved", () => url.urlToHttpOptions(trapped));
console.log(`proxy interleaved order ${trapLog.join(" ")}`);
show("proxy enumerable", url.urlToHttpOptions(new Proxy({ hostname: "h", port: "", a: 1 }, {})));
const deleted = new Proxy(
  { a: 1, b: 2, c: 3 },
  {
    getOwnPropertyDescriptor(target: any, key: any): any {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
      if (key === "a") delete target.b;
      return descriptor;
    },
    get(target: any, key: any): any {
      trapLog.push(`late:${String(key)}`);
      return target[key];
    },
  },
);
trapLog.length = 0;
show("proxy deletes", url.urlToHttpOptions(deleted));
console.log(`proxy deletes order ${trapLog.join(" ")}`);
