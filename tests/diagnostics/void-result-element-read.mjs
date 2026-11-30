// A void-typed call's result is read as a value: Node answers what the
// callee returns, and the compiled call must carry it.

/** @type {Array<(req: { path: string }) => void>} */
const fns = [(req) => req.path === "/admin"];
console.log(Boolean(fns[0]({ path: "/admin" })));
