interface Mapper {
  wrap<T>(x: T): { v: T };
}
class BoxMapper implements Mapper {
  wrap<T>(x: T): { v: T } {
    return { v: x };
  }
}
function run(m: Mapper) {
  return m.wrap(42).v;
}
console.log(run(new BoxMapper()));

type Util = { id<T>(x: T): T };
const util: Util = {
  id<T>(x: T) {
    return x;
  },
};
function callUtil(x: Util) {
  return x.id("hi");
}
console.log(callUtil(util));
