// Response.clone() and the typed Headers get/has/forEach calls: the clone
// call and each header operation lower to a typed native entry over the
// handle, so none of these functions takes the dynamic tier. `--strict`
// must find no SC6107 here.
export async function clone(u: string) {
  return (await fetch(u)).clone();
}
export async function get(u: string) {
  return (await fetch(u)).headers.get("x-a");
}
export async function has(u: string) {
  return (await fetch(u)).headers.has("x-a");
}
export async function each(u: string) {
  (await fetch(u)).headers.forEach((value, name) => {
    value + name;
  });
}

async function main() {
  await clone("http://example.com/");
  await get("http://example.com/");
  await has("http://example.com/");
  await each("http://example.com/");
}
main();
