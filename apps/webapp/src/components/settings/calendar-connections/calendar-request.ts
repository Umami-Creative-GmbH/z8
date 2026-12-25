/** What a calendar API route answered: its data, or the reason code it gave, if any. */
export type CalendarResponse<T> = { ok: true; data: T } | { ok: false; code: string | null };

/** Calls a calendar API route. Never throws, so a lost connection is worded like any other failure. */
export async function calendarRequest<T>(
	path: string,
	method: "POST" | "PATCH" | "DELETE",
	body?: Record<string, unknown>,
): Promise<CalendarResponse<T>> {
	try {
		const response = await fetch(`/api/calendar/${path}`, {
			method,
			...(body
				? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
				: {}),
		});
		const data = await response.json();
		if (response.ok) return { ok: true, data: data as T };
		return { ok: false, code: typeof data?.code === "string" ? data.code : null };
	} catch {
		return { ok: false, code: null };
	}
}
