// scriptc's built-in implementation of the `chalk` package, 6.x API.
//
// Programs whose installed chalk is 6.x compile this module in its place
// (packages/compiler/src/frontend/package-shims.ts). chalk 6 builds its
// styles by defining accessors on function prototypes at run time; here a
// style chain is an instance of one class whose style members are cached
// getters, and the instance is callable through its `%call` field (the
// merged interface below gives it chalk's call signature; the lowerer calls
// the field). The output, color-level detection (FORCE_COLOR, the
// --color/--no-color flags, TTY, TERM, CI variables) and the shared,
// settable `level` follow chalk 6.0.1 byte for byte.
import * as os from "node:os";
import * as tty from "node:tty";

export type ColorSupportLevel = 0 | 1 | 2 | 3;

export interface ColorSupport {
  level: ColorSupportLevel;
  hasBasic: boolean;
  has256: boolean;
  has16m: boolean;
}

export type ColorInfo = ColorSupport | false;

export interface Options {
  readonly level?: ColorSupportLevel | undefined;
}

export type ModifierName =
  | "reset"
  | "bold"
  | "dim"
  | "italic"
  | "underline"
  | "underlineDouble"
  | "underlineCurly"
  | "underlineDotted"
  | "underlineDashed"
  | "overline"
  | "inverse"
  | "hidden"
  | "strikethrough";

export type ForegroundColorName =
  | "black"
  | "red"
  | "green"
  | "yellow"
  | "blue"
  | "magenta"
  | "cyan"
  | "white"
  | "gray"
  | "grey"
  | "blackBright"
  | "redBright"
  | "greenBright"
  | "yellowBright"
  | "blueBright"
  | "magentaBright"
  | "cyanBright"
  | "whiteBright";

export type BackgroundColorName =
  | "bgBlack"
  | "bgRed"
  | "bgGreen"
  | "bgYellow"
  | "bgBlue"
  | "bgMagenta"
  | "bgCyan"
  | "bgWhite"
  | "bgGray"
  | "bgGrey"
  | "bgBlackBright"
  | "bgRedBright"
  | "bgGreenBright"
  | "bgYellowBright"
  | "bgBlueBright"
  | "bgMagentaBright"
  | "bgCyanBright"
  | "bgWhiteBright";

export type UnderlineColorName =
  | "underlineBlack"
  | "underlineRed"
  | "underlineGreen"
  | "underlineYellow"
  | "underlineBlue"
  | "underlineMagenta"
  | "underlineCyan"
  | "underlineWhite"
  | "underlineGray"
  | "underlineGrey"
  | "underlineBlackBright"
  | "underlineRedBright"
  | "underlineGreenBright"
  | "underlineYellowBright"
  | "underlineBlueBright"
  | "underlineMagentaBright"
  | "underlineCyanBright"
  | "underlineWhiteBright";

export type ColorName = ForegroundColorName | BackgroundColorName;

export type Modifiers = ModifierName;
export type ForegroundColor = ForegroundColorName;
export type BackgroundColor = BackgroundColorName;
export type Color = ColorName;

// ── ansi-styles ──────────────────────────────────────────────────────────

export const modifierNames: ModifierName[] = [
  "reset",
  "bold",
  "dim",
  "italic",
  "underline",
  "underlineDouble",
  "underlineCurly",
  "underlineDotted",
  "underlineDashed",
  "overline",
  "inverse",
  "hidden",
  "strikethrough",
];
export const foregroundColorNames: ForegroundColorName[] = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "blackBright",
  "gray",
  "grey",
  "redBright",
  "greenBright",
  "yellowBright",
  "blueBright",
  "magentaBright",
  "cyanBright",
  "whiteBright",
];
export const backgroundColorNames: BackgroundColorName[] = [
  "bgBlack",
  "bgRed",
  "bgGreen",
  "bgYellow",
  "bgBlue",
  "bgMagenta",
  "bgCyan",
  "bgWhite",
  "bgBlackBright",
  "bgGray",
  "bgGrey",
  "bgRedBright",
  "bgGreenBright",
  "bgYellowBright",
  "bgBlueBright",
  "bgMagentaBright",
  "bgCyanBright",
  "bgWhiteBright",
];
export const underlineColorNames: UnderlineColorName[] = [
  "underlineBlack",
  "underlineRed",
  "underlineGreen",
  "underlineYellow",
  "underlineBlue",
  "underlineMagenta",
  "underlineCyan",
  "underlineWhite",
  "underlineBlackBright",
  "underlineGray",
  "underlineGrey",
  "underlineRedBright",
  "underlineGreenBright",
  "underlineYellowBright",
  "underlineBlueBright",
  "underlineMagentaBright",
  "underlineCyanBright",
  "underlineWhiteBright",
];
export const colorNames: ColorName[] = [...foregroundColorNames, ...backgroundColorNames];
export const modifiers: Modifiers[] = modifierNames;
export const foregroundColors: ForegroundColor[] = foregroundColorNames;
export const backgroundColors: BackgroundColor[] = backgroundColorNames;
export const colors: Color[] = colorNames;

