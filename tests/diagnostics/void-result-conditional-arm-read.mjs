// A void-typed call's result is read as a value: Node answers what the
// callee returns, and the compiled call must carry it.

/** @type {(req: { path: string }) => void} */
const isBlocked = (req) => {
  return req.path === "/admin";
};

const cond = true;

if (cond ? isBlocked({ path: "/admin" }) : false) {
  console.log("blocked");
} else {
  console.log("allowed");
}

const castBlocked = /** @type {(req: { path: string }) => void} */ ((req) => {
  return req.path === "/admin";
});
if (cond ? castBlocked({ path: "/admin" }) : false) {
  console.log("cast blocked");
} else {
  console.log("cast allowed");
}
