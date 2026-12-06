// A plain object the program asserts to Response keeps the object's own
// values: the typed reads answer its fields, and its headers object's
// get/has run as the program wrote them. Node reads the same object.
const fake = {
  status: 418,
  ok: false,
  statusText: "Teapot",
  url: "http://plain/",
  redirected: true,
  type: "basic",
  bodyUsed: false,
  headers: {
    get: (name: string) => (name === "x-a" ? "1" : null),
    has: (name: string) => name === "x-a",
  },
} as unknown as Response;

console.log(
  "fake",
  fake.status,
  fake.ok,
  JSON.stringify(fake.statusText),
  fake.url,
  fake.redirected,
  fake.type,
  fake.bodyUsed,
);
console.log(
  "headers",
  JSON.stringify(fake.headers.get("x-a")),
  JSON.stringify(fake.headers.get("missing")),
  fake.headers.has("x-a"),
  fake.headers.has("missing"),
);

const withClone = {
  status: 500,
  statusText: "Cloned",
  clone: () => ({ status: 201, statusText: "Copy" }) as unknown as Response,
} as unknown as Response;
const cloned = withClone.clone();
console.log("clone", cloned.status, JSON.stringify(cloned.statusText));
