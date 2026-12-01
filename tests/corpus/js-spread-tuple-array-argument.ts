// An evolving array read only by a callee keeps its dynamic element
// representation when it reaches the call through an immediately spread
// tuple literal — `f(...[xs])`, `f(...([xs]))`, `f(...([xs] as const))` or a
// conditional inside one — so a later write of another element type still
// works, as in Node.
function take(list: number[]): number { return list.length; }

const directly: any[] = [];
take(directly);
directly.push("direct");
console.log("direct", directly.length, typeof directly[0], String(directly[0]));

const plain: any[] = [];
take(...[plain]);
plain.push("spread");
console.log("spread", plain.length, typeof plain[0], String(plain[0]));

const parenthesized: any[] = [];
take(...([parenthesized]));
parenthesized.push("parenthesized");
console.log("parenthesized", parenthesized.length, typeof parenthesized[0], String(parenthesized[0]));

const asserted: any[] = [];
take(...([asserted] as const));
asserted.push("asserted");
console.log("asserted", asserted.length, typeof asserted[0], String(asserted[0]));

const twice: any[] = [];
take(...(([twice] as const)));
twice.push("twice");
console.log("twice", twice.length, typeof twice[0], String(twice[0]));

const flag = true;
const conditional: any[] = [];
take(...([flag ? conditional : []] as const));
conditional.push("conditional");
console.log("conditional", conditional.length, typeof conditional[0], String(conditional[0]));
