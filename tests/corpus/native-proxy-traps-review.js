// Proxy trap invariants: forwarding defineProperty of an existing
// non-configurable property, has false for absent keys on a non-extensible
// target, constructibility through nested proxies, and a setPrototypeOf
// trap that prevents extensions.
function compare(label, op) {
  try {
    console.log(label, op());
  } catch (error) {
    console.log(label, error instanceof TypeError ? "TypeError" : error.name);
  }
}

const defineTarget = {};
Object.defineProperty(defineTarget, "x", {
  value: 1,
  writable: true,
  enumerable: true,
  configurable: false,
});
const defineProxy = new Proxy(defineTarget, {
  defineProperty(t, k, d) {
    return Reflect.defineProperty(t, k, d);
  },
});
compare("a_forward", () => Reflect.defineProperty(defineProxy, "x", { value: 1, configurable: false }));

const absentTarget = Object.preventExtensions({});
const absentProxy = new Proxy(absentTarget, { has: () => false });
console.log("b_absent_string", "missing" in absentProxy);
console.log("b_absent_symbol", Symbol("missing") in absentProxy);
const presentTarget = { present: 1 };
Object.preventExtensions(presentTarget);
const presentProxy = new Proxy(presentTarget, { has: () => false });
compare("b_present", () => "present" in presentProxy);

function Ctor() {
  this.x = 1;
}
const nested = new Proxy(new Proxy(Ctor, {}), {});
compare("c_construct", () => Reflect.construct(nested, []).x);
const arrow = () => 1;
compare("c_arrow", () => Reflect.construct(new Proxy(arrow, {}), []));
const constructTrap = new Proxy(Ctor, {
  construct() {
    return { x: 7 };
  },
});
compare("c_trap", () => Reflect.construct(constructTrap, []).x);

const protoTarget = {};
const protoProxy = new Proxy(protoTarget, {
  setPrototypeOf(t) {
    Object.preventExtensions(t);
    return true;
  },
});
compare("d_new", () => Reflect.setPrototypeOf(protoProxy, {}));
const sameTarget = {};
const sameProxy = new Proxy(sameTarget, {
  setPrototypeOf(t) {
    Object.preventExtensions(t);
    return true;
  },
});
compare("d_same", () => Reflect.setPrototypeOf(sameProxy, Object.getPrototypeOf(sameTarget)));
