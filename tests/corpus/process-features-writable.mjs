const features = process.features;
const say = (label, ...values) => console.log(label, ...values);

say(
  "shape",
  Object.isFrozen(features),
  Object.isSealed(features),
  Object.isExtensible(features),
);
say("prototype", Object.getPrototypeOf(features) === Object.prototype);

const tls = features.tls;
features.tls = !tls;
say("write", process.features.tls === !tls, features.tls === !tls);
features.tls = tls;
say("restore", process.features.tls === tls, typeof tls);

const descriptors = Object.getOwnPropertyNames(features).map((name) => {
  const descriptor = Object.getOwnPropertyDescriptor(features, name);
  if (descriptor === undefined) return `${name}:absent`;
  return typeof descriptor.get === "function"
    ? `${name}:get:${descriptor.set === undefined}:${descriptor.enumerable}:${descriptor.configurable}`
    : `${name}:data:${descriptor.writable}:${descriptor.enumerable}:${descriptor.configurable}`;
});
say("descriptors", descriptors.join(" "));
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

features.added = true;
features["computed"] = "strip";
say("added", features.added, features.computed, Object.keys(features).join(","));

say(
  "delete-added",
  Reflect.deleteProperty(features, "added"),
  Reflect.deleteProperty(features, "computed"),
  "added" in features,
  Object.keys(features).join(","),
);
say("delete-flag", Reflect.deleteProperty(features, "debug"), "debug" in features, features.debug);

Object.assign(features, { ipv6: false });
say("assign", process.features.ipv6, Object.isFrozen(features));
features.ipv6 = true;
features.debug = false;
say("final", features.ipv6, features.debug, Object.keys(features).length);
