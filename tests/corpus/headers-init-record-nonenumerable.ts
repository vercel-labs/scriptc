// A non-enumerable own property is a record pair too, and its accessor runs
// once with the object as this, on plain records, DataViews and Dates.
const hiddenRecord: any = {};
Object.defineProperty(hiddenRecord, "a", { value: "va", enumerable: false, configurable: true });
Object.defineProperty(hiddenRecord, "b", { value: "vb", enumerable: true, configurable: true });
console.log("record hidden", JSON.stringify([...new Headers(hiddenRecord).entries()]));

const hiddenView: any = new DataView(new ArrayBuffer(2));
let viewCalls = 0;
let viewThis: any = null;
Object.defineProperty(hiddenView, "a", { enumerable: false, configurable: true, get() { viewCalls++; viewThis = this; return "va"; } });
Object.defineProperty(hiddenView, "b", { value: "vb", enumerable: true, configurable: true });
console.log("dataview hidden", JSON.stringify([...new Headers(hiddenView).entries()]), viewCalls, viewThis === hiddenView);

const hiddenDate: any = new Date(0);
Object.defineProperty(hiddenDate, "a", { value: "va", enumerable: false, configurable: true });
console.log("date hidden", JSON.stringify([...new Headers(hiddenDate).entries()]));
