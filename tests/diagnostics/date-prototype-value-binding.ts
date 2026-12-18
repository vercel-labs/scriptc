// A typed Date.prototype read is the base of member reads, not a value: the
// checker types the read as Date, so binding it, comparing it, typeof,
// Object.prototype.toString.call and passing it on would convert the
// prototype object to a Date and trap at run time. Every value use keeps a
// named refusal; Date.prototype.getTime is a member read and still lowers.
const p = Date.prototype;
const q = Date.prototype;
console.log(p === q);
console.log(typeof Date.prototype);
console.log(Object.prototype.toString.call(Date.prototype));
function kindOf(value: unknown): string {
  return typeof value;
}
console.log(kindOf(Date.prototype));
console.log(Date.prototype.getTime);
