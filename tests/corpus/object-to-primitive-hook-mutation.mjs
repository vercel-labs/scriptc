function makeTarget() {
  return {
    count: 1,
    reads: 0,
    get [Symbol.toPrimitive]() {
      this.reads += 1;
      this.count = 9;
      return undefined;
    },
    valueOf() {
      return this.count;
    },
  };
}
function asDynamic(value) {
  return value;
}
const looseCase = makeTarget();
console.log("loose", asDynamic(looseCase) == 9, looseCase.count, looseCase.reads);
const concatCase = makeTarget();
console.log("concat", asDynamic(concatCase) + "", concatCase.count, concatCase.reads);
const numberCase = makeTarget();
console.log("number", Number(asDynamic(numberCase)), numberCase.count, numberCase.reads);
