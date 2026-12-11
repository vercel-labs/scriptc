// ink's colorize shape over chalk 5: style and background names chosen by a
// run-time key, then called. A callable class instance's computed call reads
// the member through the class's checked-dynamic key table and calls a style
// through its `%call` field, so the chain runs natively.
import chalk from "chalk";

chalk.level = 3;

const pick = (name, text) => chalk[name](text);
const names = ["red", "bold", "underline", "gray"];
console.log(names.map((name) => pick(name, name)).join("|"));

const background = (name, text) => chalk["bg" + name](text);
console.log(background("Blue", "bg") + "|" + background("YellowBright", "bright bg"));

console.log(chalk.hex("#ff8800")("hex") + "|" + chalk.rgb(1, 2, 3)("rgb"));
