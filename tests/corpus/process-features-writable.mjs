// process.features is Node's own object: nine writable flags, four flags
// that answer through getters, and keys a program may add, change and
// delete. `native` tells the two worlds apart, so every line prints the
// same text under Node and as a compiled binary.
const native = process.versions.v8 === undefined;
const features = process.features;
const say = (label, ...values) => console.log(label, ...values);

say(
  "shape",
  Object.isFrozen(features),
  Object.isSealed(features),
  Object.isExtensible(features),
);
say("identity", features === process.features, Object.getPrototypeOf(features) === Object.prototype);
say("keys", Object.keys(features).join(","));

// A flag write is visible through the spelled member and through the held
// object, because both read the one object rather than a constant.
const tls = features.tls;
features.tls = !tls;
say("write", process.features.tls === !tls, features.tls === !tls);
features.tls = tls;
say("restore", process.features.tls === tls, typeof tls);

// Nine flags are writable, enumerable, configurable data properties; the
// other four are enumerable, configurable accessors with a getter only.
const descriptors = Object.getOwnPropertyNames(features).map((name) => {
  const descriptor = Object.getOwnPropertyDescriptor(features, name);
  if (descriptor === undefined) return `${name}:absent`;
  return typeof descriptor.get === "function"
    ? `${name}:get:${descriptor.set === undefined}:${descriptor.enumerable}:${descriptor.configurable}`
    : `${name}:data:${descriptor.writable}:${descriptor.enumerable}:${descriptor.configurable}`;
});
say("descriptors", descriptors.join(" "));
// Node names the first three getters after their property; `typescript`'s is
// the anonymous `get`, and the four are one stable function each.
const getterNames = Object.getOwnPropertyNames(features)
  .map((name) => Object.getOwnPropertyDescriptor(features, name))
  .filter((descriptor) => descriptor !== undefined && typeof descriptor.get === "function")
  .map((descriptor) => descriptor.get.name);
say("getter-names", getterNames.join(","));
say(
  "getter-identity",
  getterNames.length,
  Object.getOwnPropertyDescriptor(features, "quic").get ===
    Object.getOwnPropertyDescriptor(features, "quic").get,
);

// A write to a getter-backed flag throws in strict mode and leaves the value.
for (const name of ["cached_builtins", "require_module", "quic", "typescript"]) {
  const before = features[name];
  let outcome = "no-throw";
  try {
    features[name] = before === true ? false : true;
  } catch (error) {
    outcome = error.constructor.name;
  }
  say("getter-write", name, outcome, features[name] === before);
}

// A program adds keys of its own after Node's, and reads them back.
features.added = true;
features["computed"] = "strip";
say("added", features.added, features.computed, Object.keys(features).join(","));

// Configurable keys are deletable, whether a program added them or not.
say(
  "delete-added",
  Reflect.deleteProperty(features, "added"),
  Reflect.deleteProperty(features, "computed"),
  "added" in features,
  Object.keys(features).join(","),
);
say("delete-flag", Reflect.deleteProperty(features, "debug"), "debug" in features, features.debug);

// Object.assign and the spelled read agree: one mutable object.
Object.assign(features, { ipv6: false });
say("assign", process.features.ipv6, Object.isFrozen(features));
features.ipv6 = true;
features.debug = false;
say("final", features.ipv6, features.debug, Object.keys(features).length);
