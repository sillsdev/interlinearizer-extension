/** USFM markers of introduction paragraphs that hold prose rather than a title or heading. */
const INTRO_PROSE_MARKER = /^(?:ip|ipi|im|imi|ipq|imq|ipr|iex|iq\d*|ili\d*|io\d*)$/;

/** Whether `marker` is a book introduction's prose paragraph, such as `ip`, rather than a heading. */
export function isIntroProse(marker: string): boolean {
  return INTRO_PROSE_MARKER.test(marker);
}
