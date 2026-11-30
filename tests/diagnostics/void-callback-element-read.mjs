/**
 * A call through an element access of a void-typed callback array answers
 * through the void signature and erases to undefined. Node reads the
 * function's answer, true.
 */
/** @type {Array<(req: { path: string }) => void>} */
const fns = [(req) => req.path === "/admin"];
console.log(Boolean(fns[0]({ path: "/admin" })));
