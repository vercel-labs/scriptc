// The `then` export's JSDoc type says only `object`, but the value is a
// function: Node's Promise.resolve reads it at run time and adopts it as a
// thenable (Node prints `string adopted` for the program below).
/** @type {object} */
export const then = (resolve) => {
  resolve("adopted");
};
export const marker = 1;
