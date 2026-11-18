// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Activity } from "react";
import type { DeletedApprovalRecords } from "@/lib/approvals/maintenance";
import PlatformSettingsPage from "./page";

const api = vi.hoisted(() => ({
	read: vi.fn(),
	save: vi.fn(),
	remove: vi.fn(),
	session: {
		data: { user: { id: "actor-a", role: "admin" }, session: { id: "session-a" } },
		isPending: false,
	},
}));
vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
vi.mock("@/lib/auth-client", () => ({ useSession: () => api.session }));
vi.mock("./actions", () => ({
	getCookieConsentScriptAction: api.read,
	setCookieConsentScriptAction: api.save,
}));
vi.mock("./approval-maintenance-actions", () => ({ forceDeleteApprovalAction: api.remove }));

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: Error) => void;
	const promise = new Promise<T>((done, fail) => {
		resolve = done;
		reject = fail;
	});
	return { promise, resolve, reject };
}
afterEach(cleanup);
beforeEach(() => {
	vi.clearAllMocks();
	api.session = {
		data: { user: { id: "actor-a", role: "admin" }, session: { id: "session-a" } },
		isPending: false,
	};
	api.read.mockResolvedValue({ success: true, data: "" });
	api.save.mockResolvedValue({ success: true });
});

describe("platform settings public page", () => {
	it("ignores a retired consent read after pending session A-B-A", async () => {
		const retired = deferred<{ success: boolean; data: string }>();
		api.read.mockReturnValueOnce(retired.promise);
		const view = render(<PlatformSettingsPage />);
		api.session.isPending = true;
		view.rerender(<PlatformSettingsPage />);
		api.session.isPending = false;
		view.rerender(<PlatformSettingsPage />);
		const input = await screen.findByRole("textbox", { name: "Script Content" });
		fireEvent.change(input, { target: { value: "current draft" } });
		await act(async () => retired.resolve({ success: true, data: "retired script" }));
		expect((input as HTMLTextAreaElement).value).toBe("current draft");
	});
	it("keeps the draft and exposes local read Retry when save readback fails", async () => {
		api.read
			.mockResolvedValueOnce({ success: true, data: "" })
			.mockRejectedValueOnce(new Error("read unavailable"));
		render(<PlatformSettingsPage />);
		const input = await screen.findByRole("textbox", { name: "Script Content" });
		fireEvent.change(input, { target: { value: "draft to retain" } });
		fireEvent.submit(input.closest("form") as HTMLFormElement);
		await screen.findByRole("button", { name: "Retry consent configuration" });
		expect((input as HTMLTextAreaElement).value).toBe("draft to retain");
		expect(
			(screen.getByRole("button", { name: "Save Changes" }) as HTMLButtonElement).disabled,
		).toBe(true);
	});
	it("retires a queued target activation changed A-B-A before validation completes", async () => {
		render(<PlatformSettingsPage />);
		const org = await screen.findByRole("textbox", { name: /Organization ID/ });
		const approval = screen.getByRole("textbox", { name: /Approval ID/ });
		fireEvent.change(org, { target: { value: "org-a" } });
		fireEvent.change(approval, { target: { value: "10000000-0000-4000-8000-000000000001" } });
		fireEvent.submit(org.closest("form") as HTMLFormElement);
		fireEvent.change(org, { target: { value: "org-b" } });
		fireEvent.change(org, { target: { value: "org-a" } });
		await act(async () => {});
		expect(screen.queryByRole("alertdialog")).toBeNull();
		expect(api.remove).not.toHaveBeenCalled();
	});
	it("cancels target review without deleting or resetting either field", async () => {
		render(<PlatformSettingsPage />);
		const org = await screen.findByRole("textbox", { name: /Organization ID/ });
		fireEvent.change(org, { target: { value: "owned-org" } });
		fireEvent.change(screen.getByRole("textbox", { name: /Approval ID/ }), {
			target: { value: "10000000-0000-4000-8000-000000000001" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Review deletion" }));
		await screen.findByRole("alertdialog");
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(api.remove).not.toHaveBeenCalled();
		expect((org as HTMLInputElement).value).toBe("owned-org");
	});
	it("blocks duplicate deletion and Escape while transport is pending, then retains input on rejection", async () => {
		const pending = deferred<never>();
		api.remove.mockReturnValueOnce(pending.promise);
		render(<PlatformSettingsPage />);
		fireEvent.change(await screen.findByRole("textbox", { name: /Organization ID/ }), {
			target: { value: "owned-org" },
		});
		fireEvent.change(screen.getByRole("textbox", { name: /Approval ID/ }), {
			target: { value: "10000000-0000-4000-8000-000000000001" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Review deletion" }));
		await screen.findByRole("alertdialog");
		const confirm = screen.getByRole("button", { name: "Force delete" });
		fireEvent.click(confirm);
		fireEvent.click(confirm);
		await waitFor(() => expect(api.remove).toHaveBeenCalledTimes(1));
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.getByRole("alertdialog")).toBeTruthy();
		// Resolve a transport rejection through a separate promise rather than resetting the form.
		await act(async () => pending.reject(new Error("Transport unavailable")));
		await screen.findByText(
			"Could not complete deletion. Check the approval ID before trying again.",
		);
		expect(
			(screen.getByRole("textbox", { name: /Organization ID/ }) as HTMLInputElement).value,
		).toBe("owned-org");
	});
	it("keeps deletion reserved through Activity until transport settles without late feedback or draft reset", async () => {
		const pending = deferred<{ success: false; code: string; error: string }>();
		api.remove.mockReturnValueOnce(pending.promise);
		const view = render(
			<Activity mode="visible">
				<PlatformSettingsPage />
			</Activity>,
		);
		fireEvent.change(await screen.findByRole("textbox", { name: /Organization ID/ }), {
			target: { value: "owned-org" },
		});
		fireEvent.change(screen.getByRole("textbox", { name: /Approval ID/ }), {
			target: { value: "10000000-0000-4000-8000-000000000001" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Review deletion" }));
		await screen.findByRole("alertdialog");
		fireEvent.click(screen.getByRole("button", { name: "Force delete" }));
		await waitFor(() => expect(api.remove).toHaveBeenCalledTimes(1));
		view.rerender(
			<Activity mode="hidden">
				<PlatformSettingsPage />
			</Activity>,
		);
		view.rerender(
			<Activity mode="visible">
				<PlatformSettingsPage />
			</Activity>,
		);
		fireEvent.submit(
			(await screen.findByRole("textbox", { name: /Organization ID/ })).closest(
				"form",
			) as HTMLFormElement,
		);
		expect(api.remove).toHaveBeenCalledTimes(1);
		await act(async () =>
			pending.resolve({ success: false, code: "APPROVAL_NOT_FOUND", error: "Missing" }),
		);
		expect(screen.queryByText("Approval not found in this organization.")).toBeNull();
		expect(
			(screen.getByRole("textbox", { name: /Organization ID/ }) as HTMLInputElement).value,
		).toBe("owned-org");
	});
	it("refuses queued consent activation across a pending session and actor A-B-A", async () => {
		const view = render(<PlatformSettingsPage />);
		const input = await screen.findByRole("textbox", { name: "Script Content" });
		fireEvent.submit(input.closest("form") as HTMLFormElement);
		api.session.isPending = true;
		view.rerender(<PlatformSettingsPage />);
		api.session.isPending = false;
		api.session.data.user.id = "actor-b";
		view.rerender(<PlatformSettingsPage />);
		api.session.data.user.id = "actor-a";
		view.rerender(<PlatformSettingsPage />);
		await act(async () => {});
		expect(api.save).not.toHaveBeenCalled();
	});
	it("keeps one unsettled save reserved through Activity and discards its retired feedback", async () => {
		const pending = deferred<{ success: boolean }>();
		api.save.mockReturnValueOnce(pending.promise);
		const view = render(
			<Activity mode="visible">
				<PlatformSettingsPage />
			</Activity>,
		);
		const input = await screen.findByRole("textbox", { name: "Script Content" });
		fireEvent.change(input, { target: { value: "owned draft" } });
		fireEvent.submit(input.closest("form") as HTMLFormElement);
		await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
		view.rerender(
			<Activity mode="hidden">
				<PlatformSettingsPage />
			</Activity>,
		);
		view.rerender(
			<Activity mode="visible">
				<PlatformSettingsPage />
			</Activity>,
		);
		fireEvent.submit(
			(await screen.findByRole("textbox", { name: "Script Content" })).closest(
				"form",
			) as HTMLFormElement,
		);
		expect(api.save).toHaveBeenCalledTimes(1);
		await act(async () => pending.resolve({ success: true }));
		expect(screen.queryByText("Cookie consent script saved successfully")).toBeNull();
		expect(
			(screen.getByRole("textbox", { name: "Script Content" }) as HTMLTextAreaElement).value,
		).toBe("owned draft");
	});
	it("validates the public target form and focuses the invalid field without dispatch", async () => {
		render(<PlatformSettingsPage />);
		fireEvent.click(await screen.findByRole("button", { name: "Review deletion" }));
		await screen.findByText("Enter an organization ID.");
		await waitFor(() =>
			expect(document.activeElement).toBe(screen.getByRole("textbox", { name: /Organization ID/ })),
		);
		expect(api.remove).not.toHaveBeenCalled();
	});
	it.each(["owner", "admin-in-organization", "manager", "employee"])(
		"does not infer platform authority from %s",
		async (role) => {
			api.session.data.user.role = role;
			render(<PlatformSettingsPage />);
			expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Platform Settings");
			fireEvent.click(screen.getByRole("button", { name: "Review deletion" }));
			await act(async () => {});
			expect(api.read).not.toHaveBeenCalled();
			expect(api.remove).not.toHaveBeenCalled();
		},
	);
	it("keeps unknown consent unavailable until a local read Retry succeeds", async () => {
		api.read.mockResolvedValueOnce({ success: false, error: "Unavailable" });
		render(<PlatformSettingsPage />);
		await screen.findByRole("button", { name: "Retry consent configuration" });
		expect(
			(screen.getByRole("button", { name: "Save Changes" }) as HTMLButtonElement).disabled,
		).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: "Retry consent configuration" }));
		await screen.findByRole("textbox", { name: "Script Content" });
	});
	it("retains the consent draft after refusal and reserves one save until transport settles", async () => {
		const pending = deferred<{ success: boolean; error?: string }>();
		api.save.mockReturnValueOnce(pending.promise);
		render(<PlatformSettingsPage />);
		const input = await screen.findByRole("textbox", { name: "Script Content" });
		fireEvent.change(input, { target: { value: "<script>/* fixture */</script>" } });
		const form = input.closest("form") as HTMLFormElement;
		fireEvent.submit(form);
		fireEvent.submit(form);
		await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
		await act(async () => pending.resolve({ success: false, error: "Refused" }));
		expect((input as HTMLTextAreaElement).value).toBe("<script>/* fixture */</script>");
		expect(await screen.findByRole("alert")).toBeTruthy();
	});
	it("requires a separate confirmation naming both target IDs and retains them after not-found", async () => {
		api.remove.mockResolvedValue({ success: false, code: "APPROVAL_NOT_FOUND", error: "Missing" });
		render(<PlatformSettingsPage />);
		fireEvent.change(await screen.findByRole("textbox", { name: /Organization ID/ }), {
			target: { value: "owned-org" },
		});
		fireEvent.change(screen.getByRole("textbox", { name: /Approval ID/ }), {
			target: { value: "10000000-0000-4000-8000-000000000001" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Review deletion" }));
		const dialog = await screen.findByRole("alertdialog");
		expect(dialog.textContent).toContain("owned-org");
		expect(dialog.textContent).toContain("10000000-0000-4000-8000-000000000001");
		expect(api.remove).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Force delete" }));
		await screen.findByText("Approval not found in this organization.");
		expect(
			(screen.getByRole("textbox", { name: /Organization ID/ }) as HTMLInputElement).value,
		).toBe("owned-org");
		expect(api.remove).toHaveBeenCalledWith({
			organizationId: "owned-org",
			approvalId: "10000000-0000-4000-8000-000000000001",
		});
	});

	it.each(["pending", "denied"])(
		"retires a completed maintenance result when platform admission becomes %s",
		async (access) => {
			const organizationId = "fixture-review-organization";
			const approvalId = "10000000-0000-4000-8000-000000000001";
			const linkedId = "10000000-0000-4000-8000-000000000002";
			const deleted: DeletedApprovalRecords = {
				legacyRequests: [linkedId],
				workflows: [],
				chains: [],
				evidence: { submittedRevisions: [], decisionEvidence: [], reviewBindings: [] },
				escalationTransfers: [],
				delivery: { work: [], messages: [], intents: [] },
				attention: [],
			};
			api.remove.mockResolvedValueOnce({ success: true, data: deleted });
			const view = render(<PlatformSettingsPage />);
			const organization = screen.getByRole<HTMLInputElement>("textbox", {
				name: /Organization ID/,
			});
			const approval = screen.getByRole<HTMLInputElement>("textbox", { name: /Approval ID/ });
			fireEvent.change(organization, { target: { value: organizationId } });
			fireEvent.change(approval, { target: { value: approvalId } });
			fireEvent.click(screen.getByRole("button", { name: "Review deletion" }));
			await screen.findByRole("alertdialog");
			fireEvent.click(screen.getByRole("button", { name: "Force delete" }));
			await screen.findByText("Approval deleted. Removed records:");
			expect(screen.getByText(linkedId)).toBeTruthy();
			expect(api.remove).toHaveBeenCalledExactlyOnceWith({ organizationId, approvalId });

			api.session.isPending = access === "pending";
			api.session.data.user.role = access === "denied" ? "employee" : "admin";
			view.rerender(<PlatformSettingsPage />);
			expect(screen.queryByText("Approval deleted. Removed records:")).toBeNull();
			for (const id of [organizationId, approvalId, linkedId]) {
				expect(screen.queryByText(id)).toBeNull();
			}
			expect(organization.value).toBe("");
			expect(approval.value).toBe("");
			expect(
				screen.getByRole<HTMLButtonElement>("button", { name: "Review deletion" }).disabled,
			).toBe(true);

			api.session.isPending = false;
			api.session.data.user.role = "admin";
			await act(async () => view.rerender(<PlatformSettingsPage />));
			expect(screen.queryByText(linkedId)).toBeNull();
			expect(organization.value).toBe("");
			expect(approval.value).toBe("");
			expect(api.remove).toHaveBeenCalledTimes(1);
		},
	);
});
