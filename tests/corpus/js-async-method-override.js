// A JavaScript async method overriding an async base method: the override
// chain dispatches through plain slot functions that return each body's
// promise, through static, virtual, and super calls alike.
class Base {
  async execute() {
    return "base-async";
  }
}
class Sub extends Base {
  async execute() {
    return "sub-async";
  }
}
class WithSuper extends Base {
  async execute() {
    const inner = await super.execute();
    return "wrapped-" + inner;
  }
}
async function main() {
  const direct = new Sub();
  console.log(await direct.execute());
  const base = new Base();
  console.log(await base.execute());
  const poly = true ? new Sub() : new Base();
  console.log(await poly.execute());
  for (const item of [new Sub(), new Base()]) console.log(await item.execute());
  const wrapped = new WithSuper();
  console.log(await wrapped.execute());
}
main();