const ESC = "\u001B[";

/** The style ids, in the order of OPEN_CODES/CLOSE_CODES: modifiers, the
 * foreground colors, the background colors, the underline colors, and the
 * `visible` pseudo-style. */
const RESET = 0;
const BOLD = 1;
const DIM = 2;
const ITALIC = 3;
const UNDERLINE = 4;
const UNDERLINE_DOUBLE = 5;
const UNDERLINE_CURLY = 6;
const UNDERLINE_DOTTED = 7;
const UNDERLINE_DASHED = 8;
const OVERLINE = 9;
const INVERSE = 10;
const HIDDEN = 11;
const STRIKETHROUGH = 12;
const BLACK = 13;
const RED = 14;
const GREEN = 15;
const YELLOW = 16;
const BLUE = 17;
const MAGENTA = 18;
const CYAN = 19;
const WHITE = 20;
const BLACK_BRIGHT = 21;
const GRAY = 22;
const GREY = 23;
const RED_BRIGHT = 24;
const GREEN_BRIGHT = 25;
const YELLOW_BRIGHT = 26;
const BLUE_BRIGHT = 27;
const MAGENTA_BRIGHT = 28;
const CYAN_BRIGHT = 29;
const WHITE_BRIGHT = 30;
const BG_BLACK = 31;
const BG_RED = 32;
const BG_GREEN = 33;
const BG_YELLOW = 34;
const BG_BLUE = 35;
const BG_MAGENTA = 36;
const BG_CYAN = 37;
const BG_WHITE = 38;
const BG_BLACK_BRIGHT = 39;
const BG_GRAY = 40;
const BG_GREY = 41;
const BG_RED_BRIGHT = 42;
const BG_GREEN_BRIGHT = 43;
const BG_YELLOW_BRIGHT = 44;
const BG_BLUE_BRIGHT = 45;
const BG_MAGENTA_BRIGHT = 46;
const BG_CYAN_BRIGHT = 47;
const BG_WHITE_BRIGHT = 48;
const UNDERLINE_BLACK = 49;
const UNDERLINE_RED = 50;
const UNDERLINE_GREEN = 51;
const UNDERLINE_YELLOW = 52;
const UNDERLINE_BLUE = 53;
const UNDERLINE_MAGENTA = 54;
const UNDERLINE_CYAN = 55;
const UNDERLINE_WHITE = 56;
const UNDERLINE_BLACK_BRIGHT = 57;
const UNDERLINE_GRAY = 58;
const UNDERLINE_GREY = 59;
const UNDERLINE_RED_BRIGHT = 60;
const UNDERLINE_GREEN_BRIGHT = 61;
const UNDERLINE_YELLOW_BRIGHT = 62;
const UNDERLINE_BLUE_BRIGHT = 63;
const UNDERLINE_MAGENTA_BRIGHT = 64;
const UNDERLINE_CYAN_BRIGHT = 65;
const UNDERLINE_WHITE_BRIGHT = 66;
const VISIBLE = 67;

/** ansi-styles' SGR parameters, indexed by style id. The extended
 * underline styles and the underline colors are compound parameters. */
