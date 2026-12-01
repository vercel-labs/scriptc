// A void-typed call's result is read as a value: Node answers what the
// callee returns, and the compiled call must carry it.

const denied = new Set(["/admin"]);
const isBlocked = (req) => denied.has(req.path);

/**
 * @param {{ path: string }} req
 * @param {(req: { path: string }) => void} check
 */
function guard(req, check) {
  return Boolean(check(req));
}

console.log("admin", guard({ path: "/admin" }, isBlocked));
console.log("home", guard({ path: "/" }, isBlocked));
