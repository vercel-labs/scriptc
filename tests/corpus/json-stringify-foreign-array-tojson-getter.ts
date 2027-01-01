// A dynamic array alias stores a value its element type cannot hold; the
// array keeps it as a foreign element (SCR_ARR_FOREIGN). JSON.stringify's
// type-directed writer reaches that element and must serialize the value
// itself, running the getter-based toJSON that redacts it, as Node does.
class Secret {
  secret = "hunter2";
  get toJSON(): () => { secret: string } {
    return () => ({ secret: "[redacted]" });
  }
}
const arr: number[] = [1];
const alias = arr as unknown[];
alias.push(new Secret());
console.log(JSON.stringify(arr));
