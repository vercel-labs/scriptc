// A void-typed call's result is read as a value: Node answers what the
// callee returns, and the compiled call must carry it.

const o = {
  /** @type {(req: { path: string }) => void} */
  cb: (req) => req.path === "/admin",
};
console.log(Boolean(o.cb({ path: "/admin" })));
