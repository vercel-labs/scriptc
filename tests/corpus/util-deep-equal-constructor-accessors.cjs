// util.isDeepStrictEqual reads `constructor` with a Get before it settles a
// value's kind, so an own accessor runs its getter even against another kind of
// object. A plain object's inherited constructor is the Object intrinsic, and
// the weak collections are well-known constructors the gate compares.
const { isDeepStrictEqual: equal } = require("node:util");

function show(label, value) {
  console.log(label + ": " + String(value));
}

function attempt(label, run) {
  try {
    show(label, run());
  } catch (error) {
    show(label, "threw " + error.name + ": " + error.message);
  }
}

function constructorGetter(value) {
  return Object.defineProperty({}, "constructor", {
    get() {
      return value;
    },
  });
}

attempt("plain-vs-object-getter", () => equal({}, constructorGetter(Object)));
attempt("object-getter-vs-plain", () => equal(constructorGetter(Object), {}));
attempt("null-proto-vs-object-getter", () => {
  const left = Object.create(null);
  return equal(left, constructorGetter(Object));
});

function throwingConstructor() {
  return Object.defineProperty({}, "constructor", {
    get() {
      throw new Error("ctor");
    },
  });
}
attempt("constructor-throws-vs-array", () => equal(throwingConstructor(), []));
attempt("constructor-throws-vs-array-reverse", () => equal([], throwingConstructor()));
attempt("constructor-throws-vs-plain", () => equal(throwingConstructor(), {}));

const NamedMap = class Map {};
const NamedSet = class Set {};
attempt("class-named-like-builtin", () => equal(constructorGetter(NamedMap), constructorGetter(NamedSet)));
attempt("class-named-like-builtin-same", () =>
  equal(constructorGetter(NamedMap), constructorGetter(NamedMap)),
);
attempt("function-named-like-builtin", () =>
  equal(
    constructorGetter(function Map() {}),
    constructorGetter(function Set() {}),
  ),
);
attempt("class-named-like-builtin-data", () => equal({ constructor: NamedMap }, { constructor: NamedMap }));
attempt("class-instances-named-like-builtin", () => equal(new NamedMap(), new NamedMap()));

attempt("array-buffer-constructor-own", () =>
  equal(Object.defineProperty({}, "constructor", { value: ArrayBuffer }), {}),
);
attempt("shared-array-buffer-constructor-own", () =>
  equal(Object.defineProperty({}, "constructor", { value: SharedArrayBuffer }), {}),
);
attempt("array-buffer-constructor-same", () =>
  equal(
    Object.defineProperty({}, "constructor", { value: ArrayBuffer }),
    Object.defineProperty({}, "constructor", { value: ArrayBuffer }),
  ),
);

attempt("own-weakmap", () => equal({ constructor: WeakMap }, { constructor: WeakMap }));
attempt("own-weakset", () => equal({ constructor: WeakSet }, { constructor: WeakSet }));
attempt("own-weakmap-vs-weakset", () => equal({ constructor: WeakMap }, { constructor: WeakSet }));
attempt("own-weakmap-vs-map", () => equal({ constructor: WeakMap }, { constructor: Map }));
attempt("own-map-vs-weakmap", () => equal({ constructor: Map }, { constructor: WeakMap }));
