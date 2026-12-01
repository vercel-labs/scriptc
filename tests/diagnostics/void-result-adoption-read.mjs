/**
 * Native consumers that adopt or collect a void-typed call's answer: an
 * array element a promise combinator adopts, or a callback return a host
 * higher-order method collects. The native's result type erases the value
 * Node uses, so each read is refused.
 */
/**
 * @param {() => void} h
 */
function all(h) {
  return Promise.all([h()]);
}
all(() => 42).then((v) => console.log(v));
/**
 * @param {() => void} h
 */
function race(h) {
  return Promise.race([h()]);
}
race(() => 42).then((v) => console.log(v));
/**
 * @param {() => void} h
 */
function reaction(h) {
  return Promise.resolve().then(() => h());
}
reaction(() => 42).then((v) => console.log(v));
/**
 * @param {() => void} h
 */
function caught(h) {
  return Promise.reject(new Error("x")).catch(() => h());
}
caught(() => 42);
/**
 * @param {() => void} h
 */
function collected(h) {
  return [1, 2].map(() => h());
}
collected(() => 42);
/**
 * @param {() => void} h
 */
function resolver(h) {
  const { promise, resolve } = Promise.withResolvers();
  resolve(h());
  return promise;
}
resolver(() => 42);
/**
 * @param {() => void} h
 */
function literal(h) {
  const values = [h()];
  return values;
}
literal(() => 42);
/** @type {() => void} */
const producer = () => 42;
console.log(parseInt(producer()));
Math.max(producer(), 1);
BigInt(producer());
