// A writable callback property typed void can be replaced by a callback that
// answers a value; a read of its result sees what the callback returns.

const satisfied = { cb: ((() => {}) satisfies () => void) };
satisfied.cb = () => true;
console.log(Boolean(satisfied.cb()));

const asserted = { cb: ((() => {})!) };
asserted.cb = () => true;
console.log(Boolean(asserted.cb()));

const computed = { cb: ((() => {}) satisfies () => void) };
const key = "cb";
computed[key] = () => true;
console.log(Boolean(computed.cb()));
