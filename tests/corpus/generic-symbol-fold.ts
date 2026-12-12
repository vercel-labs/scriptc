// Two component factories whose prop types place every shared field at the
// same offset: the generic bodies and their lifted closures are the same
// instructions apart from the per-type symbols, and the compiler emits one
// body for both. Runtime identity stays per call: two factories still return
// distinct closures.
interface Part<P> {
  props: P;
  state: { count: number };
  draw: () => number;
}
interface Def<P> {
  state: (props: P) => { count: number };
  draw: (part: Part<P>) => number;
}
function define<P extends { label: string }>(def: Def<P>) {
  function Root(props: P) {
    const state = def.state(props);
    const part: Part<P> = { props, state, draw: () => 0 };
    part.draw = () => def.draw(part);
    let total = 0;
    for (let i = 0; i < 8; i++)
      total = (total * 7 + part.state.count + part.props.label.length + i) % 1000003;
    return total + part.draw();
  }
  return { Root };
}

interface FirstProps {
  label: string;
}
// `zExtra` sorts after `label`, so both types place `label` at the same offset.
interface SecondProps {
  label: string;
  zExtra: number;
}

const first = define<FirstProps>({
  state: () => ({ count: 0 }),
  draw: (part) => part.state.count + part.props.label.length,
});
const second = define<SecondProps>({
  state: () => ({ count: 1 }),
  draw: (part) => part.state.count * 2 + part.props.label.length + part.props.zExtra,
});

console.log(first.Root({ label: "a" }));
console.log(second.Root({ label: "b", zExtra: 2 }));
console.log(first.Root === second.Root);

// A closure's name is looked up by its entry; two identical bodies with
// different names keep their own entries.
const alpha = function alphaNamed(): number {
  return 41;
};
const beta = function betaNamed(): number {
  return 41;
};
console.log(alpha.name, beta.name);
