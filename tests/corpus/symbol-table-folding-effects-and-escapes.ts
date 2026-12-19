// Static symbol-table folding must keep effectful key receivers evaluated and
// treat bracket reads of a table or class as escapes.
class PureTable {
  static readonly Symbol = {
    Name: Symbol.for("scriptc:f2:Name"),
  };
}
class PureRow extends PureTable {
  [PureTable.Symbol.Name] = "rows";
}

let receiverCalls = 0;
function fakeSymbol(): typeof PureTable.Symbol {
  receiverCalls++;
  return { Name: Symbol.for("scriptc:f2:Other") } as typeof PureTable.Symbol;
}

const row = new PureRow() as any;
row[Symbol.for("scriptc:f2:Other")] = "other-val";
console.log("pure:", row[PureTable.Symbol.Name]);
console.log("effectful:", row[fakeSymbol().Name], receiverCalls);

// A bracket read on the class (`escCtor["Symbol"]`) or on the table
// (`KeyTable.Symbol["Tag"]`) counts as an escape and disables folding so
// mutations are observed at runtime.
class EscTable {
  static readonly Symbol = {
    Tag: Symbol.for("scriptc:f2:OrigTag"),
  };
}
const escCtor: any = EscTable;
const alias = escCtor["Symbol"];
const origSym = EscTable.Symbol.Tag;
alias.Tag = Symbol.for("scriptc:f2:MutTag");
const box: any = {};
box[origSym] = "old";
box[EscTable.Symbol.Tag] = "new";
console.log("bracket class escape:", box[origSym], box[EscTable.Symbol.Tag]);

class KeyTable {
  static readonly Symbol = {
    Tag: Symbol.for("scriptc:f2:KeyOrig"),
  };
}
const readViaBracket = KeyTable.Symbol["Tag"];
console.log("bracket table read:", readViaBracket === Symbol.for("scriptc:f2:KeyOrig"));
