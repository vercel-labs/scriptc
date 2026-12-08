// Repeated `var` declarations of one module name are one binding: a
// hoisted function sees the value the latest declaration stored, and the
// binding keeps one type across both declarations.
var a = 1;
function read(): number {
  return a + 1;
}
console.log(read());
var a = 2;
console.log(read(), a);
