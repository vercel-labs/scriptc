// %Iterator.prototype%[Symbol.toStringTag]'s setter is
// SetterThatIgnoresPrototypeProperties. An assignment on a receiver that owns
// no such property reaches it directly and it creates Node's enumerable,
// writable, configurable data property. A receiver that does own the property
// reaches it through %Iterator.prototype%'s [[Set]] with `this` = the
// receiver (Reflect.set's fourth argument), and the setter must then run the
// ordinary [[Set]] on the receiver: the value is assigned and the own
// property keeps its attributes, an own accessor's setter runs, and a
// non-writable property or getter-only accessor refuses the write with a
// TypeError instead of the descriptor being rewritten.
// `__proto__` gives a receiver %Iterator.prototype% without the static
// iterator type Object.setPrototypeOf returns, and keeps %Iterator.prototype%
// itself out of a variable, which an untyped write would convert through the
// native generator snapshot fence.
const tag = Symbol.toStringTag;
const inheriting = () => {
  const object = {};
  object.__proto__ = Iterator.prototype;
  return object;
};
// A holder that owns nothing reaches the inherited accessor with this = the
// receiver, and writes nothing on the holder itself.
const viaHolder = (receiver, value) => Reflect.set(inheriting(), tag, value, receiver);
const shape = (d) =>
  d === undefined
    ? "none"
    : JSON.stringify([d.get !== undefined || d.set !== undefined, d.value, d.writable, d.enumerable, d.configurable]);
// Object.assign copies enumerable own properties, symbols included.
const copiesTag = (o) => Object.getOwnPropertySymbols(Object.assign({}, o)).length;

// No own property: the assignment creates Node's builtin shape, which the
// receiver then owns, so a later delete uncovers the accessor again.
const created = inheriting();
created[tag] = "created";
console.log(
  "create",
  shape(Object.getOwnPropertyDescriptor(created, tag)),
  created[tag],
  copiesTag(created),
  Object.prototype.toString.call(created),
);
created[tag] = "rewritten";
console.log("create rewrite", created[tag], shape(Object.getOwnPropertyDescriptor(created, tag)));
console.log(
  "create delete",
  Reflect.deleteProperty(created, tag),
  shape(Object.getOwnPropertyDescriptor(created, tag)),
  created[tag],
);

// A non-configurable writable own property takes the value and keeps its
// attributes instead of refusing the assignment.
const sealed = inheriting();
Object.defineProperty(sealed, tag, { value: "before", writable: true, enumerable: false, configurable: false });
console.log(
  "nonconfigurable",
  viaHolder(sealed, "after"),
  shape(Object.getOwnPropertyDescriptor(sealed, tag)),
  sealed[tag],
  copiesTag(sealed),
);

// A configurable non-enumerable own property stays non-enumerable.
const hidden = inheriting();
Object.defineProperty(hidden, tag, { value: 1, writable: true, enumerable: false, configurable: true });
console.log("nonenumerable", viaHolder(hidden, 2), shape(Object.getOwnPropertyDescriptor(hidden, tag)), hidden[tag], copiesTag(hidden));

// An own accessor is the property the write runs, and it stays the property.
const accessorLog = [];
const accessor = inheriting();
let held = "start";
Object.defineProperty(accessor, tag, {
  get: () => held,
  set: (v) => {
    accessorLog.push(`${v}`);
    held = `${v}!`;
  },
  enumerable: false,
  configurable: true,
});
console.log(
  "accessor",
  viaHolder(accessor, "set"),
  shape(Object.getOwnPropertyDescriptor(accessor, tag)),
  accessor[tag],
  accessorLog.join(","),
);

// A non-writable own property and a getter-only own accessor refuse the write
// and keep the property they have.
const readonly = inheriting();
Object.defineProperty(readonly, tag, { value: 1, writable: false, enumerable: true, configurable: true });
try {
  console.log("readonly", viaHolder(readonly, 2), shape(Object.getOwnPropertyDescriptor(readonly, tag)), readonly[tag]);
} catch (e) {
  console.log("readonly", e.constructor.name, e instanceof TypeError, shape(Object.getOwnPropertyDescriptor(readonly, tag)));
}
const getterOnly = inheriting();
Object.defineProperty(getterOnly, tag, { get: () => 1, enumerable: true, configurable: true });
try {
  console.log("getteronly", viaHolder(getterOnly, 2), shape(Object.getOwnPropertyDescriptor(getterOnly, tag)), getterOnly[tag]);
} catch (e) {
  console.log("getteronly", e.constructor.name, e instanceof TypeError, shape(Object.getOwnPropertyDescriptor(getterOnly, tag)));
}

// The write lands on the receiver only: a holder that owns nothing still owns
// nothing, answers the accessor's "Iterator", and %Iterator.prototype% keeps
// the accessor.
const holder = inheriting();
const target = inheriting();
target[tag] = "target";
console.log(
  "holder",
  viaHolder(target, "via"),
  shape(Object.getOwnPropertyDescriptor(holder, tag)),
  holder[tag],
  target[tag],
  Iterator.prototype[tag],
);

// A Proxy receiver keeps no symbol table of its own: the setter's own-property
// probe is the proxy's getOwnPropertyDescriptor trap and the creation is its
// defineProperty trap, so a proxy over an object that inherits the accessor
// creates Node's builtin shape on the target instead of refusing the symbol.
const proxiedTarget = inheriting();
const proxyLog = [];
const proxied = new Proxy(proxiedTarget, {
  getOwnPropertyDescriptor: (t, key) => {
    proxyLog.push(`probe ${String(key)}`);
    return Object.getOwnPropertyDescriptor(t, key);
  },
  defineProperty: (t, key, d) => {
    proxyLog.push(`define ${String(key)} ${JSON.stringify(d.value)}`);
    return Object.defineProperty(t, key, d);
  },
});
proxied[tag] = "proxied";
console.log(
  "proxy",
  shape(Object.getOwnPropertyDescriptor(proxied, tag)),
  proxied[tag],
  shape(Object.getOwnPropertyDescriptor(proxiedTarget, tag)),
  proxyLog.join(","),
);
proxyLog.length = 0;
proxied[tag] = "rewritten";
console.log("proxy rewrite", proxied[tag], proxyLog.join(","));
