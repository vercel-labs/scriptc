const boxed = Object(1n);
console.log(Object.prototype.toString.call(boxed));
console.log(boxed.valueOf());
const detached = Object(2n);
Object.setPrototypeOf(detached, null);
console.log(Object.prototype.toString.call(detached));
const replaced = Object(3n);
Object.setPrototypeOf(replaced, {});
console.log(Object.prototype.toString.call(replaced));
