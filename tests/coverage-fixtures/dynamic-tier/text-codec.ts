// TextDecoder construction is typed: a factory that builds one stays in the
// static tier, with or without a literal options object or a runtime label.
function makeDefault(): TextDecoder {
  return new TextDecoder();
}

function makeDecoder(label: string, fatal: boolean): TextDecoder {
  return new TextDecoder(label, { fatal });
}

type DecoderOptions = { fatal?: boolean; ignoreBOM?: boolean };

function makeConfigured(label: string, options: DecoderOptions): TextDecoder {
  return new TextDecoder(label, options);
}

function makeEncoder(): TextEncoder {
  return new TextEncoder();
}

const bytes = new Uint8Array([0x68, 0x69]);
let text = "";
let encoded = 0;
for (let i = 0; i < 3; i++) {
  text += makeDefault().decode(bytes);
  text += makeDecoder("utf-8", false).decode(bytes);
  text += makeConfigured("utf-8", { ignoreBOM: true }).decode(bytes);
  encoded += makeEncoder().encode(text).length;
}
console.log(text, encoded > 0);
