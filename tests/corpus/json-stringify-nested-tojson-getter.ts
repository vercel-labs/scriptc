// A getter that JSON.stringify reads may answer a class instance; that
// nested instance's toJSON hook is demanded transitively, including through
// the function a toJSON getter answers.
class Inner {
  secret = "hunter2";
  get toJSON() {
    return () => ({ secret: "[redacted]" });
  }
}
class Outer {
  get inner(): Inner {
    return new Inner();
  }
}
class Wrapper {
  get toJSON() {
    return () => ({ nested: new Inner() });
  }
}
console.log(JSON.stringify(new Outer(), ["inner", "secret"]));
console.log(JSON.stringify(new Wrapper()));
