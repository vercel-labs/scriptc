// An isExtensible trap that prevents extensions itself and answers false
// agrees with the target after the trap ran.
const target: any = {};
const proxy: any = new Proxy(target, {
  isExtensible(t: any) {
    Object.preventExtensions(t);
    return false;
  },
});
console.log(Object.isExtensible(proxy), Object.isExtensible(target));
