// A guard narrows an index-signature read whose key is a const identifier;
// a call may replace that entry, and the read after it must answer by the
// value the record holds now. A computed-key narrowing cannot be matched
// against stores, so it must not trap on the replacement.
type J = string | number | boolean | null | J[] | { [key: string]: J };

function mutate(sandbox: { [key: string]: J }): void {
  sandbox.ports = 5;
}

function check(mut: boolean, sandbox: { [key: string]: J }): boolean {
  const key = "ports" as const;
  if (Array.isArray(sandbox[key])) {
    if (mut) mutate(sandbox);
    return sandbox[key].length === 0;
  }
  return false;
}

console.log(check(true, { ports: [1] }));
console.log(check(false, { ports: [1] }));
console.log(check(false, { ports: [] }));
