class Target {
  greet(): string {
    return "hello";
  }
}
class dyn {
  target(): any {
    const t = new Target();
    return Object.getPrototypeOf(t);
  }
}
const d: any = new dyn();
const proto: any = d.target();
console.log(proto.greet.call(new Target()));
