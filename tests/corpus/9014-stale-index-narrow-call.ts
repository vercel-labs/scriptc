// A guard narrows an index-signature member, a call may replace it, and the
// read after the call must answer by the value the record holds now. Node
// reads `.length` off the replacement (undefined for a number, so `=== 0`
// is false); a stale narrowing must not trap on the old array arm.
type J = string | number | boolean | null | J[] | { [key: string]: J };

function mutate(sandbox: { [key: string]: J }): void {
  sandbox.ports = 5;
}

function check(mut: boolean, sandbox: { [key: string]: J }): boolean {
  if (Array.isArray(sandbox.ports)) {
    if (mut) mutate(sandbox);
    return sandbox.ports.length === 0;
  }
  return false;
}

function checkBracket(mut: boolean, sandbox: { [key: string]: J }): boolean {
  if (Array.isArray(sandbox["ports"])) {
    if (mut) mutate(sandbox);
    return sandbox["ports"].length === 0;
  }
  return false;
}

function checkUntouched(sandbox: { [key: string]: J }): boolean {
  if (Array.isArray(sandbox.ports)) {
    return sandbox.ports.length === 0;
  }
  return false;
}

console.log(check(true, { ports: [1] }));
console.log(check(false, { ports: [1] }));
console.log(checkBracket(true, { ports: [1] }));
console.log(checkUntouched({ ports: [] }));
