// The `then` export's JSDoc type says only `object` while the value is a
// function: Node's `await ns` adopts it and yields `"adopted"` (recorded
// here; the program below cannot be replayed natively because its static
// type calls the namespace non-thenable).
/** @type {object} */
export const then = (resolve) => {
  resolve("adopted");
};
export const marker = 1;
