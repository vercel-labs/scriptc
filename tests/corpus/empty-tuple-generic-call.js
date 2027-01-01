// A generic call with an empty tuple argument inside a call the escape
// analysis queries: it must compile and run (the checker panic that an
// unguarded escape query caused is an upstream typescript-go bug).
function outer(b) {
  return b();
}
const f = Boolean.prototype.valueOf;
console.log(outer(() => f.apply(true, [])));
Promise.allSettled([]).then((results) => console.log("allSettled", JSON.stringify(results)));
