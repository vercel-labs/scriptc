// A property-list (array) replacer Gets the listed keys on every value the
// serializer reaches, including values a toJSON getter's callback answers:
// the nested class's own getters must stay materialized, and its toJSON hook
// with them.
class Leaf {
  get secret(): string {
    return "hunter2";
  }
  get other(): string {
    return "other";
  }
}
class Root {
  get toJSON(): () => { leaf: Leaf } {
    return () => ({ leaf: new Leaf() });
  }
}
console.log(JSON.stringify(new Root(), ["leaf", "secret"]));
