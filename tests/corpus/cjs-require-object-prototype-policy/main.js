// An install on Object.prototype sits BELOW the Module prototype the
// loader's own require resolves through: Node keeps answering the loader,
// so the compiled program must not refuse or answer the install.
Object.defineProperty(Object.prototype, "require", {
  value: (id) => ({ wrapped: id }),
  configurable: true,
});
console.log("policy", require("fs").wrapped, typeof require("fs").unlinkSync);
