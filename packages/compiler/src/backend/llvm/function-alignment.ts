import {
  bytesOfText,
  isFileTextPart,
  type TextPart,
  textOfPart,
} from "../../text-parts.js";

/** The alignment of every emitted function's entry. Each definition pads to
 * it, so a change in one function's size cannot move another function's code
 * relative to a cache-line boundary: the hot loops inside that function keep
 * the alignment, and the timing, they had before the change. */
export const FUNCTION_ENTRY_ALIGNMENT = 64;

/** `text` with the entry alignment added to each of its function definitions,
 * after the parameter list (where LLVM's grammar puts it, ahead of the
 * attribute group and the personality). A definition that already names an
 * alignment keeps it, so aligning text that is already aligned is a no-op. */
export function alignFunctionText(text: string): string {
  if (!text.includes("define ")) return text;
  return text.replace(/^define .*$/gm, (line) => {
    const open = line.indexOf("(", line.indexOf("@"));
    if (open < 0) return line;
    let depth = 0;
    for (let i = open; i < line.length; i++) {
      if (line[i] === "(") depth++;
      else if (line[i] === ")" && --depth === 0) {
        const rest = line.slice(i + 1);
        if (/^ align \d+/.test(rest)) return line;
        return `${line.slice(0, i + 1)} align ${FUNCTION_ENTRY_ALIGNMENT}${rest}`;
      }
    }
    return line;
  });
}

/** Adds the entry alignment to every function definition in `parts`. A file
 * part is skipped: the module's own function texts are aligned as they are
 * written to their file (`FunctionTexts.add`), so the text it names has the
 * alignment already. */
export function alignFunctionEntries(parts: TextPart[]): TextPart[] {
  // Replace in place: the self-compiled compiler emits hundreds of
  // megabytes of definitions, and mapping into a second array would keep
  // every original string alive beside its aligned copy until the pass ends.
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (isFileTextPart(part)) continue;
    const text = textOfPart(part);
    const aligned = alignFunctionText(text);
    if (aligned === text) continue;
    parts[i] = typeof part === "string" ? aligned : bytesOfText(aligned);
  }
  return parts;
}
