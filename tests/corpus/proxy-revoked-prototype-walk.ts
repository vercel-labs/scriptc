// Object.prototype.isPrototypeOf walks the argument's prototype chain. A
// revoked Proxy reachable from that argument has no handler left: the walk
// reports the revocation instead of reading the handler it no longer holds.
// A receiver that is itself a revoked Proxy is compared by identity, so it
// answers false for an argument outside its chain.
const pair = Proxy.revocable({}, {});
console.log("receiver before revoke", Object.prototype.isPrototypeOf.call(pair.proxy, {}));
console.log("plain argument", Object.prototype.isPrototypeOf.call({}, {}));
pair.revoke();
console.log("receiver after revoke", Object.prototype.isPrototypeOf.call(pair.proxy, {}));
try {
  console.log("revoked argument", Object.prototype.isPrototypeOf.call({}, pair.proxy));
} catch (error: any) {
  console.log(error.name + ": " + error.message);
}
try {
  console.log("revoked argument again", Object.prototype.isPrototypeOf.call(Object.prototype, pair.proxy));
} catch (error: any) {
  console.log(error.name + ": " + error.message);
}
