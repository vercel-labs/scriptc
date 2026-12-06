// A JavaScript override chain that mixes sync and async methods: the family
// shares one checked-dynamic slot, so each call dispatches on the receiver's
// class and answers whatever that body produces — a promise for the async
// members, the plain value for the sync one.
class Base {
  execute() {
    return "base-sync";
  }
}
class AsyncSub extends Base {
  async execute() {
    return "async-sub";
  }
}
class SyncSub extends Base {
  execute() {
    return "sync-sub";
  }
}
class VoidBase {
  execute() {}
}
class AsyncVoidSub extends VoidBase {
  async execute() {}
}
async function main() {
  const asyncInst = new AsyncSub();
  const asyncResult = asyncInst.execute();
  console.log(asyncResult instanceof Promise, await asyncResult);
  const syncInst = new SyncSub();
  const syncResult = syncInst.execute();
  console.log(syncResult instanceof Promise, syncResult);
  const base = new Base();
  console.log(base.execute());
  const poly = true ? new AsyncSub() : new Base();
  console.log(await poly.execute());
  const polySync = true ? new SyncSub() : new Base();
  console.log(polySync.execute());
  const asyncVoidResult = new AsyncVoidSub().execute();
  console.log(asyncVoidResult instanceof Promise);
  await asyncVoidResult;
  console.log("async-void-settled");
  const polyVoid = true ? new AsyncVoidSub() : new VoidBase();
  console.log(polyVoid.execute() instanceof Promise);
}
main();
