/**
 * Rows of buttons whose German labels can be wider than the content area next to
 * both navigation columns (#2429). A label that does not fit wraps inside its
 * button, a single long word too; a button that fits keeps its size.
 */
const WRAPPING_BUTTONS =
	"[&>button]:h-auto [&>button]:shrink [&>button]:whitespace-normal [&>button]:hyphens-auto [&>button]:wrap-anywhere [&>button]:py-1";

/** Small buttons beside a part's heading or a child. */
export const PART_ACTIONS = `flex flex-wrap gap-2 [&>button]:min-h-8 ${WRAPPING_BUTTONS}`;

/** Cancel and save below a form. */
export const FORM_ACTIONS = `flex flex-wrap justify-end gap-2 [&>button]:min-h-9 ${WRAPPING_BUTTONS}`;
