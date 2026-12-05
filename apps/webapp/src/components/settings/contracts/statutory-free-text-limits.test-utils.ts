/**
 * #2219: a statutory acknowledgement form takes a reason and a legal note of 2000 characters once
 * trimmed, as the documenting command does. A longer text is refused inline, without calling the
 * action; a pasted text with whitespace around it is sent intact, never cut by the browser.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, type Mock } from "vitest";

const REFUSED = "Check your input and try again.";
const LETTERS = "a".repeat(2000);
const NOTE = "b".repeat(2000);

export async function expectStatutoryFreeTextLimits({
	reason,
	legalNote,
	submit,
	action,
}: {
	readonly reason: HTMLElement;
	/** Left out where the form has no legal note. */
	readonly legalNote?: HTMLElement;
	readonly submit: () => void;
	/** The acknowledging action's mock: it receives `{ reason, legalNote, … }`. */
	readonly action: Mock;
}) {
	// The browser cuts nothing: whitespace the server trims must not count.
	expect(reason.getAttribute("maxlength")).toBeNull();
	expect(legalNote?.getAttribute("maxlength") ?? null).toBeNull();

	fireEvent.change(reason, { target: { value: `${LETTERS}a` } });
	submit();
	expect(await screen.findByText(REFUSED)).toBeTruthy();
	expect(reason.getAttribute("aria-invalid")).toBe("true");
	// A screen reader hears why, not only that the field is invalid.
	expect(screen.getByRole("textbox", { description: REFUSED })).toBe(reason);

	if (legalNote) {
		fireEvent.change(reason, { target: { value: ` ${LETTERS}` } });
		fireEvent.change(legalNote, { target: { value: `${NOTE}b` } });
		submit();
		await waitFor(() => expect(legalNote.getAttribute("aria-invalid")).toBe("true"));
		expect(reason.getAttribute("aria-invalid")).not.toBe("true");
		expect(screen.getAllByText(REFUSED)).toHaveLength(1);
		expect(screen.getByRole("textbox", { description: REFUSED })).toBe(legalNote);
		fireEvent.change(legalNote, { target: { value: ` ${NOTE} ` } });
	} else {
		fireEvent.change(reason, { target: { value: ` ${LETTERS}` } });
	}
	expect(action).not.toHaveBeenCalled();

	submit();
	await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
	const [sent] = action.mock.calls[0] as [{ reason: string; legalNote?: string | null }];
	expect(sent.reason.trim()).toBe(LETTERS);
	if (legalNote) expect(sent.legalNote?.trim()).toBe(NOTE);
	expect(screen.queryByText(REFUSED)).toBeNull();
}
