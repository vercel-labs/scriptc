/**
 * A writable callback property initialized with a wrapped no-op can be
 * replaced through a computed key or an aliased patch, which the name scan
 * does not see; a boolean read of its answer erases it. Node reads true
 * where type-strip can run.
 */
const satisfied = { cb: ((() => {}) satisfies () => void) };
const key = "cb";
satisfied[key] = () => true;
console.log(Boolean(satisfied.cb()));

const asserted = { cb: ((() => {})!) };
asserted[key] = () => true;
console.log(Boolean(asserted.cb()));

const angled = { cb: (<() => void>(() => {})) };
angled[key] = () => true;
console.log(Boolean(angled.cb()));

const patched = { cb: ((() => {}) satisfies () => void) };
const patch = { cb: () => true };
Object.assign(patched, patch);
console.log(Boolean(patched.cb()));
