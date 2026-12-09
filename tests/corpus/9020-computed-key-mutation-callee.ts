// A callee that writes a computed key can replace a dictionary member, even
// when the call site's key is the member's name. The narrowing after the
// call must observe the stored value, not the guarded old arm.
type J = string | number | boolean | null | J[] | { [key: string]: J };
function set(s: { [key: string]: J }, key: string, v: J): void {
  s[key] = v;
}
function check(mut: boolean, sandbox: { [key: string]: J }): boolean {
  if (Array.isArray(sandbox.ports)) {
    if (mut) set(sandbox, "ports", 5);
    return sandbox.ports.length === 0;
  }
  return false;
}
console.log(check(true, { ports: [1] }));
console.log(check(false, { ports: [1] }));
