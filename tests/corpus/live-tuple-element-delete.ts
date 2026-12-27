// A live tuple held in an untyped value: deleting an optional element takes
// the index out of the tuple's array view, keeps the length, and commits the
// change to the native value. A frozen tuple refuses the delete before either
// the array or the native value changes.
export {};

const tuple: [number?, string?] = [1, "two"];
console.log(JSON.stringify(tuple), tuple.length, Object.keys(tuple).join(","));

delete tuple[0];
console.log(JSON.stringify(tuple), tuple.length, 0 in tuple, Object.keys(tuple).join(","));

delete tuple[1];
console.log(JSON.stringify(tuple), tuple.length, 0 in tuple, 1 in tuple);

const refilled: [number?, string?] = [3, "four"];
delete refilled[0];
refilled[0] = 5;
console.log(JSON.stringify(refilled), refilled.length, refilled[0]);

const frozen: [number?, string?] = [6, "seven"];
Object.freeze(frozen);
console.log(Object.isFrozen(frozen), JSON.stringify(frozen), frozen.length);
try {
  delete frozen[0];
  console.log("deleted");
} catch (e) {
  console.log(e instanceof TypeError ? "TypeError" : (e as Error).name);
}
console.log(JSON.stringify(frozen), frozen.length, 0 in frozen, Object.keys(frozen).join(","));
