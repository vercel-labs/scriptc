import { format, inspect } from "node:util";

const pair: any = Proxy.revocable({ a: 1 }, {});
const revoked: any = pair.proxy;
console.log("live", inspect(revoked));
pair.revoke();
console.log("top", inspect(revoked));
console.log("log", revoked);
console.log("object", { revoked, nested: { list: [revoked] } });
console.log("array", [revoked, [revoked]]);
console.log("depth", inspect({ value: revoked }, { depth: 0 }));
console.log("hidden", inspect({ value: revoked }, { showHidden: true }));
console.log("colors", JSON.stringify(inspect(revoked, { colors: true })));
console.log("colors-nested", JSON.stringify(inspect({ value: revoked }, { colors: true })));
console.log("format", format("%o", revoked), format("%O", revoked), format(revoked));
console.log("%o console", revoked);
console.dir(revoked);
try {
  console.table([{ cell: revoked }]);
} catch (error: any) {
  console.log("table", error.name + ": " + error.message);
}
try {
  console.table([{ cell: 1 }], revoked);
} catch (error: any) {
  console.log("table-props", error.name + ": " + error.message);
}
