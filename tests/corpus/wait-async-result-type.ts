// Atomics.waitAsync's result is a union of anonymous object types declared
// in the shared-memory library declaration. They map like the same literal
// written in program code, including the string-literal-union field.
type WaitAsyncResult = ReturnType<typeof Atomics.waitAsync>;

const immediate: WaitAsyncResult = { async: false, value: "timed-out" };
console.log(immediate.async, immediate.value);

const pending: WaitAsyncResult = { async: true, value: Promise.resolve("ok") };
console.log(pending.async);

const notEqual: WaitAsyncResult = { async: false, value: "not-equal" };
console.log(notEqual.async, notEqual.value);

// Reading `value` on the union itself, where the arms' field types differ
// (the immediate literal string beside the promise): each arm's slot is read
// and retagged into the union of the field types.
function readValue(result: WaitAsyncResult): WaitAsyncResult["value"] {
  return result.value;
}
console.log(typeof readValue(immediate), readValue(immediate));
console.log(typeof readValue(pending));
