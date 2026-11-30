/** @returns {void} */
function answer() { return 42; }
const o = { get g() { Promise.resolve(answer()).then((v) => console.log("v", v)); return 1; } };
console.log("g", o.g);