const OPEN_CODES: string[] = [
  "0",
  "1",
  "2",
  "3",
  "4",
  "4:2",
  "4:3",
  "4:4",
  "4:5",
  "53",
  "7",
  "8",
  "9",
  "30",
  "31",
  "32",
  "33",
  "34",
  "35",
  "36",
  "37",
  "90",
  "90",
  "90",
  "91",
  "92",
  "93",
  "94",
  "95",
  "96",
  "97",
  "40",
  "41",
  "42",
  "43",
  "44",
  "45",
  "46",
  "47",
  "100",
  "100",
  "100",
  "101",
  "102",
  "103",
  "104",
  "105",
  "106",
  "107",
  "58;5;0",
  "58;5;1",
  "58;5;2",
  "58;5;3",
  "58;5;4",
  "58;5;5",
  "58;5;6",
  "58;5;7",
  "58;5;8",
  "58;5;8",
  "58;5;8",
  "58;5;9",
  "58;5;10",
  "58;5;11",
  "58;5;12",
  "58;5;13",
  "58;5;14",
  "58;5;15",
];
const CLOSE_CODES: string[] = [
  "0",
  "22",
  "22",
  "23",
  "24",
  "24",
  "24",
  "24",
  "24",
  "55",
  "27",
  "28",
  "29",
  "39",
  "39",
  "39",
  "39",
  "39",
  "39",
  "39",
  "39",
  "39",
  "39",
  "39",
  "39",
  "39",
  "39",
  "39",
  "39",
  "39",
  "39",
  "49",
  "49",
  "49",
  "49",
  "49",
  "49",
  "49",
  "49",
  "49",
  "49",
  "49",
  "49",
  "49",
  "49",
  "49",
  "49",
  "49",
  "49",
  "59",
  "59",
  "59",
  "59",
  "59",
  "59",
  "59",
  "59",
  "59",
  "59",
  "59",
  "59",
  "59",
  "59",
  "59",
  "59",
  "59",
  "59",
];

const ANSI_BACKGROUND_OFFSET = 10;
const ANSI_UNDERLINE_OFFSET = 20;

function rgbToAnsi256(red: number, green: number, blue: number): number {
  if (red === green && green === blue) {
    if (red < 8) return 16;
    if (red > 248) return 231;
    return Math.round(((red - 8) / 247) * 24) + 232;
  }
  return (
    16 +
    36 * Math.round((red / 255) * 5) +
    6 * Math.round((green / 255) * 5) +
    Math.round((blue / 255) * 5)
  );
}

function hexToRgb(hex: string): number[] {
  const matches = /[\da-f]{6}|[\da-f]{3}/i.exec(hex);
  if (matches === null) return [0, 0, 0];
  let colorString = matches[0]!;
  if (colorString.length === 3) {
    let doubled = "";
    for (const character of colorString) doubled += character + character;
    colorString = doubled;
  }
  const integer = Number.parseInt(colorString, 16);
  return [(integer >> 16) & 0xff, (integer >> 8) & 0xff, integer & 0xff];
}

function ansi256ToAnsi(code: number): number {
  if (code < 8) return 30 + code;
  if (code < 16) return 90 + (code - 8);
  let red: number;
  let green: number;
  let blue: number;
  if (code >= 232) {
    red = ((code - 232) * 10 + 8) / 255;
    green = red;
    blue = red;
  } else {
    code -= 16;
    const remainder = code % 36;
    red = Math.floor(code / 36) / 5;
    green = Math.floor(remainder / 6) / 5;
    blue = (remainder % 6) / 5;
  }
  const value = Math.max(red, green, blue) * 2;
  if (value === 0) return 30;
  let result = 30 + ((Math.round(blue) << 2) | (Math.round(green) << 1) | Math.round(red));
  if (value === 2) result += 60;
  return result;
}

/** wrapAnsi16: a basic 16-color code with the foreground or background
 * offset. */
function ansi16Open(offset: number, code: number): string {
  return `${ESC}${code + offset}m`;
}

/** wrapAnsi256: an 8-bit color code with the foreground or background
 * offset. */
function ansi256Open(offset: number, code: number): string {
  return `${ESC}${38 + offset};5;${code}m`;
}

/** wrapAnsi16m: a 24-bit color code with the foreground or background
 * offset. */
function ansi16mOpen(offset: number, red: number, green: number, blue: number): string {
  return `${ESC}${38 + offset};2;${red};${green};${blue}m`;
}

/** wrapUnderlineAnsi: SGR 58 has no basic 16-color form, so the basic code
 * is mapped to its palette index. */
function underlineAnsiOpen(code: number): string {
  return `${ESC}58;5;${code < 90 ? code - 30 : code - 90 + 8}m`;
}

/** The foreground/background color model openers, indexed by level. Level
 * 0 and 1 downsample to a basic code, level 2 uses the 8-bit palette and
 * level 3 truecolor. */
