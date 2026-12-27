// A parameter default runs in the function's own scope before its body, so
// `arguments` there is the call's arguments object: `arguments.length` counts
// what the call passed. An omitted argument and an explicit `undefined` both
// select the default, but only the explicit one is counted.
function declared(a: number, b: number = arguments.length): number {
  return a * 10 + b;
}

console.log(declared(1), declared(1, undefined), declared(1, 7));

const expression = function (a: number, b: number = arguments.length): string {
  return `${a}:${b}:${arguments.length}`;
};

console.log(expression(2), expression(2, undefined), expression(2, 8));

// A later default sees the count after an earlier one was filled in, and the
// filled-in value is not an argument the call passed.
function chained(a: string = "a", b: number = arguments.length): string {
  return `${a}/${b}`;
}

console.log(chained(), chained(undefined), chained("x", undefined), chained("x", 5));
