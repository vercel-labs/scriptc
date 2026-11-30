// A site before the replacement answers the loader; a logical assignment
// that does not assign (`??=` on the truthy loader member) and a delete of
// the own member leave it in place.
const guard = (id) => ({ readFileSync: () => `guard:${id}` });
const read = (id) => String(require(id).readFileSync("/etc/hostname"));
console.log("before", String(require("fs").readFileSync("/etc/hostname")).length > 0);
const alias = module;
alias.require ??= guard;
console.log("logical", String(require("fs").readFileSync("/etc/hostname")).length > 0);
alias.require = guard;
console.log("after", read("fs"));
delete alias.require;
console.log("delete", String(require("fs").readFileSync("/etc/hostname")).length > 0);
