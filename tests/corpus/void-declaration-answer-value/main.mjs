// A void-typed function declaration answers the value its body returns, so a
// Boolean() read of the call keeps that answer; a callback parameter's void
// adapter drops it (tests/diagnostics/void-callback-parameter-read.mjs).
/** @returns {void} */
function isBlocked(route) {
  return route === "/admin";
}
console.log("admin", Boolean(isBlocked("/admin")), "home", Boolean(isBlocked("/")));
