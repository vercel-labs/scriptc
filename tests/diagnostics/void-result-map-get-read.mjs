// A void-typed call's result is read as a value: Node answers what the
// callee returns, and the compiled call must carry it.

/** @type {Map<string, (req: { path: string }) => void>} */
const handlers = new Map();
handlers.set("check", (req) => req.path === "/admin");
console.log(Boolean(handlers.get("check")({ path: "/admin" })));
