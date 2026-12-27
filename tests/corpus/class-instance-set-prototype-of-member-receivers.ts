// Object.setPrototypeOf on a class instance reached through a receiver that
// is not a name: a property read, an element read, and a call's result. The
// read follows the prototype the instance was given, as in Node, and the
// receiver is evaluated once per read.

class A {
  get label(): string {
    return "label-A";
  }
  describe(): string {
    return "describe-A";
  }
}

const a = new A();
const kept = new A();
const holder = { a, kept };
const arr: A[] = [a, kept];
let calls = 0;
function getA(): A {
  calls++;
  return a;
}
function getKept(): A {
  calls++;
  return kept;
}

console.log(holder.a.label, arr[0]!.label, getA().label, calls);

Object.setPrototypeOf(a, {
  get label() {
    return "label-B";
  },
  describe() {
    return "describe-B";
  },
});

calls = 0;
console.log(holder.a.label, arr[0]!.label, (holder).a.label);
console.log(getA().label, calls);
console.log(getKept().label, calls);
console.log(holder.kept.label, arr[1]!.label);
console.log(holder.a.describe(), arr[0]!.describe(), getA().describe(), calls);
console.log("label" in holder.a, "describe" in arr[0]!, "label" in getA(), calls);

// Each loop iteration reads through a fresh call.
calls = 0;
const labels: string[] = [];
for (let i = 0; i < 3; i++) labels.push(i % 2 === 0 ? getA().label : getKept().label);
console.log(labels.join(","), calls);
