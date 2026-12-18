// A record accessor runs once, on the object the program passed: an
// accessor expando on a DataView sees this === the view, and a plain
// record's or a Date's getter sees this === that object.
const view: any = new DataView(new ArrayBuffer(2));
let viewCalls = 0;
let viewThis: any = null;
Object.defineProperty(view, "a", { enumerable: true, configurable: true, get() { viewCalls++; viewThis = this; return "va"; } });
Object.defineProperty(view, "b", { enumerable: true, configurable: true, get() { viewCalls++; viewThis = this; return "vb"; } });
console.log("dataview", JSON.stringify([...new Headers(view).entries()]), viewCalls, viewThis === view);

const record: any = {};
let recordCalls = 0;
let recordThis: any = null;
Object.defineProperty(record, "a", { enumerable: true, configurable: true, get() { recordCalls++; recordThis = this; return "va"; } });
console.log("record", JSON.stringify([...new Headers(record).entries()]), recordCalls, recordThis === record);

const date: any = new Date(0);
let dateCalls = 0;
let dateThis: any = null;
Object.defineProperty(date, "a", { enumerable: true, configurable: true, get() { dateCalls++; dateThis = this; return "va"; } });
console.log("date", JSON.stringify([...new Headers(date).entries()]), dateCalls, dateThis === date);
