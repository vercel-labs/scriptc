const checker = {
  [Symbol.hasInstance](value: any) {
    return value && value.ok === true;
  },
};
console.log({ ok: true } instanceof (checker as any), { ok: false } instanceof (checker as any));
try {
  ({}) instanceof ({ [Symbol.hasInstance]: 42 } as any);
} catch (error: any) {
  console.log(error.name, error.message);
}

function Custom() {}
class Box {}
const box = new Box();
Object.setPrototypeOf(box, Custom.prototype);
const ctor: any = Custom;
console.log((box as any) instanceof ctor, (box as any) instanceof Object);
