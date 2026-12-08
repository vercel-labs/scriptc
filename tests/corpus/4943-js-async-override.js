// JavaScript async methods in an override family: virtual dispatch reaches
// the subclass's async body, and a super call from it awaits the base's
// implementation. The family spans three classes, all async.
class Base {
  async load() {
    return "base";
  }
}
class Child extends Base {
  async load() {
    return "child:" + (await super.load());
  }
}
class Grandchild extends Child {
  async load() {
    return "grandchild:" + (await super.load());
  }
}
const child = new Child();
child.load().then((value) => console.log(value));
new Grandchild().load().then((value) => console.log(value));

// Calling through the base's static type still dispatches virtually.
/** @param {Base} value */
function viaBase(value) {
  return value.load();
}
async function main() {
  console.log(await viaBase(new Child()));
  console.log(await viaBase(new Grandchild()));
}
void main();
