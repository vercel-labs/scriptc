/**
 * A conditional whose value is read takes the arm's answer: `if (cond ?
 * isBlocked(req) : false)` branches on what the call answers in Node. That
 * is not a statement discard, so the void-typed call in the arm is refused
 * rather than erased.
 */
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
