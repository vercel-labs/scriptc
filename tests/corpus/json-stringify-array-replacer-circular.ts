// A property-list replacer over a circular value: Node throws its TypeError
// (a catchable exception), which the runtime call must deliver rather than
// crash on.
const root: Record<string, unknown> = { a: 1 };
root["self"] = root;
try {
  JSON.stringify(root, ["a", "self"]);
} catch (error) {
  console.log("circular", (error as Error).name);
}
