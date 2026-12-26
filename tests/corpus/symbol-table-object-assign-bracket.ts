// Object.assign on a bracket-accessed static symbol table (on the declaring
// class or a subclass) must disable folding so the mutated symbol is observed.
class BaseTable {
  static readonly Symbol = {
    Name: Symbol.for("scriptc:f4:OrigName"),
  };
}
class SubTable extends BaseTable {}

const origSym = BaseTable.Symbol.Name;
const ctor: any = BaseTable;
Object.assign(ctor["Symbol"], { Name: Symbol.for("scriptc:f4:MutatedName") });

const obj: any = {};
obj[origSym] = "orig";
obj[BaseTable.Symbol.Name] = "mutated";
console.log("base assign bracket:", obj[origSym], obj[BaseTable.Symbol.Name], obj[SubTable.Symbol.Name]);

class SubMutBase {
  static readonly Symbol = {
    Kind: Symbol.for("scriptc:f4:OrigKind"),
  };
}
class SubMutChild extends SubMutBase {}

const origKind = SubMutBase.Symbol.Kind;
const subCtor: any = SubMutChild;
Object.assign(subCtor["Symbol"], { Kind: Symbol.for("scriptc:f4:MutatedKind") });

const obj2: any = {};
obj2[origKind] = "orig-kind";
obj2[SubMutBase.Symbol.Kind] = "mutated-kind";
console.log("sub assign bracket:", obj2[origKind], obj2[SubMutBase.Symbol.Kind]);
