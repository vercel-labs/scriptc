// The initializer's Symbol.iterator getter runs during the sequence probe,
// before the record fallback. Deleting the only owning property
// (RequestInit.headers) here must not free the initializer the fallback then
// reads: Node keeps the value it started converting. Both engines reject the
// request (Node names the symbol member; this program records only the type).
const init: RequestInit = {
  headers: {
    get [Symbol.iterator]() {
      delete (init as { headers?: unknown }).headers;
      return undefined;
    },
    "x-a": "1",
  } as unknown as Record<string, string>,
};
fetch("http://127.0.0.1:9/", init).then(
  () => console.log("ok"),
  (e) => console.log("rejected", e instanceof TypeError),
);
