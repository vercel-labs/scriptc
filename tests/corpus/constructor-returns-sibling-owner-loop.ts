// A leaf wrapper returns a sibling instance with its own reference fields;
// the owning class's teardown must release through the instance's real
// class, or the sibling's extra field leaks on every drop.
class Base {
  ref: { value: number } | null;
  constructor(ref: { value: number } | null) {
    this.ref = ref;
  }
}

class Wrapper extends Base {
  constructor(instance: Base) {
    super(null);
    return instance;
  }
}

class Sibling extends Base {
  extra: { value: number } | null;
  constructor(value: number) {
    super({ value });
    this.extra = { value: value + 1 };
  }
}

class Owner {
  wrapped: Wrapper;
  constructor(wrapped: Wrapper) {
    this.wrapped = wrapped;
  }
}

let sum = 0;
for (let i = 0; i < 5000; i++) {
  const sibling = new Sibling(i);
  const owner = new Owner(new Wrapper(sibling));
  sum += owner.wrapped.ref!.value;
}
console.log(sum);
