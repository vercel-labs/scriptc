// A void-typed call's result is read as a value: Node answers what the callee
// returns, so a guard that rejects on the answer must see it.

const denied = new Set(["/admin"]);
const isBlocked = (req) => denied.has(req.path);

/**
 * @param {{ path: string }} req
 * @param {(req: { path: string }) => void} check
 */
function guard(req, check) {
  return Boolean(check(req));
}

/**
 * @param {() => void} cb
 */
function show(cb) {
  console.log("call", cb());
}

for (const path of ["/admin", "/", "/login"]) {
  console.log(path, guard({ path }, isBlocked));
}
show(() => 42);
show(() => {});

/** @type {(x: number) => void} */
const even = (x) => x % 2 === 0;
console.log(Boolean(even?.(2)), Boolean(even?.(3)));
