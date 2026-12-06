// @ts-nocheck
// The same repeated `var` shape in a file whose declarations are not
// checked: one binding, one type, visible to the hoisted function.
var a = 1;
function read() {
  return a + 1;
}
console.log(read());
var a = 2;
console.log(read(), a);
