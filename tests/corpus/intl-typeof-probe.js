// A JavaScript Intl feature probe reads ONE member. It must not lower the
// whole Intl namespace object (whose other members would each report a
// fence), and Node's answer for the own data property is "function".
var has = typeof Intl.ListFormat !== "function";
console.log(has);
console.log(typeof Intl.Collator, typeof Intl.NumberFormat);
