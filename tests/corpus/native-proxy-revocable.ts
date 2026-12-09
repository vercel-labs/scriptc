// Proxy.revocable: revoking clears the target and handler; every later
// operation on the proxy throws, while typeof keeps the target's callability.
const target: any = { a: 1 };
const { proxy, revoke } = Proxy.revocable(target, {
  get(t: any, p: any) {
    return Reflect.get(t, p);
  },
});
console.log(proxy.a, typeof revoke, Array.isArray(proxy));
revoke();
console.log(typeof proxy);
try {
  console.log(proxy.a);
} catch (error: any) {
  console.log(error instanceof TypeError, error.message);
}
// Revoking twice is allowed and changes nothing.
revoke();
console.log("revoked twice");

// A function target stays callable-looking after revocation.
const pair: any = Proxy.revocable(() => 1, {});
console.log(typeof pair.proxy);
pair.revoke();
console.log(typeof pair.proxy);
try {
  pair.proxy();
} catch (error: any) {
  console.log(error instanceof TypeError, error.message);
}

