// A METHOD call on the tail of an optional chain whose guard sits behind an
// optional call (`x?.m?.().getTime()`): JavaScript short-circuits the whole
// tail, so when the chain answers undefined the call and its arguments do
// not run and the expression is undefined; a present answer runs the method
// on it.
type Internal = { currentDate?: () => Date };
type Options = { _internal?: Internal };

let calls = 0;

const present: Options = { _internal: { currentDate: () => new Date(1500) } };
const absentCall: Options = { _internal: {} };
const absentInternal: Options = {};

console.log(present._internal?.currentDate?.().getTime() ?? -1);
console.log(absentCall._internal?.currentDate?.().getTime() ?? -2);
console.log(absentInternal._internal?.currentDate?.().getTime() ?? -3);

// The tail's arguments never run on the short-circuit path; on the present
// path they run once.
const bump = (): number => {
  calls++;
  return 0;
};
const shortCircuited =
  absentInternal._internal?.currentDate?.().setTime(bump()) ?? -4;
console.log(shortCircuited, calls);
const ran = present._internal?.currentDate?.().setTime(bump()) ?? -5;
console.log(ran, calls);

// A plain (non-chain) call on an undefined value still throws, and the
// optional-call step on its own still answers undefined.
const maybe = absentInternal._internal?.currentDate;
console.log(maybe === undefined);
try {
  maybe!().getTime();
} catch (error) {
  console.log((error as Error).name);
}

// Chained steps after the guarded call keep their own guard.
console.log(absentInternal._internal?.currentDate?.()?.getTime() ?? -6);
console.log(present._internal?.currentDate?.()?.getTime() ?? -7);
