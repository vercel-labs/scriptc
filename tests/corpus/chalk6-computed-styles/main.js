// ink's colorize (ink 8's build/colorize.js) over chalk 6: the default
// export's style members are picked by a run-time NAME and by a computed
// background name, the color models are called and their builder results
// are called, and the named-color list is read as a value. chalk 6 compiles
// from scriptc's built-in implementation, so these computed reads and calls
// lower statically. The program pins every branch at level 3.
import chalk, { Chalk, foregroundColorNames } from "chalk";

chalk.level = 3;

const rgbRegex = /^rgb\(\s*(?<red>\d+)\s*,\s*(?<green>\d+)\s*,\s*(?<blue>\d+)\s*\)$/;
const ansiRegex = /^ansi256\(\s?(?<value>\d+)\s?\)$/;

const isNamedColor = (color) => foregroundColorNames.includes(color);

const colorize = (text, color, type) => {
  if (!color) {
    return text;
  }

  if (isNamedColor(color)) {
    if (type === "foreground") {
      return chalk[color](text);
    }

    const methodName = `bg${color[0].toUpperCase() + color.slice(1)}`;
    return chalk[methodName](text);
  }

  if (color.startsWith("#")) {
    return type === "foreground" ? chalk.hex(color)(text) : chalk.bgHex(color)(text);
  }

  if (color.startsWith("ansi256")) {
    const matches = ansiRegex.exec(color);
    if (!matches) {
      return text;
    }
    const value = Number(matches.groups.value);
    return type === "foreground"
      ? chalk.ansi256(value)(text)
      : chalk.bgAnsi256(value)(text);
  }

  if (color.startsWith("rgb")) {
    const matches = rgbRegex.exec(color);
    if (!matches) {
      return text;
    }
    const { red, green, blue } = matches.groups;
    const firstValue = Number(red);
    const secondValue = Number(green);
    const thirdValue = Number(blue);
    return type === "foreground"
      ? chalk.rgb(firstValue, secondValue, thirdValue)(text)
      : chalk.bgRgb(firstValue, secondValue, thirdValue)(text);
  }

  return text;
};

const cases = [
  ["green", "foreground"],
  ["green", "background"],
  ["gray", "foreground"],
  ["blackBright", "background"],
  ["#ff8800", "foreground"],
  ["#0f0", "background"],
  ["ansi256(201)", "foreground"],
  ["ansi256(17)", "background"],
  ["ansi256(not-a-number)", "foreground"],
  ["rgb(10, 20, 30)", "foreground"],
  ["rgb(1, 2, 3)", "background"],
  ["rgb(1, 2)", "foreground"],
  ["not-a-color", "foreground"],
  ["", "foreground"],
  [undefined, "foreground"],
];

for (const [color, type] of cases) {
  console.log(JSON.stringify(colorize(`text:${String(color)}`, color, type)));
}

// The same computed call shape through a level-1 instance, where the color
// models downsample to the basic palette.
const basic = new Chalk({ level: 1 });
const pick = (name, text) => basic[name](text);
console.log(JSON.stringify(pick("red", "red") + pick("underlineBlue", "blue") + pick("bgYellow", "yellow")));
