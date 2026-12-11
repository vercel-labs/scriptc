// Atomics.isLockFree(size): true for the sizes the engine locks on (1, 2, 4
// and 8 bytes), false for every other value, in the call form and as a
// function value.
const sizes = [0, 1, 2, 3, 4, 5, 8, 16];
console.log(`calls ${sizes.map((size) => `${size}:${Atomics.isLockFree(size)}`).join(",")}`);
const isLockFree = Atomics.isLockFree;
console.log(`value ${isLockFree(4)} ${isLockFree(3)} ${typeof isLockFree} ${isLockFree.length}`);
