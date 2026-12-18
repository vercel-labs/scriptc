/**
 * A callback parameter typed `(req) => void` answers through the declared
 * void signature, and the native adapter drops whatever the passed function
 * returns. Node reads the truthy answer, so a denylist that rejects on it
 * would let the request through when the read is erased.
 */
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
