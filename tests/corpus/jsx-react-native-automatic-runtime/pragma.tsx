/** @jsxRuntime classic */
/** @jsx tag */
/** @jsxFrag Fragment */
// A pragma overrides the tsconfig's automatic runtime for this file alone.
import { Fragment, tag } from "./tagged.js";

declare global {
  namespace JSX {
    type Element = string;
    interface IntrinsicElements {
      [name: string]: object;
    }
  }
}

export const viaPragma = (
  <div id="c">
    <b>one</b>
    <>two {1 + 1}</>
  </div>
);
