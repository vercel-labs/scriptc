// A trap that calls revoke() must not leave the operation dereferencing the
// proxy's now-cleared target or handler.
let pair: any;
const target: any = { a: 5 };
pair = Proxy.revocable(target, {
  get(t: any, k: any) {
    pair.revoke();
    return Reflect.get(t, k);
  },
});
console.log(pair.proxy.a);

let thrown: any;
thrown = Proxy.revocable({ b: 6 }, {
  get() {
    thrown.revoke();
    throw new Error("boom");
  },
});
try {
  console.log(thrown.proxy.b);
} catch (error: any) {
  console.log(error.message);
}
try {
  console.log(thrown.proxy.b);
} catch (error: any) {
  console.log(error instanceof TypeError, error.message);
}

let setPair: any;
const setTarget: any = { c: 1 };
setPair = Proxy.revocable(setTarget, {
  set(t: any, k: any, v: any) {
    setPair.revoke();
    return Reflect.set(t, k, v);
  },
});
console.log(setPair.proxy.c);
setPair.proxy.c = 9;
console.log(setTarget.c);
