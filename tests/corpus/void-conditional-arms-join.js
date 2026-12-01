/** @returns {void} */
function checkA(req) { return true; }
/** @returns {void} */
function checkB(req) { return true; }
function deny() { console.log("denied"); }
const pick = Math.random() > 2;
if (pick ? checkA(1) : checkB(1)) deny();
console.log("done");
