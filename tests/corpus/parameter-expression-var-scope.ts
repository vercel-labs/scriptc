// A body `var` that redeclares a parameter of a function whose parameter
// list has expressions is a separate binding: it starts with the
// parameter's value, and closures created in the parameter list keep
// reading and writing the parameter.

function declared(a = 1, getA = () => a) {
  var a = 2;
  return `${a},${getA()}`;
}
console.log(declared(), declared(10));

const expression = function (a = 1, getA = () => a) {
  var a = 2;
  return `${a},${getA()}`;
};
console.log(expression(), expression(10));

const arrow = (a = 1, getA = () => a) => {
  var a = 2;
  return `${a},${getA()}`;
};
console.log(arrow(), arrow(10));

// `var a;` without an initializer keeps the parameter's value.
function uninitialized(a = 1, getA = () => a) {
  var a: number;
  const before = a;
  a = 5;
  return `${before},${a},${getA()}`;
}
console.log(uninitialized(), uninitialized(7));

// A closure in the parameter list writes the parameter, not the body var.
function setter(a = 1, set = (v: number) => (a = v), get = () => a) {
  var a = 2;
  set(30);
  return `${a},${get()}`;
}
console.log(setter(), setter(4));

// A destructured parameter shadowed by a body var.
function pattern({ a }: { a: number } = { a: 1 }, getA = () => a) {
  var a = a * 100;
  return `${a},${getA()}`;
}
console.log(pattern(), pattern({ a: 3 }));

// No closure in the parameter list: the var and the parameter are one
// binding either way.
function plain(a = 1, b = a + 1) {
  var a = a + b;
  return `${a},${b}`;
}
console.log(plain(), plain(10), plain(10, 1));
