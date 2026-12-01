const state = require("./targets.js");

// A supplied property reads its value; a missing one reads undefined.
console.log(state.value.first);
console.log(typeof state.value.second === "undefined");
console.log(typeof state.pair.second === "undefined");
console.log(state.keys.join(","));

// A property the program writes later is the value it wrote.
console.log(state.writable.second);
console.log(Object.keys(state.writable).join(","));
console.log(state.reassigned.first);
console.log(typeof state.reassigned.second === "undefined");

// The value passes to a function and spreads as Node's object does.
console.log(typeof state.passed === "undefined");
console.log(state.spread.first);
console.log(typeof state.spread.second === "undefined");
console.log(state.json);

// A function value keeps its callable self when the annotation adds a member.
console.log(state.tagless());
console.log(typeof state.tagless.tag === "undefined");

// A class-instance annotation on a plain object keeps the object's members.
console.log(state.partialPoint.x);
console.log(typeof state.partialPoint.y === "undefined");

// A class field with a JSDoc type holds the initializer's value.
console.log(state.holder.item.first);
console.log(typeof state.holder.item.second === "undefined");
console.log(typeof state.holder.pair.second === "undefined");
