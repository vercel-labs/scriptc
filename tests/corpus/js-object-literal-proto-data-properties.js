// An object literal's `__proto__:` property installs the literal's
// [[Prototype]] while the literal is built, and PropertyDefinitionEvaluation
// still defines every data property it names (CreateDataPropertyOrThrow —
// never [[Set]]). A setter, a getter, or a non-writable data property the new
// prototype carries for a later key therefore neither runs nor blocks the own
// property, and each field lands with writable, enumerable, and configurable
// all true. Evaluation order (keys before values, fields in source order)
// is unchanged.

const calls = [];

const proto = {
  set watched(value) {
    calls.push("watched");
  },
  set onlySetter(value) {
    calls.push("onlySetter");
  },
  set second(value) {
    calls.push("second");
  },
  set third(value) {
    calls.push("third");
  },
  get inheritedGetter() {
    return "from prototype";
  },
  method() {
    return "from prototype";
  },
};
Object.defineProperty(proto, "frozen", {
  value: "prototype",
  writable: false,
  enumerable: true,
  configurable: true,
});

function own(object, key) {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (descriptor === undefined) return "none";
  return JSON.stringify([
    descriptor.value,
    descriptor.writable,
    descriptor.enumerable,
    descriptor.configurable,
  ]);
}

function build(value, key) {
  return { __proto__: proto, watched: value, [key]: 1 };
}

const built = build(7, "computed");
console.log(
  "setter",
  Object.keys(built).join(","),
  own(built, "watched"),
  built.watched,
  Object.getPrototypeOf(built) === proto,
  calls.length,
);

const accessors = {
  __proto__: proto,
  onlySetter: 3,
  inheritedGetter: "own",
  frozen: "own",
};
console.log(
  "shadow",
  Object.keys(accessors).join(","),
  own(accessors, "onlySetter"),
  own(accessors, "inheritedGetter"),
  own(accessors, "frozen"),
  calls.join(","),
);

const prototyped = { __proto__: proto, method() { return "own method"; } };
console.log(
  "method",
  Object.keys(prototyped).join(","),
  prototyped.method(),
  own(prototyped, "method") !== "none",
);

function buildMixed() {
  return {
    __proto__: proto,
    first: 1,
    second: 2,
    get local() {
      return "local";
    },
    third: 3,
    ...{ spread: 4 },
  };
}
const mixed = buildMixed();
console.log(
  "mixed",
  Object.keys(mixed).join(","),
  own(mixed, "first"),
  own(mixed, "second"),
  own(mixed, "third"),
  own(mixed, "spread"),
  mixed.local,
  calls.join(","),
);

const before = { first: 1, __proto__: proto };
console.log("before", Object.keys(before).join(","), own(before, "first"), calls.join(","));

const order = [];
function tag(label, value) {
  order.push(label);
  return value;
}
const ordered = {
  a: tag("a", 1),
  __proto__: tag("proto", proto),
  b: tag("b", 2),
};
console.log(
  "order",
  order.join(","),
  Object.keys(ordered).join(","),
  Object.getPrototypeOf(ordered) === proto,
);

const key = "computed";
const nullProto = { __proto__: null, own: 1, [key]: 2 };
console.log(
  "null",
  Object.getPrototypeOf(nullProto),
  Object.keys(nullProto).join(","),
  own(nullProto, "own"),
  "toString" in nullProto,
);
