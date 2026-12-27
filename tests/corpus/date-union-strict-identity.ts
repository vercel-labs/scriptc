// `===`/`!==` and Object.is across distinct unions with Date arms compare
// Date values by reference identity, including unions that also hold related
// class arms.
const d1 = new Date(1000);
const d2 = new Date(1000);

function checkDate(a: Date | string, b: Date | number, c: Date | number): void {
  console.log(a === b, a !== b, a === c, Object.is(a, b), Object.is(a, c));
}
checkDate(d1, d1, d2);
checkDate(d2, d1, d2);
checkDate("x", d1, d2);

class Base {
  n = 1;
}
class Child extends Base {
  m = 2;
}

function checkClasses(x: Base | Child | Date, y: Child | Date, z: Child | Date): void {
  console.log(x === y, x !== y, x === z, Object.is(x, y), Object.is(x, z));
}
const child = new Child();
checkClasses(child, child, new Child());
checkClasses(d1, child, d1);
checkClasses(new Base(), child, d1);
