// A void-typed call's result is read as a value: Node answers what the
// callee returns, and the compiled call must carry it.

/** @type {(req: { path: string }) => void} */
const isBlocked = (req) => {
  return req.path === "/admin";
};

function check(req) {
  return req.path === "/admin" ? isBlocked(req) : false;
}

async function main() {
  if (await check({ path: "/admin" })) {
    console.log("blocked");
  } else {
    console.log("allowed");
  }
}

main();
