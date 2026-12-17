// A record's accessor runs once per key: the key list is taken without
// reading values, and each value is read once, when its conversion comes.
const view: any = new DataView(new ArrayBuffer(2));
let viewCalls = 0;
Object.defineProperty(view, "a", { enumerable: true, configurable: true, get() { viewCalls++; return "va"; } });
Object.defineProperty(view, "b", { enumerable: true, configurable: true, get() { viewCalls++; return "vb"; } });
console.log("dataview", JSON.stringify([...new Headers(view).entries()]), viewCalls);

const record: any = {};
let recordCalls = 0;
Object.defineProperty(record, "a", { enumerable: true, configurable: true, get() { recordCalls++; return "va"; } });
console.log("record", JSON.stringify([...new Headers(record).entries()]), recordCalls);

const date: any = new Date(0);
let dateCalls = 0;
Object.defineProperty(date, "a", { enumerable: true, configurable: true, get() { dateCalls++; return "va"; } });
console.log("date", JSON.stringify([...new Headers(date).entries()]), dateCalls);
