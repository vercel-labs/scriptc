// Module code reserves `await` in every position the grammar's Identifier
// production reaches, not only where [Await] is passed down: a non-async
// function body, an arrow's body, and a class field initializer reset [Await]
// and still cannot spell the word (ECMA-262 12.7.2, 13.1.1). Node parses this
// file with the Module goal — the `export` below is what makes it one — and
// refuses each program here, while the same programs are legal in a script.
export const marker = 1;

function plain() {
  var await = 1;
}

class Pending {
  field = await;
}

const arrowBody = () => await;

// A ModuleExportName is an IdentifierName, so the early-error pass must not
// name this re-export's spelling of the word — the diagnostic below it is the
// CHECKER's own "Identifier expected" opinion (SC0001), a separate rule.
export * as await from "./names.js";

console.log(marker, plain, Pending, arrowBody);
