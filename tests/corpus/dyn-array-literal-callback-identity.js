// An array of object literals holds one object per element through every
// callback Node hands it to: a write through the callback parameter reaches
// the array's element, and the element the callback answers is that same
// object. Nullable and optional details follow the array's insertion order.
const users = [
  { name: 'Ann', age: 30 },
  { name: 'Bob', age: 40 },
];
users.forEach((u) => u.age++);
console.log(users.map((u) => u.age).join());
console.log(users.map((u) => u)[0] === users[0]);
users.map((u) => u)[0].age += 100;
users.filter((u) => u.age > 40)[0].name = 'Bobby';
users.find((u) => u.age === 131).age = 1;
users.some((u) => (u.age += 10) > 1000);
users.every((u) => ((u.age += 1), true));
console.log(users.map((u) => `${u.name}:${u.age}`).join());
// The array literal stays typed as a record array through nested reads, and
// a later write through an index is the same object the callbacks saw.
const rows = [{ value: 1 }, { value: 2 }];
for (const row of rows) row.value *= 10;
rows[0].value += 5;
console.log(rows.map((row) => row.value).join());
console.log(rows.find((row) => row.value === 15) === rows[0]);
// A maybe-absent element arrives as itself (or as the missing arm), and a
// nested array element is the array the callback pushes into.
const sparse = [{ a: 1 }, undefined, { a: 3 }];
sparse.forEach((r) => {
  if (r) r.a += 10;
});
console.log(sparse.map((r) => (r ? r.a : 'none')).join());
const lists = [[1], [2]];
lists.forEach((list) => list.push(9));
console.log(lists.map((l) => l.join('-')).join(), lists.map((l) => l)[0] === lists[0]);
