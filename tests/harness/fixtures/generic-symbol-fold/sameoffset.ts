import { define } from "./lib.ts";

interface FirstProps {
  label: string;
}
// `zExtra` sorts after `label`, so both types place `label` at offset 8.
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

console.log(first.Root({ label: "a" }), second.Root({ label: "b", zExtra: 2 }));
