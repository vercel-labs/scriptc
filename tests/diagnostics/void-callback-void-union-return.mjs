/**
 * A wrapper whose declared return type is a union carrying void returns what
 * a void-typed callback parameter answers. Node reads the predicate's true and
 * denies; the void adapter drops it, so every union shape stays refused until
 * the value carrier lands. Node answers: v-false and v-param deny true with
 * the predicate returning true; v-true denies true; the method wrapper denies
 * true; the async wrapper resolves true.
 *
 * Not covered here, unchanged and pre-existing: a union return of a DIRECT
 * call to a void-declared function compiles and fails loudly at run time
 * ("expected number | undefined at $, got boolean") where Node prints the
 * value. The refusal in this file covers the callback-parameter shape, where
 * the erased answer would otherwise read as a silent denial bypass.
 */
const denied = new Set(["/admin"]);
const isBlocked = (req) => denied.has(req.path);

/**
 * @param {(req: { path: string }) => void} check
 * @param {{ path: string }} req
 * @returns {boolean | void}
 */
function guardFalseBranch(check, req) {
  const flag = false;
  if (flag) return false;
  return check(req);
}

/**
 * @param {(req: { path: string }) => void} check
 * @param {{ path: string }} req
 * @returns {boolean | void}
 */
function guardTrueElsewhere(check, req) {
  if (denied.has(req.path)) return true;
  return check(req);
}

/**
 * @param {(req: { path: string }) => void} check
 * @param {{ path: string }} req
 * @param {boolean} flag
 * @returns {boolean | void}
 */
function guardParam(check, req, flag) {
  if (flag) return false;
  return check(req);
}

class GuardMethod {
  /**
   * @param {(req: { path: string }) => void} check
   * @param {{ path: string }} req
   * @returns {boolean | void}
   */
  run(check, req) {
    if (denied.has(req.path)) return true;
    return check(req);
  }
}

/**
 * @param {(req: { path: string }) => void} check
 * @param {{ path: string }} req
 * @returns {Promise<boolean | void>}
 */
async function guardAsync(check, req) {
  if (denied.has(req.path)) return true;
  return check(req);
}

console.log("v-false", Boolean(guardFalseBranch(isBlocked, { path: "/admin" })));
console.log("v-true", Boolean(guardTrueElsewhere(isBlocked, { path: "/admin" })));
console.log("v-param", Boolean(guardParam(isBlocked, { path: "/admin" }, false)));
console.log("v-method", Boolean(new GuardMethod().run(isBlocked, { path: "/admin" })));
guardAsync(isBlocked, { path: "/admin" }).then((v) => console.log("async", Boolean(v)));
