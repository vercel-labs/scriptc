// The same binding assigned inside an immediately invoked function.
class Secret {
  secret = "hunter2";
  get toJSON(): () => { secret: string } {
    return () => ({ secret: "[redacted]" });
  }
}
function run(): void {
  const list = ["a"];
  let replacer: any = list;
  (() => {
    replacer = (_key: string, value: unknown): unknown =>
      value === 1 ? { inner: new Secret() } : value;
  })();
  console.log(JSON.stringify({ a: 1 }, replacer));
}
run();
