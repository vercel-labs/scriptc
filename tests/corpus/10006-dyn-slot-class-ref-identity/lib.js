// A JavaScript implementation whose declarations type the ref object, with a
// class instance in the field: the object it stores is one value, and a
// second read is that same object.
export const store = { value: null };
export class Engine {
  constructor() {
    this.speed = 0;
  }
  stop() {
    this.speed = 0;
  }
}
export function make() {
  const ref = { current: null };
  store.value = ref;
  return ref;
}
export function read() {
  return store.value;
}
