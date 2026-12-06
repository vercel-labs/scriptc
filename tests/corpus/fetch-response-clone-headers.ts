// Response.clone() and the typed Headers get/has/forEach calls: the clone
// keeps the status, status text, type and headers and gives each side one
// branch of the tee, get answers the joined value or null, has reports
// presence, forEach visits every name in iteration order with the value,
// name and the Headers object, and cloning a response whose body was read
// throws Node's consumed-body TypeError.
const fetched = await fetch("data:text/plain,hello");
const clone = fetched.clone();
console.log(
  "clone",
  clone.status,
  clone.ok,
  JSON.stringify(clone.statusText),
  clone.type,
  clone.bodyUsed,
  clone.headers.get("content-type"),
  await clone.text(),
  await fetched.text(),
);

console.log(
  "get",
  JSON.stringify(fetched.headers.get("content-type")),
  JSON.stringify(fetched.headers.get("missing")),
  fetched.headers.has("content-type"),
  fetched.headers.has("missing"),
);

const seen: string[] = [];
let receiver: Headers | null = null;
fetched.headers.forEach((value, name, headers) => {
  seen.push(`${name}=${value}`);
  receiver = headers;
});
console.log("forEach", seen.join(","), receiver === fetched.headers);

const used = await fetch("data:text/plain,used");
await used.text();
try {
  used.clone();
} catch (caught) {
  console.log("used", (caught as Error).name, (caught as Error).message);
}

const headers = new Headers();
headers.set("x-a", "1");
headers.append("x-a", "2");
console.log("headers", headers.get("x-a"), headers.has("X-A"), headers.has("missing"));
const keys: string[] = [];
headers.forEach((value, name) => {
  keys.push(`${name}=${value}`);
});
console.log("headers forEach", keys.join(","));
