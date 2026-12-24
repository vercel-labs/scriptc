/** @jsx tag */
// JSX in JavaScript under "preserve": the pragma names the factory.
function tag(name, props, ...children) {
  const attributes = Object.entries(props ?? {})
    .map(([key, value]) => ` ${key}=${JSON.stringify(value)}`)
    .join("");
  return `<${name}${attributes}>${children.flat().join("")}</${name}>`;
}

export function items() {
  const names = ["a", "b"];
  return (
    <ol start="3">
      {names.map((name, index) => (
        <li key={name} data-index={index}>
          {name.toUpperCase()}
        </li>
      ))}
    </ol>
  );
}