function rgbOpen(level: number, offset: number, red: number, green: number, blue: number): string {
  if (level === 3) return ansi16mOpen(offset, red, green, blue);
  if (level === 2) return ansi256Open(offset, rgbToAnsi256(red, green, blue));
  return ansi16Open(offset, ansi256ToAnsi(rgbToAnsi256(red, green, blue)));
}

function ansi256ModelOpen(level: number, offset: number, code: number): string {
  if (level >= 2) return ansi256Open(offset, code);
  return ansi16Open(offset, ansi256ToAnsi(code));
}

/** The underline-color model openers: SGR 58 always, with the same level
 * downsampling the foreground and background models use. */
function underlineRgbOpen(level: number, red: number, green: number, blue: number): string {
  if (level === 3) return ansi16mOpen(ANSI_UNDERLINE_OFFSET, red, green, blue);
  if (level === 2) return ansi256Open(ANSI_UNDERLINE_OFFSET, rgbToAnsi256(red, green, blue));
  return underlineAnsiOpen(ansi256ToAnsi(rgbToAnsi256(red, green, blue)));
}

function underlineAnsi256ModelOpen(level: number, code: number): string {
  if (level >= 2) return ansi256Open(ANSI_UNDERLINE_OFFSET, code);
  return underlineAnsiOpen(ansi256ToAnsi(code));
}

// ── supports-color ───────────────────────────────────────────────────────

function hasFlag(flag: string): boolean {
  const argv = process.argv;
  const prefix = flag.startsWith("-") ? "" : flag.length === 1 ? "-" : "--";
  const position = argv.indexOf(prefix + flag);
  const terminatorPosition = argv.indexOf("--");
  return position !== -1 && (terminatorPosition === -1 || position < terminatorPosition);
}

let flagForceColor: number | undefined = undefined;
if (
  hasFlag("no-color") ||
  hasFlag("no-colors") ||
  hasFlag("color=false") ||
  hasFlag("color=never")
) {
  flagForceColor = 0;
} else if (
  hasFlag("color") ||
  hasFlag("colors") ||
  hasFlag("color=true") ||
  hasFlag("color=always")
) {
  flagForceColor = 1;
}

function inEnv(name: string): boolean {
  return process.env[name] !== undefined;
}

/** Whether `FORCE_COLOR` names a level. Shared with the exact-level check
 * below so the two cannot disagree on what counts as numeric. */
function hasNumericForceColor(): boolean {
  const force = process.env["FORCE_COLOR"];
  return force !== undefined && /^\d+$/.test(force);
}

function envForceColor(): number | undefined {
  if (!inEnv("FORCE_COLOR")) return undefined;
  const force = process.env["FORCE_COLOR"]!;
  if (force === "false") return 0;
  if (force === "true" || force.length === 0) return 1;
  if (!hasNumericForceColor()) return undefined;
  return Math.min(Number.parseInt(force, 10), 3);
}

function translateLevel(level: number): ColorInfo {
  if (level === 0) return false;
  return {
    level: level as ColorSupportLevel,
    hasBasic: true,
    has256: level >= 2,
    has16m: level >= 3,
  };
}

