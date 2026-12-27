// A replacer callback may hand the serializer class instances the original
// value never mentions: the instance it introduces, and anything nested in
// its answer, keeps its toJSON hook.
class Secret {
  name: string;
  constructor(name: string) {
    this.name = name;
  }
  get toJSON(): () => { name: string } {
    return () => ({ name: "redacted" });
  }
}

const replacer = (key: string, value: unknown): unknown => {
  if (key === "a") return { inner: new Secret("hunter2") };
  return value;
};

console.log(JSON.stringify({ a: 1 }, replacer));
