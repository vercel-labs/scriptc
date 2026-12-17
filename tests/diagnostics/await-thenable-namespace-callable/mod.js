// The `then` export's type is the callable interface, so the value is a
// thenable: Node's await adopts it and yields the then's resolution.
/** @type {CallableFunction} */
export const then = (resolve) => {
  resolve("adopted");
};
export const marker = 3;