function detectLevel(streamIsTTY: boolean): number {
  const noFlagForceColor = envForceColor();
  if (noFlagForceColor !== undefined) flagForceColor = noFlagForceColor;
  const forceColor = flagForceColor;
  if (forceColor === 0) return 0;
  if (hasFlag("color=16m") || hasFlag("color=full") || hasFlag("color=truecolor")) return 3;
  if (hasFlag("color=256")) return 2;
  // A numeric `FORCE_COLOR` requests an exact level, while
  // `FORCE_COLOR=true` and `FORCE_COLOR=` only enable color and let the
  // level be detected.
  if (forceColor !== undefined && hasNumericForceColor()) return forceColor;
  // Azure DevOps pipelines. Above the `!streamIsTTY` check.
  if (inEnv("TF_BUILD") && inEnv("AGENT_NAME")) return 1;
  if (!streamIsTTY && forceColor === undefined) return 0;
  const min = forceColor || 0;
  const term = process.env["TERM"];
  if (term === "dumb") return min;
  if (process.platform === "win32") {
    const osRelease = os.release().split(".");
    if (Number(osRelease[0]) >= 10 && Number(osRelease[2]) >= 10_586) {
      return Number(osRelease[2]) >= 14_931 ? 3 : 2;
    }
    return 1;
  }
  if (inEnv("CI")) {
    if (inEnv("GITHUB_ACTIONS") || inEnv("GITEA_ACTIONS") || inEnv("CIRCLECI")) return 3;
    if (
      inEnv("TRAVIS") ||
      inEnv("APPVEYOR") ||
      inEnv("GITLAB_CI") ||
      inEnv("BUILDKITE") ||
      inEnv("DRONE") ||
      process.env["CI_NAME"] === "codeship"
    ) {
      return 1;
    }
    return min;
  }
  const teamcity = process.env["TEAMCITY_VERSION"];
  if (teamcity !== undefined) {
    return /^(?:9\.0*[1-9]\d*\.|\d{2,}\.)/.test(teamcity) ? 1 : 0;
  }
  if (process.env["COLORTERM"] === "truecolor") return 3;
  if (term === "xterm-kitty") return 3;
  if (term === "xterm-ghostty") return 3;
  if (term === "wezterm") return 3;
  const termProgram = process.env["TERM_PROGRAM"];
  if (termProgram !== undefined) {
    const version = Number.parseInt(
      (process.env["TERM_PROGRAM_VERSION"] || "").split(".", 1)[0]!,
      10,
    );
    if (termProgram === "iTerm.app") return version >= 3 ? 3 : 2;
    if (termProgram === "Apple_Terminal") return 2;
  }
  // supports-color tests these against `env.TERM`, which is the string
  // "undefined" when TERM is unset.
  const termText = term === undefined ? "undefined" : term;
  if (/-256(?:color)?$/i.test(termText)) return 2;
  if (/^screen|^xterm|^vt100|^vt220|^rxvt|color|ansi|cygwin|linux/i.test(termText)) return 1;
  if (inEnv("COLORTERM")) return 1;
  return min;
}

const stdoutColor: ColorInfo = translateLevel(detectLevel(tty.isatty(1)));
const stderrColor: ColorInfo = translateLevel(detectLevel(tty.isatty(2)));

export const supportsColor: ColorInfo = stdoutColor;
export const supportsColorStderr: ColorInfo = stderrColor;

// ── the builder ──────────────────────────────────────────────────────────

/** One link of a style chain (chalk's styler). */
class Styler {
  open: string;
  close: string;
  openAll: string;
  closeAll: string;
  parent: Styler | undefined;
  constructor(open: string, close: string, parent: Styler | undefined) {
    this.open = open;
    this.close = close;
    this.parent = parent;
    if (parent === undefined) {
      this.openAll = open;
      this.closeAll = close;
    } else {
      this.openAll = parent.openAll + open;
      this.closeAll = close + parent.closeAll;
    }
  }
}

/** The level every builder of one chalk instance shares. */
class LevelBox {
  level: number;
  constructor(level: number) {
    this.level = level;
  }
}

function stringReplaceAll(string: string, substring: string, replacer: string): string {
  let index = string.indexOf(substring);
  if (index === -1) return string;
  const substringLength = substring.length;
  let endIndex = 0;
  let returnValue = "";
  do {
    returnValue += string.slice(endIndex, index) + substring + replacer;
    endIndex = index + substringLength;
    index = string.indexOf(substring, endIndex);
  } while (index !== -1);
  returnValue += string.slice(endIndex);
  return returnValue;
}

function stringEncaseCRLFWithFirstIndex(
  string: string,
  prefix: string,
  postfix: string,
  index: number,
): string {
  let endIndex = 0;
  let returnValue = "";
  do {
    const gotCR = string[index - 1] === "\r";
    returnValue +=
      string.slice(endIndex, gotCR ? index - 1 : index) +
      prefix +
      (gotCR ? "\r\n" : "\n") +
      postfix;
    endIndex = index + 1;
    index = string.indexOf("\n", endIndex);
  } while (index !== -1);
  returnValue += string.slice(endIndex);
  return returnValue;
}

function applyStyle(self: ChalkInstance, string: string): string {
  if (self.box.level <= 0 || !string) return self.isEmpty ? "" : string;
  let styler = self.styler;
  if (styler === undefined) return string;
  const openAll = styler.openAll;
  const closeAll = styler.closeAll;
  if (string.includes("\u001B")) {
    while (styler !== undefined) {
      string = stringReplaceAll(string, styler.close, styler.open);
      styler = styler.parent;
    }
  }
  const lfIndex = string.indexOf("\n");
  if (lfIndex !== -1) string = stringEncaseCRLFWithFirstIndex(string, closeAll, openAll, lfIndex);
  return openAll + string + closeAll;
}

