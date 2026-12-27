// A trap may revoke the Proxy it is running for. The operation keeps the
// target and handler it started with, finishes, and reports the answers Node
// reports: the trap's own result where it has one, and the operation's
// invariant check where the revoked target is needed again.
const holder: any = {};

// The getPrototypeOf trap revokes its own proxy and still answers.
holder.first = Proxy.revocable(Object.preventExtensions({}), {
  getPrototypeOf(): any {
    holder.first.revoke();
    return Object.prototype;
  },
});
console.log("prototype", Object.getPrototypeOf(holder.first.proxy) === Object.prototype);
console.log("revoked after", (() => {
  try {
    return String(Object.getPrototypeOf(holder.first.proxy));
  } catch (error: any) {
    return error.message;
  }
})());

// A getOwnPropertyDescriptor trap on the target revokes the proxy the symbol
// lookup walked into, and the lookup still answers undefined.
const symbol = Symbol("review");
holder.second = Proxy.revocable(new Proxy({}, {
  getOwnPropertyDescriptor(): any {
    holder.second.revoke();
    return undefined;
  },
}), {});
console.log("descriptor", String(Object.getOwnPropertyDescriptor(holder.second.proxy, symbol)));

// The ownKeys trap revokes its proxy; the key list is then checked against
// the target the operation started with.
const fixed: any = {};
Object.defineProperty(fixed, "fixed", { value: 1, configurable: false, enumerable: true, writable: true });
holder.third = Proxy.revocable(new Proxy(fixed, {
  isExtensible(): boolean {
    holder.third.revoke();
    return true;
  },
}), {
  ownKeys(): any {
    return [];
  },
});
try {
  console.log("keys", Object.keys(holder.third.proxy).length);
} catch (error: any) {
  console.log(error.name + ": " + error.message);
}
