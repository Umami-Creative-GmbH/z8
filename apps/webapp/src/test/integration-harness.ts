/**
 * Standard infrastructure fakes for the `integration` vitest project. The
 * database pool and the `@/db` binding come from `integration-setup.ts`; this
 * module holds the fakes most suites share, so a suite replaces only what its
 * own contract needs.
 *
 * Each export is a `vi.mock` module factory. `vi.mock` is hoisted above the
 * suite's imports, so a suite reaches the harness through a dynamic import:
 *
 *   vi.mock("next/cache", async (importOriginal) =>
 *   	(await import("@/test/integration-harness")).nextCache(importOriginal),
 *   );
 */
import { vi } from "vitest";

type ImportOriginal = <T>() => Promise<T>;

/** `connection()` throws outside a Next request scope. */
export async function nextServer(importOriginal: ImportOriginal) {
	return {
		...(await importOriginal<typeof import("next/server")>()),
		connection: async () => {},
	};
}

export function nextHeaders() {
	return { headers: async () => new Headers() };
}

export async function nextCache(importOriginal: ImportOriginal) {
	return {
		...(await importOriginal<typeof import("next/cache")>()),
		revalidatePath: vi.fn(),
		revalidateTag: vi.fn(),
	};
}

/** Billing always admits the mutation. Pass `importOriginal` to keep the other exports. */
export async function billingGuard(importOriginal?: ImportOriginal) {
	return {
		...(importOriginal ? await importOriginal<typeof import("@/lib/billing/guard")>() : {}),
		requireBillingForMutation: async () => ({ canAccess: true }),
		isBillingMutationAllowed: (access: { canAccess: boolean }) => access.canAccess,
	};
}

/** Silences every notification trigger, or only the named ones. */
export async function notificationTriggers(
	importOriginal: ImportOriginal,
	only?: readonly string[],
) {
	const original = await importOriginal<Record<string, unknown>>();
	return Object.fromEntries(
		Object.entries(original).map(([name, value]) => [
			name,
			typeof value === "function" && (!only || only.includes(name)) ? async () => undefined : value,
		]),
	);
}

/** The best-effort fast path only runs the owner sooner; suites run it explicitly. */
export function deliveryKick(kicks?: { organizationId: string; workflowId?: string | null }[]) {
	return {
		kickApprovalDelivery: (input: { organizationId: string; workflowId?: string | null }) => {
			kicks?.push(input);
		},
	};
}

export async function vault(
	importOriginal: ImportOriginal,
	getOrgSecret: (organizationId: string, key: string) => Promise<string | null>,
) {
	return { ...(await importOriginal<typeof import("@/lib/vault")>()), getOrgSecret };
}

export async function calendarSyncQueue(importOriginal: ImportOriginal) {
	return {
		...(await importOriginal<typeof import("@/lib/queue")>()),
		addCalendarSyncJob: async () => undefined,
	};
}

/**
 * Every email is accepted without being sent; `sendEmail` is a spy, so a suite
 * can assert what went out. Pass `importOriginal` to keep the other exports.
 */
export async function emailService(importOriginal?: ImportOriginal) {
	return {
		...(importOriginal ? await importOriginal<typeof import("@/lib/email/email-service")>() : {}),
		sendEmail: vi.fn(async () => ({ success: true })),
	};
}

export async function absenceEmailRender(importOriginal: ImportOriginal) {
	return {
		...(await importOriginal<typeof import("@/lib/email/render")>()),
		renderAbsenceRequestSubmitted: async () => "<p>submitted</p>",
		renderAbsenceRequestPendingApproval: async () => "<p>pending</p>",
		renderAbsenceRequestApproved: async () => "<p>approved</p>",
		renderAbsenceRequestRejected: async () => "<p>rejected</p>",
	};
}

/**
 * `Temporal.Now` follows vitest's faked `Date`, like in the unit project (`src/test/unit-setup.ts`):
 * submission, decision and cancellation instants come from the app clock, so suites that move time
 * with `vi.setSystemTime` move it too.
 */
export async function temporalPolyfill(importOriginal: ImportOriginal) {
	const realDate = Date;
	const actual = await importOriginal<typeof import("temporal-polyfill")>();
	const { createTestTemporalNow } = await import("@/test/temporal-test-clock");
	const temporal = Object.create(Object.getPrototypeOf(actual.Temporal), {
		...Object.getOwnPropertyDescriptors(actual.Temporal),
		Now: {
			...Object.getOwnPropertyDescriptor(actual.Temporal, "Now"),
			value: createTestTemporalNow(actual.Temporal, () => vi.isFakeTimers() || Date !== realDate),
		},
	});
	return Object.create(Object.getPrototypeOf(actual), {
		...Object.getOwnPropertyDescriptors(actual),
		Temporal: { ...Object.getOwnPropertyDescriptor(actual, "Temporal"), value: temporal },
	});
}

/** Marking a work balance dirty after an absence write is out of scope for vacation suites. */
export async function workBalance(importOriginal: ImportOriginal) {
	return {
		...(await importOriginal<typeof import("@/lib/work-balance/service")>()),
		markEmployeeWorkBalanceDirty: async () => undefined,
	};
}
