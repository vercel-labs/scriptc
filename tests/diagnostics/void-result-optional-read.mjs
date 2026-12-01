// A void-typed call's result is read as a value: Node answers what the
// callee returns, and the compiled call must carry it.

/** @type {(req: { path: string }) => void} */
const cb = (req) => req.path === "/admin";
console.log(Boolean(cb?.({ path: "/admin" })));
