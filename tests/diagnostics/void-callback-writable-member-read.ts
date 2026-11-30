/**
 * A writable callback property initialized with a wrapped no-op can be
 * replaced by a value-returning callback, which answers through the void
 * signature; the read erases that answer. Node reads true where type-strip
 * can run (the angle-bracket form has no Node oracle).
 */
const satisfied = { cb: ((() => {}) satisfies () => void) };
satisfied.cb = () => true;
console.log(Boolean(satisfied.cb()));

const asserted = { cb: ((() => {})!) };
asserted.cb = () => true;
console.log(Boolean(asserted.cb()));

const angled = { cb: (<() => void>(() => {})) };
angled.cb = () => true;
console.log(Boolean(angled.cb()));
