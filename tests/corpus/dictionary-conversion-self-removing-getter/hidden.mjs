export function make() {
  const key = "a_deliberately_long_dynamic_key_name" + "_that_is_heap_allocated_under_asan";
  const o = {};
  Object.defineProperty(o, key, {
    get() {
      delete o["a_deliberately_long_dynamic_key_name" + "_that_is_heap_allocated_under_asan"];
      return "value";
    },
    enumerable: true,
    configurable: true,
  });
  return o;
}
