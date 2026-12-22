// A statically named write through a dictionary/index-signature type runs
// through the checked-dynamic store (Proxy traps, setters, frozen objects and
// evaluation order are Node's), while the enclosing function keeps its static
// tier.
interface Dict {
  [key: string]: any;
}

let order = "";
function receiver(): Dict {
  order += "r";
  return store;
}
function value(text: string): string {
  order += "v";
  return text;
}

const store: Dict = {};
receiver().foo = value("red");
console.log(store.foo, order);

const chained: Dict = {};
const result = (chained.a = chained["b"] = 7);
console.log(chained.a, chained.b, result);

const proxied: Dict = {};
let trapped = "";
const proxy = new Proxy(proxied, {
  set(target, key, val) {
    trapped = String(key);
    (target as Record<string, any>)[String(key)] = `trapped:${String(val)}`;
    return true;
  },
});
const writeProxy = (d: Dict): void => {
  d.backgroundColor = "blue";
};
writeProxy(proxy);
console.log(proxied.backgroundColor, trapped);

let seen = "";
const withSetter: Dict = {
  set color(v: string) {
    seen = v;
  },
};
const writeSetter = (d: Dict): void => {
  d.color = "green";
};
writeSetter(withSetter);
console.log(seen);

const frozen: Dict = Object.freeze({ fixed: 1 });
try {
  frozen.added = 2;
} catch (error) {
  console.log((error as Error).name, frozen.added);
}
