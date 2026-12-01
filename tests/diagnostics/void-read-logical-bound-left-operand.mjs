/** @type {() => void} */
const deny = () => true;
function guard() { return deny() && console.log("denied"); }
guard();
console.log("done");
