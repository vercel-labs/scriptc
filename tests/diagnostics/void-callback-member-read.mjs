/**
 * A property holding a void-typed callback drops the answer the function
 * returns; Node reads it, true.
 */
const o = {
  /** @type {(req: { path: string }) => void} */
  cb: (req) => req.path === "/admin",
};
console.log(Boolean(o.cb({ path: "/admin" })));
