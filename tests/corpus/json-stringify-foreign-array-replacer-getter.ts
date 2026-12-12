// A property-list (array) replacer over an array holding a foreign element:
// the element is a value the dynamic alias stored, and the replacer Gets
// its named keys, a prototype getter included, as Node does.
class Secret {
  secret = "x";
  get code(): string {
    return "C";
  }
}
const arr: number[] = [1];
(arr as unknown[]).push(new Secret());
console.log(JSON.stringify(arr, ["secret", "code"]));
