// The call spellings that install `require` on the module object answer
// through the guard: Node's require delegates to the member at call time.
const guard = (id) => ({ readFileSync: () => `guard:${id}` });
const read = (id) => String(require(id).readFileSync("/etc/hostname"));
const alias = module;
Reflect.set(alias, "require", guard);
console.log("reflect-set", read("fs"));
Object.defineProperty(alias, "require", { value: guard, configurable: true, writable: true });
console.log("define-direct", read("fs"));
const key = "require";
Object.defineProperty(alias, key, { value: guard, configurable: true, writable: true });
console.log("define-key", read("fs"));
Object.defineProperty(alias, String(key), { value: guard, configurable: true, writable: true });
console.log("define-string-key", read("fs"));
Object.defineProperties(alias, { require: { value: guard, configurable: true, writable: true } });
console.log("define-properties", read("fs"));
Object.assign(alias, { require: guard });
console.log("assign-literal", read("fs"));
const source = { require: guard };
Object.assign(alias, source);
console.log("assign-source", read("fs"));
Object.defineProperty(alias, "require", { get() { return guard; }, configurable: true });
console.log("define-getter", read("fs"));
