// A user class named dyn, obj or dict names its methods the same way the
// compiler's generated helpers do; reflection inside those methods is still a
// user reflection site and must keep the target's prototype table.
class Target {
  greet(): string {
    return "hello";
  }
}
class dyn {
  target(): any {
    return Object.getPrototypeOf(new Target());
  }
}
class obj {
  keys(): any {
    return Object.getPrototypeOf(new Target());
  }
}
class dict {
  inspect(): any {
    return Object.getPrototypeOf(new Target());
  }
}
const d: any = new dyn();
const o: any = new obj();
const c: any = new dict();
console.log(d.target().greet.call(new Target()));
console.log(o.keys().greet.call(new Target()));
console.log(c.inspect().greet.call(new Target()));
