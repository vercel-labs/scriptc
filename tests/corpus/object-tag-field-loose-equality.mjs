class Tagged {
  [Symbol.toStringTag] = "Custom";
}
class TaggedChild extends Tagged {}
const child = new TaggedChild();
console.log("child", child == "[object Custom]");
console.log("child string", String(child));
const boxed = child;
console.log("boxed", boxed == "[object Custom]");
