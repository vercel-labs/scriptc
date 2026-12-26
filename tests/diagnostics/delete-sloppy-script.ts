// A `.ts` script with no ESM syntax is CommonJS to Node, so it runs sloppy:
// `delete` of a non-configurable own property answers `false` rather than
// throwing, and the void runtime delete entry reports no answer. The delete
// whose value the program uses keeps its SC1090 fence in that shape too.
function drop(recv: any): boolean {
  return delete recv.locked;
}

const recv: any = {};
Object.defineProperty(recv, "locked", { value: 1, configurable: false });
console.log(drop(recv));
