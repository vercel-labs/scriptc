// Increment/decrement a member of an untyped object, as a statement and as
// an expression: the checked-dynamic read-modify-write Node performs.
const s: any = { aboveCalls: 0 };
s.aboveCalls++;
const post = s.aboveCalls++;
const pre = ++s.aboveCalls;
s.aboveCalls -= 1;
const down = s.aboveCalls--;
console.log(s.aboveCalls, post, pre, down);

// A typed record field and a class field keep their slot.
interface Stats {
  aboveCalls: number;
}
const typed: Stats = { aboveCalls: 0 };
typed.aboveCalls++;
const typedPost = typed.aboveCalls++;
console.log(typed.aboveCalls, typedPost);

class Counter {
  aboveCalls = 0;
}
const counter = new Counter();
counter.aboveCalls++;
const classPost = counter.aboveCalls++;
console.log(counter.aboveCalls, classPost);
