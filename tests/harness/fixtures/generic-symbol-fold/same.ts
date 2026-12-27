import { define } from "./lib.ts";

interface Props {
  label: string;
}

const first = define<Props>({
  state: () => ({ count: 0 }),
  draw: (part) => part.state.count + part.props.label.length,
});
const second = define<Props>({
  state: () => ({ count: 1 }),
  draw: (part) => part.state.count * 2 + part.props.label.length,
});

console.log(first.Root({ label: "a" }), second.Root({ label: "b" }));
