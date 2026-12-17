// Same shape as mod.js, with the `then` export typed `Object` (the global
// interface): a function satisfies it, so the value is still a thenable.
/** @type {Object} */
export const then = (resolve) => {
  resolve("adopted");
};
export const marker = 2;
