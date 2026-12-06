// A field another module fills AFTER the narrowed reader has run. The reader
// sees the export's declared shape (a callable slot or null) and narrows it;
// the fill happens later, in the exporting module, and the next narrowed read
// must see it through the object the two modules share. Node prints the lines
// below.

import { install, narrowed, read, state } from "latepkg";

narrowed("before");
read();
install(() => console.log("filled after the narrowed read"));
narrowed("after");
read();
state.sink = () => console.log("direct write");
narrowed("direct");
read();
