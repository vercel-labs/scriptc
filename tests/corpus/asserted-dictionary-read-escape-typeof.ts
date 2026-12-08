// A non-null asserted dictionary read performs no check, so the value may
// still be undefined at run time. Binding it and asking its type or its
// string form must answer as Node does.
const raw: unknown = {};
const record = raw as Record<string, number>;
const value = record["missing"]!;
console.log(typeof value);
console.log(String(value));
