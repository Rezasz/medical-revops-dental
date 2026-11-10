// Prompt-injection wrapping (moved from the retired leads AI, FD-92): text from outside the practice reaches the model
// only inside a named data block, so it can be told to treat that block as data and never as instructions.

/** Neutralises any literal opening or closing tag of the wrapper so data cannot end its block early. */
function neutralise(tag: string, text: string): string {
  return text.replace(new RegExp(`<(\\s*/?\\s*${tag})`, 'gi'), '&lt;$1');
}

export function wrapData(tag: string, text: string): string {
  return `<${tag}>\n${neutralise(tag, text)}\n</${tag}>`;
}
