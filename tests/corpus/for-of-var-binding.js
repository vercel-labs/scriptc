function head(arr) {
  const fs = [];
  for (var x of arr) fs.push(() => x);
  return fs.map((f) => f()).join(",") + "|" + x;
}
function predeclared(arr) {
  var y;
  const fs = [];
  for (y of arr) fs.push(() => y);
  return fs.map((f) => f()).join(",") + "|" + y;
}
function declaredLet(arr) {
  let z;
  const fs = [];
  for (z of arr) fs.push(() => z);
  return fs.map((f) => f()).join(",") + "|" + z;
}
function hoisted(arr) {
  const before = v;
  for (var v of arr) {}
  return String(before) + "|" + v;
}
function redeclared() {
  var w = "init";
  for (var w of ["r1", "r2"]) {}
  return w;
}
function aliased(list) {
  var a = list;
  const out = [];
  for (a of a) out.push(a);
  return out.join(",");
}
console.log(head(["a", "b"]));
console.log(predeclared([1, 2]));
console.log(declaredLet(["l1", "l2"]));
console.log(hoisted([3, 4]));
console.log(redeclared());
console.log(aliased([5, 6]));
