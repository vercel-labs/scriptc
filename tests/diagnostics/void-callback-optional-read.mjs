/**
 * An optional call through a void-typed callback answers through the void
 * signature; Node reads the function's answer, true.
 */
/** @type {(req: { path: string }) => void} */
const cb = (req) => req.path === "/admin";
console.log(Boolean(cb?.({ path: "/admin" })));
