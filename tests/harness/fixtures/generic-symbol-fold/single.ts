import { define } from "./lib.ts";

interface Props {
  label: string;
}

const only = define<Props>({
  state: () => ({ count: 0 }),
  draw: (part) => part.state.count + part.props.label.length,
});

console.log(only.Root({ label: "a" }));
