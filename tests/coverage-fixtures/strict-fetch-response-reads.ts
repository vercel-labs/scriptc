// The Response property reads a typed program makes on the value
// `await fetch(...)` answers: every member the static Response surface
// declares reads through the native handle at its declared static type, so
// none of these functions takes the dynamic tier. `--strict` must find no
// SC6107 here.
export async function status(u: string) {
  return (await fetch(u)).status;
}
export async function ok(u: string) {
  return (await fetch(u)).ok;
}
export async function statusText(u: string) {
  return (await fetch(u)).statusText;
}
export async function url(u: string) {
  return (await fetch(u)).url;
}
export async function redirected(u: string) {
  return (await fetch(u)).redirected;
}
export async function type(u: string) {
  return (await fetch(u)).type;
}
export async function headers(u: string) {
  return (await fetch(u)).headers;
}
export async function body(u: string) {
  return (await fetch(u)).body;
}
export async function bodyUsed(u: string) {
  return (await fetch(u)).bodyUsed;
}
export async function element(u: string) {
  const response = await fetch(u);
  return response["status"] + response.status;
}

async function main() {
  await status("http://example.com/");
  await ok("http://example.com/");
  await statusText("http://example.com/");
  await url("http://example.com/");
  await redirected("http://example.com/");
  await type("http://example.com/");
  await headers("http://example.com/");
  await body("http://example.com/");
  await bodyUsed("http://example.com/");
  await element("http://example.com/");
}
main();
