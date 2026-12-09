class Base {
  static x = 1;
  static [Symbol.hasInstance](value) {
    return value === 1;
  }
}
class Sub extends Base {
  static y = 2;
}
Object.assign(Sub, { x: 3 });
console.log(Sub.x, Base.x, Sub.y);

class Plain {
  static p = 1;
}
class PlainSub extends Plain {
  static q = 2;
}
Object.assign(PlainSub, { p: 3 });
console.log(PlainSub.p, Plain.p, PlainSub.q);
console.log(PlainSub.hasOwnProperty("p"), Plain.hasOwnProperty("p"));

class Tools {
  static run(...args) {
    return args.join("-");
  }
}
const ToolsAlias = Tools;
Object.assign(ToolsAlias, {});
console.log(Tools.run(...["a", "b"]), ToolsAlias.run(...["c"]));
