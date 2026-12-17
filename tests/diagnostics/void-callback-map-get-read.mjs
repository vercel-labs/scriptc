/**
 * A call through a handler a Map holds answers through the void signature
 * and erases to undefined. Node reads the function's answer, true.
 */
/** @type {Map<string, (req: { path: string }) => void>} */
const handlers = new Map();
handlers.set("check", (req) => req.path === "/admin");
console.log(Boolean(handlers.get("check")({ path: "/admin" })));
