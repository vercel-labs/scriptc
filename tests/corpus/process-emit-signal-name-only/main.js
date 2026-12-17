'use strict';
// process.emit dispatches only the emitted NAME's listeners: SIGABRT and
// SIGIOT share one signal number, and each name keeps its own listeners.
let iot = 0;
let abrt = 0;
process.once("SIGIOT", () => {
  iot++;
});
process.on("SIGABRT", () => {
  abrt++;
});
console.log("iot", process.emit("SIGIOT"), iot, abrt);
console.log("abrt", process.emit("SIGABRT"), iot, abrt);
console.log("again", process.emit("SIGIOT"), iot, abrt);
