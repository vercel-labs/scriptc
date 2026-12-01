// An evolving array read only by a callee keeps its dynamic element
// representation when it reaches the call through an immediately spread
// tuple literal (`f(...[xs])`) or through a conditional inside one
// (`f(...[flag ? xs : []])`): a later write of another element type still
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

const flag = true;
const conditional: any[] = [];
take(...[flag ? conditional : []]);
conditional.push("conditional");
console.log("conditional", conditional.length, typeof conditional[0], String(conditional[0]));
