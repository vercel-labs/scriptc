// Typed Response property reads answer Node's values for fetched,
// constructed, error and redirect responses. The reads lower to the native
// handle's property read, so a typed program stays in the static tier; the
// dot and single-literal bracket spellings read the same property, and
// bodyUsed follows a body consumption.
const fetched = await fetch("data:text/plain,hello");
const statusKey: "status" = "status";
console.log(
  "fetched",
  fetched.status,
  fetched.ok,
  JSON.stringify(fetched.statusText),
  fetched.url,
  fetched.redirected,
  fetched.type,
  fetched.bodyUsed,
  fetched.body !== null,
  fetched[statusKey],
  fetched["url"],
);
console.log("text", JSON.stringify(await fetched.text()), fetched.bodyUsed);
console.log("headers", JSON.stringify(fetched.headers.get("x-a")), fetched.headers.has("x-a"));

const constructed = new Response("hi", {
  status: 202,
  statusText: "Yes",
  headers: { "x-a": "1" },
});
console.log(
  "constructed",
  constructed.status,
  constructed.ok,
  constructed.statusText,
  JSON.stringify(constructed.url),
  constructed.redirected,
  constructed.type,
  constructed.bodyUsed,
  constructed.body !== null,
  constructed.headers.get("x-a"),
  constructed.headers.has("x-a"),
);
await constructed.arrayBuffer();
console.log("constructed used", constructed.bodyUsed);

const error = Response.error();
console.log(
  "error",
  error.status,
  error.ok,
  JSON.stringify(error.statusText),
  JSON.stringify(error.url),
  error.redirected,
  error.type,
  error.bodyUsed,
  error.body,
);

const redirect = Response.redirect("https://example.com/x", 307);
console.log(
  "redirect",
  redirect.status,
  redirect.ok,
  JSON.stringify(redirect.statusText),
  JSON.stringify(redirect.url),
  redirect.redirected,
  redirect.type,
  redirect.bodyUsed,
  redirect.body !== null,
);
