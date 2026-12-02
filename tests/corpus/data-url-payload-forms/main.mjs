// A data: URL is decoded by the URL rules Node uses: a percent sign not
// followed by two hex digits is literal, percent escapes supply the base64
// padding, invalid UTF-8 becomes U+FFFD, and the fragment is not source.
import padding from "data:text/javascript;base64,ZXhwb3J0IGRlZmF1bHQgNzs%3D";
import percent from "data:text/javascript,export default '100%';";
import invalidUtf8 from "data:text/javascript,// %FF%FE%0Aexport default 'q';";
import fragment from "data:text/javascript,export default 'frag';#fragment";

console.log("forms", JSON.stringify([padding, percent, invalidUtf8, fragment]));
