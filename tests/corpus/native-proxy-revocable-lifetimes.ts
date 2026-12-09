// Each owner of a revoked-capable proxy has its own reference: the pair
// object, a destructured proxy, and the revoke closure can outlive each
// other without a use-after-free.
const pair: any = Proxy.revocable({ a: 1 }, {});
console.log(pair.proxy.a);

const { proxy: proxyOnly } = Proxy.revocable({ a: 2 }, {});
console.log(proxyOnly.a);

const { revoke: revokeOnly } = Proxy.revocable({ a: 3 }, {});
revokeOnly();
console.log("revoked only");

const { proxy: destructured, revoke } = Proxy.revocable({ a: 4 }, {});
console.log(destructured.a);
revoke();
console.log(typeof destructured);
const { proxy: dropped, revoke: dropRevoke } = Proxy.revocable({ a: 5 }, {});
dropRevoke();
console.log(typeof dropped);
