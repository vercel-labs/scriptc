// A void-typed call's result is read as a value: Node answers what the
// callee returns, and the compiled call must carry it.

const denied = new Set(["/admin"]);
const isBlocked = (req) => denied.has(req.path);

/**
 * @param {{ path: string }} req
 * @param {(req: { path: string }) => void} check
 */
function guard(req, check) {
  /** @type {any} */
  const value = check(req);
  /** @type {unknown} */
  const seen = check(req);
  console.log(value ? "blocked" : "allowed", seen);
}

/**
 * @param {{ path: string }} req
 * @param {(req: { path: string }) => void} check
 */
function guardAssigned(req, check) {
  /** @type {any} */
  let value;
  value = check(req);
  console.log(value ? "blocked" : "allowed");
}

guard({ path: "/admin" }, isBlocked);
guardAssigned({ path: "/admin" }, isBlocked);
