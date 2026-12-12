// The same binding assigned inside a nested function declaration.
class Secret {
  secret = "hunter2";
  get toJSON(): () => { secret: string } {
    return () => ({ secret: "[redacted]" });
  }
}
function run(): void {
  const list = ["a"];
  let replacer: any = list;
  function install(): void {
    replacer = (_key: string, value: unknown): unknown =>
      value === 1 ? { inner: new Secret() } : value;
  }
  install();
  console.log(JSON.stringify({ a: 1 }, replacer));
}
run();
