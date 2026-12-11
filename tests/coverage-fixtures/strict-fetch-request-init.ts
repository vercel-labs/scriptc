// Static RequestInit and HeadersInit literals: method, headers as a
// record/array/Headers, body kinds, signal and redirect, and the Request
// and Headers constructors over those literals lower to typed native
// entries, so none of these functions takes the dynamic tier. `--strict`
// must find no SC6107 here.
export async function record(u: string) {
  return (await fetch(u, { method: "POST", headers: { "x-a": "1" } })).ok;
}
export async function array(u: string) {
  return (await fetch(u, { headers: [["x-a", "1"]] })).ok;
}
export async function withHeaders(u: string, headers: Headers) {
  return (await fetch(u, { headers })).ok;
}
export async function bytesBody(u: string, body: Buffer) {
  return (await fetch(u, { method: "POST", body })).ok;
}
export async function stringBody(u: string) {
  return (await fetch(u, { method: "POST", body: "payload" })).ok;
}
export async function signal(u: string, abort: AbortSignal) {
  return (await fetch(u, { signal: abort })).ok;
}
export async function redirect(u: string) {
  return (await fetch(u, { redirect: "follow" })).ok;
}
export async function request(u: string) {
  const request = new Request(u, { method: "POST", body: "x", headers: { "x-a": "1" } });
  return (await fetch(request)).ok;
}
export async function headersNew(u: string) {
  const headers = new Headers([["x-a", "1"]]);
  return (await fetch(u, { headers })).ok;
}

async function main() {
  await record("http://example.com/");
  await array("http://example.com/");
  await stringBody("http://example.com/");
  await redirect("http://example.com/");
  await request("http://example.com/");
  await headersNew("http://example.com/");
}
main();
