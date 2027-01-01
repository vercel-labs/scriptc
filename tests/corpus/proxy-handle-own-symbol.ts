// A symbol property set on a native handle shadows the class's own answer.
// The stream's Symbol.asyncIterator is the class's native method, and an own
// property of the same name replaces it until it is deleted, as on any object.
const stream: any = new ReadableStream();
const iterator: any = Symbol.asyncIterator;
const native: any = stream[iterator];
console.log("native is a function", typeof native);
const marker: any = { tag: "own" };
stream[iterator] = marker;
console.log("own wins", stream[iterator] === marker);
delete stream[iterator];
console.log("after delete", typeof stream[iterator]);
console.log("native again", stream[iterator] === native);
