module.exports = 1;
const Main = require("./main.cjs");
console.log("dep", typeof Main, new Main().ok);
