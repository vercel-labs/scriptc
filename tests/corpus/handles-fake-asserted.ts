// Plain objects the program asserts to Headers and Request keep the
// object's own values and methods: the typed Headers calls run the
// object's get/has/forEach, and Request's reads answer its own fields.
const headers = {
  get: (name: string) => (name === "x-a" ? "1" : null),
  has: (name: string) => name === "x-a",
  forEach: (callback: (value: string, name: string) => void) => {
    callback("1", "x-a");
    callback("2", "x-b");
  },
} as unknown as Headers;
console.log(
  "headers",
  JSON.stringify(headers.get("x-a")),
  JSON.stringify(headers.get("missing")),
  headers.has("x-a"),
  headers.has("missing"),
);
const walked: string[] = [];
headers.forEach((value, name) => {
  walked.push(`${name}=${value}`);
});
console.log("forEach", walked.join(","));

const request = {
  method: "POST",
  url: "http://plain/",
  headers: {
    get: (name: string) => (name === "x-b" ? "2" : null),
    has: (name: string) => name === "x-b",
  },
} as unknown as Request;
console.log(
  "request",
  request.method,
  request.url,
  JSON.stringify(request.headers.get("x-b")),
  request.headers.has("x-b"),
);
