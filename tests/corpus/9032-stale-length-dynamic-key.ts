// `.length` on a value a stale computed-key guard narrowed to an array reads
// the runtime value's own length: the read must use its saved receiver, not
// evaluate the index read twice.
type J = string | number | boolean | null | J[] | { [key: string]: J };

function mutate(sandbox: { [key: string]: J }): void {
  sandbox.ports = 5;
}

function check(mut: boolean, sandbox: { [key: string]: J }): J | undefined {
  const key = "ports" as const;
  if (Array.isArray(sandbox[key])) {
    if (mut) mutate(sandbox);
    return sandbox[key].length;
  }
  return -1;
}

console.log(check(true, { ports: [1] }));
console.log(check(false, { ports: [1, 2] }));
