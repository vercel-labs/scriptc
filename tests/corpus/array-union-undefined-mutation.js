// A mutating array method called on `T[] | undefined`. Node reads the member
// before the argument list: `undefined` (or null) throws its member-read
// TypeError and the call's arguments never evaluate, while an array mutates
// and answers the method's own result — the new length, the spliced rows,
// the same array for reverse.

/** @param {number[] | undefined} list */
function push(list, value) {
  // @ts-ignore -- the runtime union is the point of the case.
  return list.push(value);
}
/** @param {number[] | undefined} list */
function unshift(list, value) {
  // @ts-ignore
  return list.unshift(value);
}
/** @param {number[] | undefined} list */
function splice(list, start, count, value) {
  // @ts-ignore
  return list.splice(start, count, value);
}
/** @param {number[] | undefined} list */
function reverse(list) {
  // @ts-ignore
  return list.reverse();
}

const list = [1, 2, 3];
console.log(push(list, 4), list.join(","));
console.log(unshift(list, 0), list[0]);
console.log(splice(list, 1, 1, 9).join(","), list.join(","));
console.log(reverse(list) === list, list.join(","));

let evaluated = 0;
try {
  push(undefined, (evaluated++, 1));
} catch (error) {
  console.log(error.name, error.message, evaluated);
}

// A receiver the checker keeps as the union (chosen at run time): the
// arguments still evaluate before the member read throws.
/** @type {number[] | undefined} */
let maybe;
if (process.argv.length > 100) maybe = [1];
evaluated = 0;
try {
  push(maybe, (evaluated++, 1));
} catch (error) {
  console.log(error.name, error.message, evaluated);
}

// An empty bucket whose element the checker could not infer (`never[]`):
// JavaScript grows it with whatever is pushed, so the array arm answers the
// push with the values it was given.
/** @type {never[][]} */
const groups = [[]];
// @ts-ignore -- the empty bucket still takes the pushed value.
groups.at(-1).push({ value: "a" });
console.log(groups.length, groups[0].length, groups[0][0].value, JSON.stringify(groups));

// The member read throws before the argument list: the call's own argument
// expression never runs.
let calls = 0;
/** @type {number[] | undefined} */
const absentList = process.argv.length > 100 ? [1] : undefined;
try {
  // @ts-ignore -- the runtime union is the point of the case.
  absentList.push(calls++);
} catch (error) {
  console.log(error.name, error.message, calls);
}

/** @param {number[] | null} list */
function pop(list) {
  // @ts-ignore
  return list.pop();
}
try {
  pop(null);
} catch (error) {
  console.log(error.name, error.message);
}
