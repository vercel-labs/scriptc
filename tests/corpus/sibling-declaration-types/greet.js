export function greet({ name }) {
  return "hi " + name;
}

const bundled = { hello: () => "hello" };
export { bundled as greetings };
