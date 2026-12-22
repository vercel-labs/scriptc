class Alpha {
  greet(): string {
    return "alpha";
  }
}
class Beta {
  other(): string {
    return "beta";
  }
}
const a = new Alpha();
const b: any = new Beta();
const proto: any = Object.getPrototypeOf(a);
console.log(proto.greet.call(a), b.other());
