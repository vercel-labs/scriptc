function makeRecord() {
  let reads = 0;
  const value = {
    get [Symbol.toPrimitive]() {
      reads += 1;
      return reads === 1 ? undefined : () => 17;
    },
    valueOf() {
      return 3;
    },
    toString() {
      return "three";
    },
  };
  return { value, reads: () => reads };
}
const recordNumber = makeRecord();
console.log("record number", Number(recordNumber.value), recordNumber.reads());
const recordUnary = makeRecord();
console.log("record unary", +recordUnary.value, recordUnary.reads());
const recordConcat = makeRecord();
console.log("record concat", recordConcat.value + "", recordConcat.reads());
const forwardedRecord = makeRecord();
const forwarded = Number(forwardedRecord.value);
console.log("forwarded", forwarded, forwardedRecord.reads());
