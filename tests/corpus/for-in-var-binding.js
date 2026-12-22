function head(obj) {
  const keys = [];
  for (var k in obj) keys.push(k);
  return keys.join(",") + "|" + k;
}
function predeclared(obj) {
  var p;
  const fs = [];
  for (p in obj) fs.push(() => p);
  return fs.map((f) => f()).join(",") + "|" + p;
}
function declaredLet(obj) {
  let q;
  for (q in obj) {}
  return String(q);
}
const source = { a: 1, b: 2 };
console.log(head(source));
console.log(predeclared(source));
console.log(declaredLet(source));
