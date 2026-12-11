// A generic body with a lifted closure and a throw, instantiated for two prop
// types whose shared fields sit at the same offsets. The two instances are
// instruction-identical apart from their symbols, so they share one body; the
// invoke and landing-pad paths still run for both.
interface Labelled {
  label: string;
}
function measured<P extends Labelled>(props: P): number {
  const length = () => props.label.length;
  if (length() === 0) throw new Error("empty label");
  return length();
}
interface Plain {
  label: string;
}
interface WithExtra {
  label: string;
  zExtra: number;
}

function attempt<P extends Labelled>(props: P): string {
  try {
    return `ok ${measured(props)}`;
  } catch (error) {
    return `caught ${(error as Error).message}`;
  }
}

console.log(attempt<Plain>({ label: "abc" }));
console.log(attempt<WithExtra>({ label: "abcd", zExtra: 1 }));
console.log(attempt<Plain>({ label: "" }));
console.log(attempt<WithExtra>({ label: "", zExtra: 2 }));
