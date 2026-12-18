// A Proxy with no set trap uses OrdinarySet on its target, with the Proxy as
// the receiver. Strict mode turns every refusal into Node's exact TypeError:
// the receiver's own descriptor, a read-only target and a getter-only target
// each have their own wording, while a target accessor with a setter runs.
function report(name, run) {
  try {
    run();
    console.log(name, "ok");
  } catch (error) {
    console.log(name, error.name, JSON.stringify(error.message));
  }
}

report("frozen-write", () => {
  const proxy = new Proxy(Object.freeze({ x: 1 }), {});
  proxy.x = 2;
});

report("getter-only", () => {
  const proxy = new Proxy(
    {
      get x() {
        return 1;
      },
    },
    {},
  );
  proxy.x = 2;
});

report("receiver-nonwritable", () => {
  const target = { open: 1 };
  const proxy = new Proxy(target, {
    getOwnPropertyDescriptor(t, key) {
      if (key === "open") {
        return { value: 1, writable: false, enumerable: true, configurable: true };
      }
      return Reflect.getOwnPropertyDescriptor(t, key);
    },
  });
  proxy.open = 2;
});

report("receiver-accessor", () => {
  const target = { x: 1 };
  const proxy = new Proxy(target, {
    getOwnPropertyDescriptor(t, key) {
      if (key === "x") {
        return {
          get() {
            return 1;
          },
          set(value) {
            console.log("receiver setter ran", value);
          },
          enumerable: true,
          configurable: true,
        };
      }
      return Reflect.getOwnPropertyDescriptor(t, key);
    },
  });
  proxy.x = 5;
});

report("target-accessor-setter", () => {
  const store = { value: 1 };
  const target = {
    get x() {
      return store.value;
    },
    set x(value) {
      store.value = value;
    },
  };
  const proxy = new Proxy(target, {});
  proxy.x = 7;
  console.log("value", store.value, target.x);
});
