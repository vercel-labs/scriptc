// @tsc-jsx
// "jsx": "react-native" keeps JSX for another tool; an import source selects the automatic runtime.
import { calls } from "#runtime/jsx-runtime";
import { page } from "./page.js";
import { viaPragma } from "./pragma.js";
import { render } from "./render.js";

console.log(render(page(["ada", "lin"])));
console.log(calls.join(" "));
console.log(viaPragma);
