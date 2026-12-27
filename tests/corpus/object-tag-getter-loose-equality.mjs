let reads = 0;
class Tagged {
  get [Symbol.toStringTag]() {
    reads += 1;
    return "Parent";
  }
}
class TaggedChild extends Tagged {}
const child = new TaggedChild();
console.log("child", child == "[object Parent]", reads);
const base = new Tagged();
console.log("base", base == "[object Parent]", reads);
console.log("child string", String(child));
console.log("child number", Number(child));
console.log("child tag", Object.prototype.toString.call(child));
const boxed = child;
console.log("boxed", boxed == "[object Parent]");
