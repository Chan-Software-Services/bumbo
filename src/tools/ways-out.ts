/**
 * The ways out of a model session: anything by which its words can leave the host without an
 * approval, such as a web fetch, a send, a link in a post or a spreadsheet formula. There are none.
 * Adding one is a reviewed change, with a line for it in an ADR.
 */
export const WAYS_OUT: readonly string[] = [];
