// A Node global object is never nullish, so an optional chain rooted at it
// reads the same member the non-optional spelling reads. Bundlers use these
// spellings in environment probes.
console.log("debugPort", process?.debugPort, globalThis.process?.debugPort);
console.log("absent", process?.scriptcAbsentMember, globalThis.process?.scriptcAbsentMember);
