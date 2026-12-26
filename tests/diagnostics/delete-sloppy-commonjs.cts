// A `.cts` is CommonJS, so Node runs it sloppy: a `delete` of a
// non-configurable own property answers `false` there rather than throwing,
// and the void runtime delete entry reports no answer. A delete whose value
// the program uses keeps its SC1090 fence here instead of compiling to the
// strict throw.
const recv: any = { keep: 1 };
Object.defineProperty(recv, "locked", { value: 1, configurable: false });
const dropped = delete recv.locked;
console.log(dropped);
