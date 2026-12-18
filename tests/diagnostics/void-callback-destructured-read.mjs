/**
 * A destructured binding of a void-typed callback answers through the
 * declared void signature, and the read erases to undefined. Node reads the
 * function's answer, true.
 */
const o = {
  /** @type {(req: { path: string }) => void} */
  check: (req) => req.path === "/admin",
};
const { check } = o;
console.log(Boolean(check({ path: "/admin" })));
