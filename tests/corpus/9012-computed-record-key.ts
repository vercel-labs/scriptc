type AgentValue = string | number | boolean | readonly string[];
function redact(state: Record<string, AgentValue>, keys: string[]): Record<string, AgentValue> {
  const out: Record<string, AgentValue> = {};
  for (const name of keys) {
    out[name] = "[redacted]";
  }
  return out;
}
const good = ["a", "b"];
console.log(redact({ a: "1", b: 2 }, good));
const sparse: string[] = [];
sparse.length = 1;
console.log(redact({}, sparse));
