import { define } from "./lib.ts";

interface FirstProps {
  label: string;
}
interface SecondProps {
  label: string;
  extra: number;
}

const first = define<FirstProps>({
  state: () => ({ count: 0 }),
  draw: (part) => part.state.count + part.props.label.length,
});
const second = define<SecondProps>({
  state: () => ({ count: 1 }),
  draw: (part) => part.state.count * 2 + part.props.label.length + part.props.extra,
});

console.log(first.Root({ label: "a" }), second.Root({ label: "b", extra: 2 }));
