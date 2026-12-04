// Invalid headers are validated by the constructor, after every property
// initializer of the RequestInit object or Headers record has evaluated,
// exactly as Node evaluates the literal before the conversion.
const order: string[] = [];
try {
  await fetch("http://127.0.0.1:1/", {
    headers: { "bad name": (order.push("value"), "x") },
    body: (order.push("body"), "payload"),
  });
} catch (error) {
  console.log("fetch", (error as Error).name, JSON.stringify(order));
}

const order2: string[] = [];
try {
  new Headers({
    "bad name": (order2.push("a"), "x"),
    "x-b": (order2.push("b"), "2"),
  });
} catch (error) {
  console.log("headers", (error as Error).name, JSON.stringify(order2));
}
