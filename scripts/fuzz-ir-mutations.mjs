/* Container and primitive traversal for the external-IR fuzzer.
 *
 * containers() walks objects and arrays; primitives are values, so they
 * have no container entry of their own. The string and number mutators
 * therefore find a primitive through its parent container and replace the
 * field there. Keeping this here lets the fuzzer and its test share the
 * same traversal. */

/** Every object and array inside `root`, with its parent and the key that
 * holds it. */
export function containers(root) {
  const out = [];
  const pending = [{ value: root, parent: null, key: null }];
  while (pending.length > 0) {
    const entry = pending.pop();
    const value = entry.value;
    if (value === null || typeof value !== "object") continue;
    out.push(entry);
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++)
        pending.push({ value: value[index], parent: value, key: index });
    } else {
      for (const key of Object.keys(value)) pending.push({ value: value[key], parent: value, key });
    }
  }
  return out;
}

/** Every primitive of `type` ("string" or "number") reachable from a
 * container, with the parent and key to mutate it through. */
export function primitiveEntries(root, type) {
  const out = [];
  for (const entry of containers(root)) {
    const value = entry.value;
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++)
        if (typeof value[index] === type)
          out.push({ value: value[index], parent: value, key: index });
    } else {
      for (const key of Object.keys(value))
        if (typeof value[key] === type) out.push({ value: value[key], parent: value, key });
    }
  }
  return out;
}

/** Replace one string primitive through its parent container. */
export function mutateString(module, random) {
  const entries = primitiveEntries(module, "string");
  if (entries.length === 0) return false;
  const entry = entries[Math.floor(random() * entries.length)];
  // Every choice differs from the current value, so the iteration cannot
  // replay the seed even for an empty field.
  const choices = ["", "unknown", entry.value.slice(0, -1), `${entry.value}x`].filter(
    (candidate) => candidate !== entry.value,
  );
  entry.parent[entry.key] = choices[Math.floor(random() * choices.length)];
  return true;
}

/** Replace one number primitive through its parent container. */
export function mutateNumber(module, random) {
  const entries = primitiveEntries(module, "number");
  if (entries.length === 0) return false;
  const entry = entries[Math.floor(random() * entries.length)];
  const choices = [0, 1, -1, 2 ** 53, 1.5, -0].filter(
    (candidate) => !Object.is(candidate, entry.value),
  );
  entry.parent[entry.key] = choices[Math.floor(random() * choices.length)];
  return true;
}
