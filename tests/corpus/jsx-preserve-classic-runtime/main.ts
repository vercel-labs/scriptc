// @tsc-jsx
// "jsx": "preserve" keeps JSX for another transform; scriptc lowers it with the classic runtime.
import { render } from "./html.js";
import { Page } from "./page.js";
import { viaPragma } from "./pragma.js";
import { items } from "./tagged.js";

console.log(render(Page("Today", ["write", "ship"])));
console.log(render(Page("Empty", [])));
console.log(render(items()));
console.log(viaPragma);
