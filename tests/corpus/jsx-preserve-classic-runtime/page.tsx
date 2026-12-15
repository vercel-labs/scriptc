import { Fragment, h, type Child, type Props } from "./html.js";

function Row(props: Props) {
  const name = typeof props.name === "string" ? props.name : "?";
  const done = props.done === true;
  return (
    <li class={done ? "done" : "open"} data-index={props.index}>
      {name}
      {done && <span aria-label="done">&#10003;</span>}
    </li>
  );
}

export function Page(title: string, names: string[]) {
  const extra = { lang: "en", dir: "ltr" };
  return (
    <>
      <h1 {...extra} title="Tasks &amp; notes">
        {title}
      </h1>
      <ul start="3">
        {names.map((name, index) => (
          <Row key={name} name={name} index={index} done={index === 0} />
        ))}
      </ul>
      <p>
        {names.length} of {names.length} done
        <b> multi   word </b>
      </p>
      <input type="checkbox" checked disabled={names.length === 0} />
      <>nested {"fragment"}</>
    </>
  );
}
