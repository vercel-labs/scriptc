try {
  await import("dirimport-pkg/dir");
  console.log("dir loaded");
} catch (e) {
  console.log("dir", e.name, e.code, e.message, e.url);
}
try {
  await import("dirimport-pkg/space");
  console.log("space loaded");
} catch (e) {
  console.log("space", e.name, e.code, e.message, e.url);
}
try {
  await import("dirimport-pkg/query");
  console.log("query loaded");
} catch (e) {
  console.log("query", e.name, e.code, e.message, e.url);
}
try {
  await import("dirimport-pkg/outside");
  console.log("outside loaded");
} catch (e) {
  console.log("outside", e.name, e.code, e.message, e.url);
}
try {
  await import("dirimport-pkg/escape");
  console.log("escape loaded");
} catch (e) {
  console.log("escape", e.name, e.code, e.message, e.url);
}
