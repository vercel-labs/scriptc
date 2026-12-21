// A replacer bound to a typed array and later assigned a callback inside an
// arrow closure: the binding is not a fixed property list, so the classes the
// callback introduces keep their toJSON hooks.
class Secret {
  secret = "hunter2";
  get toJSON(): () => { secret: string } {
    return () => ({ secret: "[redacted]" });
  }
}
function run(): void {
  const list = ["a"];
  let replacer: any = list;
  const install = () => {
    replacer = (_key: string, value: unknown): unknown =>
      value === 1 ? { inner: new Secret() } : value;
  };
  install();
  console.log(JSON.stringify({ a: 1 }, replacer));
}
run();
