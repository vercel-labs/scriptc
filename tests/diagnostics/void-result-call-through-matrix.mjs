// Every call-through shape for a void-typed producer that answers 42. Each
// shape has its own producer, used only there, so nothing but the shape under
// test can box it. Every line must match Node; shapes that cannot be carried
// are refused at compile time in the companion diagnostics fixture.

function verdict(name, value) {
  console.log(name, value ? "denied" : "allowed");
}

// 1. bare dynamic parameter (sync)
{
  /** @type {() => void} */
  const producer = () => 42;
  function guard(check) {
    return check({ path: "/admin" });
  }
  verdict("bare", guard(producer));
}
// 2. bare dynamic parameter (async)
{
  /** @type {() => void} */
  const producer = async () => 42;
  function guard(check) {
    return check({ path: "/admin" });
  }
  guard(producer).then((v) => verdict("async-bare", v));
}
// 3-5. function-prototype call forms
{
  /** @type {() => void} */
  const producer = () => 42;
  verdict("call", producer.call(null));
  verdict("apply", producer.apply(null));
  verdict("bind", producer.bind(null)());
}
// 6. reflective apply
{
  /** @type {() => void} */
  const producer = () => 42;
  verdict("reflect", Reflect.apply(producer, null, []));
}
// 7. wrapper
{
  /** @type {() => void} */
  const producer = () => 42;
  function through(fn) {
    return fn();
  }
  verdict("wrapper", through(producer));
}
// 8. getter-returned function
{
  const box = {
    get value() {
      /** @type {() => void} */
      const producer = () => 42;
      return producer;
    },
  };
  function guard(check) {
    return check({ path: "/admin" });
  }
  verdict("getter", guard(box.value));
}
// 9. object member
{
  const box = {
    /** @type {() => void} */
    value: () => 42,
  };
  function guard(check) {
    return check({ path: "/admin" });
  }
  verdict("member", guard(box.value));
}
// 10. optional call
{
  /** @type {() => void} */
  const producer = () => 42;
  verdict("optional", producer?.());
}
// 11. async wrapper awaits the call-through
{
  /** @type {() => void} */
  const producer = () => 42;
  async function through(fn) {
    return await fn();
  }
  through(producer).then((v) => verdict("async-wrapper", v));
}
// 12. a callback stored by native code and invoked later
{
  /** @type {() => void} */
  const producer = () => 42;
  function later(cb) {
    setTimeout(() => verdict("stored", cb()), 0);
  }
  later(producer);
}
// 13. a function stored in a record and called through dynamic indexing
{
  /** @type {() => void} */
  const producer = () => 42;
  const box = { value: producer };
  function run(target, key) {
    return target[key]();
  }
  verdict("indexed", run(box, "value"));
}
// 14. annotated parameter slot
{
  const producer = () => 42;
  /** @param {() => void} check */
  function guard(check) {
    return check({ path: "/admin" });
  }
  verdict("annotated", guard(producer));
}
// 15. Number converter
{
  /** @type {() => void} */
  const producer = () => 42;
  console.log("number", Number(producer()) === 42 ? "denied" : "allowed");
}
