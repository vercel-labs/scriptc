// A void-typed call's result is read as a value: Node answers what the
// callee returns, and the compiled call must carry it.

const o = {
  /** @type {(req: { path: string }) => void} */
  check: (req) => req.path === "/admin",
};
const { check } = o;
console.log(Boolean(check({ path: "/admin" })));
