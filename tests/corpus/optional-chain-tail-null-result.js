// A present optional callee is not an absent one: when it answers null, a
// non-optional member access on its result throws Node's TypeError. Only a
// nullish callee short-circuits the whole chain to undefined.
class PresentNull {
  /** @type {(() => (Date | null)) | undefined} */
  getDate = () => null;
}
class Absent {
  /** @type {(() => (Date | null)) | undefined} */
  getDate = undefined;
}
class PresentDate {
  /** @type {(() => (Date | null)) | undefined} */
  getDate = () => new Date(1500);
}

try {
  console.log(new PresentNull().getDate?.().getTime());
} catch (error) {
  console.log("throws", error.name);
}

// An absent callee short-circuits the tail: the member read, the call and
// its arguments never run.
let calls = 0;
const bump = () => {
  calls++;
  return 0;
};
console.log(new Absent().getDate?.().setTime(bump()), calls);

console.log(new PresentDate().getDate?.().getTime());
console.log(new PresentDate().getDate?.()?.getTime());
console.log(new PresentDate().getDate?.().setTime(bump()), calls);

// An explicit optional step on the result still treats a null answer as
// absent, and a required member on the same answer throws.
console.log(new PresentNull().getDate?.()?.getTime());
try {
  console.log(new PresentNull().getDate?.().getTime());
} catch (error) {
  console.log("throws", error.name);
}
