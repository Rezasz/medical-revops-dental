/**
 * The one shape every guardrail detector reads, so "¿CUÁNTO cuesta?", "cuanto cuesta" and a
 * phone keyboard's curly "can’t" all hit the same plain word list.
 *
 * NFKD first: it splits accented letters into base letter + combining mark (so the marks can be
 * dropped) and maps compatibility forms such as full-width "＄４０" to "$40".
 */
export function foldText(text: string): string {
  return text
    // Invisible format characters (zero-width space, soft hyphen, bidi overrides) would split a word
    // the reader sees whole: "how\u200bmuch" must read like "howmuch", which the lists then match.
    .replace(/\p{Cf}+/gu, '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[¿¡]/g, '')
    .replace(/[‘’‚‛′`´]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}
