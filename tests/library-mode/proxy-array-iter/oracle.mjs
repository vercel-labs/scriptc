const values = JSON.parse("[1, 2, 3, 4]");
const scaled = new Proxy(
  { scale: 2 },
  {
    get(target, key) {
      return target[key] + 1;
    },
  },
);
let sum = 0;
for (const value of values) sum += value;
console.log(`sum: ${sum * scaled.scale}`);