/** JavaScript's ToString, as `string + value` runs it: a symbol throws
 * Node's TypeError instead of gaining a description. */
function concatString(value: unknown): string {
  if (typeof value === "symbol") {
    throw new TypeError("Cannot convert a Symbol value to a string");
  }
  return String(value);
}

/** `Array.prototype.join(' ')` as chalk's root callable uses it: a unit
 * element contributes the empty string, and ToString runs on every other
 * (so a symbol throws Node's TypeError). */
function joinCallArguments(args: unknown[]): string {
  let out = "";
  for (let index = 0; index < args.length; index++) {
    if (index > 0) out += " ";
    const value = args[index];
    if (value !== undefined && value !== null) out += concatString(value);
  }
  return out;
}

/** `'' + value`, the conversion chalk's single-argument call runs: an
 * object's Symbol.toPrimitive or valueOf comes before its toString (the
 * default hint), unlike String(value)'s string hint, and a Symbol throws. */
function implicitString(value: unknown): string {
  return "" + (value as any);
}

/** A STYLE builder's call: one argument is string-concatenated (implicit
 * coercion), two arguments are joined with `?? ''`, and more are joined
 * with a space. */
function builderCallString(args: unknown[]): string {
  if (args.length === 1) return implicitString(args[0]);
  if (args.length === 2) {
    const first = args[0];
    const second = args[1];
    const left = first === undefined || first === null ? "" : concatString(first);
    const right = second === undefined || second === null ? "" : concatString(second);
    return left + " " + right;
  }
  return joinCallArguments(args);
}

function assertValidLevel(level: unknown): void {
  if (!Number.isSafeInteger(level) || (level as number) < 0 || (level as number) > 3) {
    throw new Error("The `level` should be an integer from 0 to 3");
  }
}

/** A chalk instance or one of its style chains: callable (chalk's call
 * signature merges in from the interface), with every style a cached
 * getter. */
// The merge is the point: the interface gives instances chalk's call
// signature, and the class's `%call` field implements it.
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
export interface ChalkInstance {
  (...text: unknown[]): string;
}

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging
export class ChalkInstance {
  // chalk's root callable is `(...strings) => strings.join(' ')`; a style
  // builder runs its arguments through applyStyle.
  "%call": (...text: unknown[]) => string = (...text: unknown[]): string =>
    this.root ? joinCallArguments(text) : applyStyle(this, builderCallString(text));
  box: LevelBox;
  styler: Styler | undefined;
  isEmpty: boolean;
  private readonly root: boolean;
  private readonly cache: (ChalkInstance | undefined)[] = [];

  constructor(box: LevelBox, styler: Styler | undefined, isEmpty: boolean, root: boolean) {
    this.box = box;
    this.styler = styler;
    this.isEmpty = isEmpty;
    this.root = root;
  }

  /** One string argument: the compiler calls this instead of `%call`
   * (no variadic arguments to box). */
  "%call1"(text: string): string {
    return applyStyle(this, "" + text);
  }

  get level(): ColorSupportLevel {
    return this.box.level as ColorSupportLevel;
  }

  set level(level: ColorSupportLevel) {
    assertValidLevel(level);
    this.box.level = level;
  }

  private style(id: number): ChalkInstance {
    const cached = this.cache[id];
    if (cached !== undefined) return cached;
    let builder: ChalkInstance;
    if (id === VISIBLE) {
      builder = new ChalkInstance(this.box, this.styler, true, false);
    } else {
      const styler = new Styler(
        `${ESC}${OPEN_CODES[id]!}m`,
        `${ESC}${CLOSE_CODES[id]!}m`,
        this.styler,
      );
      builder = new ChalkInstance(this.box, styler, this.isEmpty, false);
    }
    while (this.cache.length <= id) this.cache.push(undefined);
    this.cache[id] = builder;
    return builder;
  }

  private model(open: string, close: string): ChalkInstance {
    return new ChalkInstance(this.box, new Styler(open, close, this.styler), this.isEmpty, false);
  }

  private foreground(open: string): ChalkInstance {
    return this.model(open, `${ESC}39m`);
  }

  private background(open: string): ChalkInstance {
    return this.model(open, `${ESC}49m`);
  }

  private underlineColor(open: string): ChalkInstance {
    return this.model(open, `${ESC}59m`);
  }

