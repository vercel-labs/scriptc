/**
 * Promise.resolve of a void-typed call is refused: the declared promise type
 * erases the value Node fulfills with. Both a promise a function returns and
 * one a binding stores are refused until the promise's payload is widened.
 */
/**
 * @param {() => void} h
 */
function returned(h) {
  return Promise.resolve(h());
}
returned(() => 42);
/**
 * @param {() => void} h
 */
function stored(h) {
  const q = Promise.resolve(h());
  return q;
}
stored(() => 42).then((v) => console.log(v));
