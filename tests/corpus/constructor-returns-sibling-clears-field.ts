// A structural wrapper's constructor answers another class's instance, so a
// call through the wrapper's type can run a sibling's override. This sibling
// clears the string field a caller reads across that call: the caller's read
// must keep the bytes alive, or the search below reads freed memory.
class Entry {
  text: string;
  constructor(text: string) {
    this.text = text;
  }
  inspect(): string {
    return this.text;
  }
}
class Wrapper extends Entry {
  constructor(inner: Entry) {
    super(inner.text);
    return inner;
  }
}
class Clearing extends Entry {
  inspect(): string {
    const seen = this.text;
    this.text = "";
    // Reuse the freed allocation so a stale borrow would read these bytes.
    let fill = "";
    for (let i = 0; i < 64; i++) fill += "zzzzzzzz";
    return seen + fill.length;
  }
}
class Plain extends Entry {}

function search(value: Wrapper): void {
  // `value.text` is read first and used after `inspect()` returns, which may
  // clear and free it.
  console.log(value.text.includes(value.inspect()), value.text.length);
  const upper = value.text.toUpperCase();
  console.log(upper, value.inspect(), value.text);
}
search(new Wrapper(new Clearing(["nee", "dle"].join(""))));
search(new Wrapper(new Plain("plain")));
