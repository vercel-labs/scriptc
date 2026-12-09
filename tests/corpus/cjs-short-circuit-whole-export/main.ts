import makeTrue from "./cond-true.cjs";
import makeFalse from "./cond-false.cjs";
import makeOr from "./cond-or.cjs";
import order from "./cond-order.cjs";

console.log(typeof makeTrue, JSON.stringify(makeTrue(3)), Object.keys(makeTrue).join(","));
console.log(typeof makeFalse, JSON.stringify(makeFalse), Object.keys(makeFalse).length);
console.log(typeof makeOr, makeOr(), Object.keys(makeOr).join(","));
console.log(order(), Object.keys(order).join(","));
