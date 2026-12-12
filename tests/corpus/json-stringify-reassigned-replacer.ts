// A replacer bound to a typed array and later assigned a function: the
// initializer says nothing about the value the call passes, so the classes
// the callback introduces keep their toJSON hooks.
class Secret {
  secret = "hunter2";
  get toJSON(): () => { secret: string } {
    return () => ({ secret: "[redacted]" });
  }
}
function run(): void {
  const list = ["a"];
  let replacer: any = list;
  replacer = (_key: string, value: unknown): unknown =>
    value === 1 ? { inner: new Secret() } : value;
  console.log(JSON.stringify({ a: 1 }, replacer));
}
run();
