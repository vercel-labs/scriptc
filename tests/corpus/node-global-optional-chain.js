// Exact and absent members of a Node global object read the same whether
// the access uses `?.` or `.`: the object is always defined, so the
// optional step cannot short-circuit.
console.log("debugPort", typeof process?.debugPort, typeof globalThis.process?.debugPort);
console.log("absent", process?.scriptcAbsentMember, globalThis.process?.scriptcAbsentMember);
console.log("absentComputed", process["scriptcAbsentMember"] === undefined);
console.log("env", typeof process?.env?.PATH);