  rgb(red: number, green: number, blue: number): ChalkInstance {
    return this.foreground(rgbOpen(this.box.level, 0, red, green, blue));
  }
  hex(color: string): ChalkInstance {
    const [red, green, blue] = hexToRgb(color);
    return this.rgb(red!, green!, blue!);
  }
  ansi256(index: number): ChalkInstance {
    return this.foreground(ansi256ModelOpen(this.box.level, 0, index));
  }
  bgRgb(red: number, green: number, blue: number): ChalkInstance {
    return this.background(rgbOpen(this.box.level, ANSI_BACKGROUND_OFFSET, red, green, blue));
  }
  bgHex(color: string): ChalkInstance {
    const [red, green, blue] = hexToRgb(color);
    return this.bgRgb(red!, green!, blue!);
  }
  bgAnsi256(index: number): ChalkInstance {
    return this.background(ansi256ModelOpen(this.box.level, ANSI_BACKGROUND_OFFSET, index));
  }
  underlineRgb(red: number, green: number, blue: number): ChalkInstance {
    return this.underlineColor(underlineRgbOpen(this.box.level, red, green, blue));
  }
  underlineHex(color: string): ChalkInstance {
    const [red, green, blue] = hexToRgb(color);
    return this.underlineRgb(red!, green!, blue!);
  }
  underlineAnsi256(index: number): ChalkInstance {
    return this.underlineColor(underlineAnsi256ModelOpen(this.box.level, index));
  }

