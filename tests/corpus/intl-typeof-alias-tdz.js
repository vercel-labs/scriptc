// `typeof` through a const alias is a RUN-time read: when the closure runs
// before `const ns = JSON` initializes, Node throws ReferenceError, and
// folding the member to "function" would skip it. After the declaration the
// same closure answers "function", exactly as Node does.
function probe() {
  return typeof ns.parse;
}
try {
  console.log("before", probe());
} catch (e) {
  console.log("caught", e instanceof ReferenceError);
}
const ns = JSON;
console.log("after", probe());
