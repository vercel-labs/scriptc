// A class constructor's `prototype` is non-writable: assigning to it in
// strict code throws a TypeError when the assignment runs, and leaves the
// class's prototype in place. An ordinary function's prototype stays a
// writable data property.

class C {
  x = 1;
}

let error = null;
try {
  C.prototype = { x: 2 };
} catch (e) {
  error = e;
}
console.log(error instanceof TypeError, error.constructor.name, new C().x);

// The assignment compiles; it throws only if the function ever runs.
function deferred() {
  C.prototype = { x: 3 };
}
console.log("built");

function F() {
  this.a = 1;
}
F.prototype = { ok: true };
console.log(new F().ok);