  get reset(): ChalkInstance {
    return this.style(RESET);
  }
  get bold(): ChalkInstance {
    return this.style(BOLD);
  }
  get dim(): ChalkInstance {
    return this.style(DIM);
  }
  get italic(): ChalkInstance {
    return this.style(ITALIC);
  }
  get underline(): ChalkInstance {
    return this.style(UNDERLINE);
  }
  get underlineDouble(): ChalkInstance {
    return this.style(UNDERLINE_DOUBLE);
  }
  get underlineCurly(): ChalkInstance {
    return this.style(UNDERLINE_CURLY);
  }
  get underlineDotted(): ChalkInstance {
    return this.style(UNDERLINE_DOTTED);
  }
  get underlineDashed(): ChalkInstance {
    return this.style(UNDERLINE_DASHED);
  }
  get overline(): ChalkInstance {
    return this.style(OVERLINE);
  }
  get inverse(): ChalkInstance {
    return this.style(INVERSE);
  }
  get hidden(): ChalkInstance {
    return this.style(HIDDEN);
  }
  get strikethrough(): ChalkInstance {
    return this.style(STRIKETHROUGH);
  }
  get visible(): ChalkInstance {
    return this.style(VISIBLE);
  }
  get black(): ChalkInstance {
    return this.style(BLACK);
  }
  get red(): ChalkInstance {
    return this.style(RED);
  }
  get green(): ChalkInstance {
    return this.style(GREEN);
  }
  get yellow(): ChalkInstance {
    return this.style(YELLOW);
  }
  get blue(): ChalkInstance {
    return this.style(BLUE);
  }
  get magenta(): ChalkInstance {
    return this.style(MAGENTA);
  }
  get cyan(): ChalkInstance {
    return this.style(CYAN);
  }
  get white(): ChalkInstance {
    return this.style(WHITE);
  }
  get blackBright(): ChalkInstance {
    return this.style(BLACK_BRIGHT);
  }
  get gray(): ChalkInstance {
    return this.style(GRAY);
  }
  get grey(): ChalkInstance {
    return this.style(GREY);
  }
  get redBright(): ChalkInstance {
    return this.style(RED_BRIGHT);
  }
  get greenBright(): ChalkInstance {
    return this.style(GREEN_BRIGHT);
  }
  get yellowBright(): ChalkInstance {
    return this.style(YELLOW_BRIGHT);
  }
  get blueBright(): ChalkInstance {
    return this.style(BLUE_BRIGHT);
  }
  get magentaBright(): ChalkInstance {
    return this.style(MAGENTA_BRIGHT);
  }
  get cyanBright(): ChalkInstance {
    return this.style(CYAN_BRIGHT);
  }
  get whiteBright(): ChalkInstance {
    return this.style(WHITE_BRIGHT);
  }
  get bgBlack(): ChalkInstance {
    return this.style(BG_BLACK);
  }
  get bgRed(): ChalkInstance {
    return this.style(BG_RED);
  }
  get bgGreen(): ChalkInstance {
    return this.style(BG_GREEN);
  }
  get bgYellow(): ChalkInstance {
    return this.style(BG_YELLOW);
  }
  get bgBlue(): ChalkInstance {
    return this.style(BG_BLUE);
  }
  get bgMagenta(): ChalkInstance {
    return this.style(BG_MAGENTA);
  }
  get bgCyan(): ChalkInstance {
    return this.style(BG_CYAN);
  }
  get bgWhite(): ChalkInstance {
    return this.style(BG_WHITE);
  }
  get bgBlackBright(): ChalkInstance {
    return this.style(BG_BLACK_BRIGHT);
  }
  get bgGray(): ChalkInstance {
    return this.style(BG_GRAY);
  }
  get bgGrey(): ChalkInstance {
    return this.style(BG_GREY);
  }
  get bgRedBright(): ChalkInstance {
    return this.style(BG_RED_BRIGHT);
  }
  get bgGreenBright(): ChalkInstance {
    return this.style(BG_GREEN_BRIGHT);
  }
  get bgYellowBright(): ChalkInstance {
    return this.style(BG_YELLOW_BRIGHT);
  }
  get bgBlueBright(): ChalkInstance {
    return this.style(BG_BLUE_BRIGHT);
  }
  get bgMagentaBright(): ChalkInstance {
    return this.style(BG_MAGENTA_BRIGHT);
  }
  get bgCyanBright(): ChalkInstance {
    return this.style(BG_CYAN_BRIGHT);
  }
  get bgWhiteBright(): ChalkInstance {
    return this.style(BG_WHITE_BRIGHT);
  }
  get underlineBlack(): ChalkInstance {
    return this.style(UNDERLINE_BLACK);
  }
  get underlineRed(): ChalkInstance {
    return this.style(UNDERLINE_RED);
  }
  get underlineGreen(): ChalkInstance {
    return this.style(UNDERLINE_GREEN);
  }
  get underlineYellow(): ChalkInstance {
    return this.style(UNDERLINE_YELLOW);
  }
  get underlineBlue(): ChalkInstance {
    return this.style(UNDERLINE_BLUE);
  }
  get underlineMagenta(): ChalkInstance {
    return this.style(UNDERLINE_MAGENTA);
  }
  get underlineCyan(): ChalkInstance {
    return this.style(UNDERLINE_CYAN);
  }
  get underlineWhite(): ChalkInstance {
    return this.style(UNDERLINE_WHITE);
  }
  get underlineBlackBright(): ChalkInstance {
    return this.style(UNDERLINE_BLACK_BRIGHT);
  }
  get underlineGray(): ChalkInstance {
    return this.style(UNDERLINE_GRAY);
  }
  get underlineGrey(): ChalkInstance {
    return this.style(UNDERLINE_GREY);
  }
  get underlineRedBright(): ChalkInstance {
    return this.style(UNDERLINE_RED_BRIGHT);
  }
  get underlineGreenBright(): ChalkInstance {
    return this.style(UNDERLINE_GREEN_BRIGHT);
  }
  get underlineYellowBright(): ChalkInstance {
    return this.style(UNDERLINE_YELLOW_BRIGHT);
  }
  get underlineBlueBright(): ChalkInstance {
    return this.style(UNDERLINE_BLUE_BRIGHT);
  }
  get underlineMagentaBright(): ChalkInstance {
    return this.style(UNDERLINE_MAGENTA_BRIGHT);
  }
  get underlineCyanBright(): ChalkInstance {
    return this.style(UNDERLINE_CYAN_BRIGHT);
  }
  get underlineWhiteBright(): ChalkInstance {
    return this.style(UNDERLINE_WHITE_BRIGHT);
  }
}

function optionsLevel(options: Options | undefined): number {
  const level = options === undefined ? undefined : options.level;
  if (level !== undefined) assertValidLevel(level);
  if (level === undefined) return stdoutColor === false ? 0 : stdoutColor.level;
  return level;
}

/** `new Chalk(options)`: a fresh chalk instance with its own level. */
export class Chalk extends ChalkInstance {
  constructor(options?: Options) {
    super(new LevelBox(optionsLevel(options)), undefined, false, true);
  }
}

const chalk: ChalkInstance = new Chalk();
export const chalkStderr: ChalkInstance = new Chalk({
  level: stderrColor === false ? 0 : stderrColor.level,
});

export default chalk;
