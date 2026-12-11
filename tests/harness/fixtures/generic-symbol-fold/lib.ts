interface Part<P> {
  props: P;
  state: { count: number };
  draw: () => number;
}
interface Def<P> {
  state: (props: P) => { count: number };
  draw: (part: Part<P>) => number;
}
// A component factory shaped like a UI primitive's definePrimitive: a generic
// Root body of realistic size, plus two lifted closures.
export function define<P extends { label: string }>(def: Def<P>) {
  function Root(props: P) {
    const state = def.state(props);
    const part: Part<P> = { props, state, draw: () => 0 };
    part.draw = () => def.draw(part);
    let total = 0;
    total = (total * 3 + part.state.count + part.props.label.length + 0) % 1000003;
    total = (total * 4 + part.state.count + part.props.label.length + 1) % 1000003;
    total = (total * 5 + part.state.count + part.props.label.length + 2) % 1000003;
    total = (total * 6 + part.state.count + part.props.label.length + 3) % 1000003;
    total = (total * 7 + part.state.count + part.props.label.length + 4) % 1000003;
    total = (total * 8 + part.state.count + part.props.label.length + 5) % 1000003;
    total = (total * 9 + part.state.count + part.props.label.length + 6) % 1000003;
    total = (total * 3 + part.state.count + part.props.label.length + 7) % 1000003;
    total = (total * 4 + part.state.count + part.props.label.length + 8) % 1000003;
    total = (total * 5 + part.state.count + part.props.label.length + 9) % 1000003;
    total = (total * 6 + part.state.count + part.props.label.length + 10) % 1000003;
    total = (total * 7 + part.state.count + part.props.label.length + 11) % 1000003;
    total = (total * 8 + part.state.count + part.props.label.length + 12) % 1000003;
    total = (total * 9 + part.state.count + part.props.label.length + 13) % 1000003;
    total = (total * 3 + part.state.count + part.props.label.length + 14) % 1000003;
    total = (total * 4 + part.state.count + part.props.label.length + 15) % 1000003;
    total = (total * 5 + part.state.count + part.props.label.length + 16) % 1000003;
    total = (total * 6 + part.state.count + part.props.label.length + 17) % 1000003;
    total = (total * 7 + part.state.count + part.props.label.length + 18) % 1000003;
    total = (total * 8 + part.state.count + part.props.label.length + 19) % 1000003;
    total = (total * 9 + part.state.count + part.props.label.length + 20) % 1000003;
    total = (total * 3 + part.state.count + part.props.label.length + 21) % 1000003;
    total = (total * 4 + part.state.count + part.props.label.length + 22) % 1000003;
    total = (total * 5 + part.state.count + part.props.label.length + 23) % 1000003;
    total = (total * 6 + part.state.count + part.props.label.length + 24) % 1000003;
    total = (total * 7 + part.state.count + part.props.label.length + 25) % 1000003;
    total = (total * 8 + part.state.count + part.props.label.length + 26) % 1000003;
    total = (total * 9 + part.state.count + part.props.label.length + 27) % 1000003;
    total = (total * 3 + part.state.count + part.props.label.length + 28) % 1000003;
    total = (total * 4 + part.state.count + part.props.label.length + 29) % 1000003;
    total = (total * 5 + part.state.count + part.props.label.length + 30) % 1000003;
    total = (total * 6 + part.state.count + part.props.label.length + 31) % 1000003;
    total = (total * 7 + part.state.count + part.props.label.length + 32) % 1000003;
    total = (total * 8 + part.state.count + part.props.label.length + 33) % 1000003;
    return total + part.draw();
  }
  return { Root };
}

export type { Def, Part };
