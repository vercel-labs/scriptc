const inner = () => 7;
const outer = () => inner();
console.log("plain", outer());
