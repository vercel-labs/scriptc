// A write on an ordinary object keeps the loader: only the module object's
// member changes what require answers.
const guard = (id) => ({ readFileSync: () => `guard:${id}` });
const mock = {};
mock.require = () => { throw new Error("mock"); };
Object.defineProperty(mock, "require", { value: () => "mock", configurable: true, writable: true });
Object.assign(mock, { require: () => "mock" });
function installMock(m) { m.require = () => "mock"; }
installMock({});
const key = "require";
Object.defineProperty(mock, key, { value: () => "mock", configurable: true, writable: true });
console.log("mock", mock.require(), String(require("fs").readFileSync("/etc/hostname")).length > 0, typeof guard);
