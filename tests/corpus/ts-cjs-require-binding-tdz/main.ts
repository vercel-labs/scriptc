function readEarly(): string {
  return (value as { name: string }).name;
}
try {
  console.log("early", readEarly());
} catch (e) {
  console.log("threw", (e as Error).name);
}
const value = require("./dep.cjs");
console.log("after", (value as { name: string }).name);
