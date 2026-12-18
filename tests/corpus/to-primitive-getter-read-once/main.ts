// ToString reads a Symbol.toPrimitive getter once. The getter answers
// undefined, so the conversion continues to toString, and the count stays 1
// the way it does in Node.

let reads = 0;
const counted: any = {
  get [Symbol.toPrimitive]() {
    reads += 1;
    return undefined;
  },
  toString() {
    return "counted";
  },
};

console.log("%s", counted);
console.log("reads", reads);
