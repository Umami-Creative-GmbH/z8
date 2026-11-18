/* @vitest-environment jsdom */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { Activity } from "react";
import type { EmailEditorRef } from "@react-email/editor";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PLATFORM_SYSTEM_EMAIL_TEMPLATE_REGISTRY } from "@/lib/email/system-template-registry";

const {
	sessionState,
	listMock,
	resetPlatformSystemEmailTemplateMock,
	savePlatformSystemEmailTemplateMock,
	sendPlatformSystemEmailTemplateTestMock,
	tMock,
} = vi.hoisted(() => ({
	sessionState: {
		isPending: false,
		data: { user: { id: "fixture-admin", role: "admin" }, session: { id: "session-a" } },
	},
	listMock: vi.fn(),
	resetPlatformSystemEmailTemplateMock: vi.fn(),
	savePlatformSystemEmailTemplateMock: vi.fn(),
	sendPlatformSystemEmailTemplateTestMock: vi.fn(),
	tMock: vi.fn((_key: string, defaultValue?: string) => defaultValue ?? _key),
}));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: tMock,
	}),
}));

vi.mock("next/dynamic", async () => {
	const { toPlainText } = await import("react-email");
	return {
		default: () =>
			function EditorExportFixture({
				onUpdate,
			}: {
				onUpdate: (editor: Pick<EmailEditorRef, "getEmail" | "getJSON">) => void;
			}) {
				return (
					<button
						type="button"
						onClick={() => {
							const text = "Trial in {{daysRemaining}} days";
							const html = `<h2>${text}</h2>`;
							onUpdate({
								getEmail: async () => ({ html, text: toPlainText(html) }),
								getJSON: () => ({
									type: "doc",
									content: [
										{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text }] },
									],
								}),
							});
						}}
					>
						Export fixture heading
					</button>
				);
			},
	};
});
vi.mock("@/lib/auth-client", () => ({ useSession: () => sessionState }));

vi.mock("@/app/[locale]/(admin)/platform-admin/system-email-templates/actions", () => ({
	listPlatformSystemEmailTemplates: listMock,
	resetPlatformSystemEmailTemplate: resetPlatformSystemEmailTemplateMock,
	savePlatformSystemEmailTemplate: savePlatformSystemEmailTemplateMock,
	sendPlatformSystemEmailTemplateTest: sendPlatformSystemEmailTemplateTestMock,
}));

vi.mock("@/navigation", () => ({
	useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("sonner", () => ({
	toast: {
		success: vi.fn(),
		error: vi.fn(),
	},
}));

import { SystemEmailTemplateSettingsClient } from "./system-email-template-settings-client";

const sessionA = { actorId: "fixture-admin", sessionId: "session-a" };

const templates = PLATFORM_SYSTEM_EMAIL_TEMPLATE_REGISTRY.map((definition) => ({
	definition: {
		...definition,
		starterDraftHtml: `<p>{{${definition.variables[0]?.name ?? "value"}}}</p>`,
		starterDraftPlainText: `{{${definition.variables[0]?.name ?? "value"}}}`,
	},
	override: null,
}));

describe("SystemEmailTemplateSettingsClient", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		sessionState.isPending = false;
		sessionState.data.user.id = "fixture-admin";
		sessionState.data.user.role = "admin";
		sessionState.data.session.id = "session-a";
		listMock.mockResolvedValue(
			templates.map(({ definition, override }) => ({ ...definition, override })),
		);
		savePlatformSystemEmailTemplateMock.mockResolvedValue({ success: true });
		sendPlatformSystemEmailTemplateTestMock.mockResolvedValue({ success: true });
	});

	it("disables reset for default templates", () => {
		render(<SystemEmailTemplateSettingsClient {...sessionA} templates={templates} />);

		expect(screen.getByRole("button", { name: "Reset to system template" })).toHaveProperty(
			"disabled",
			true,
		);
	});

	it("retains the draft and offers local recovery when Save rejects", async () => {
		savePlatformSystemEmailTemplateMock.mockRejectedValueOnce(new Error("offline"));
		const customized = templates.map((template) => ({
			...template,
			override: {
				subject: "Synthetic saved subject",
				html: "<p>Synthetic saved body</p>",
				plainText: "Synthetic saved body",
				editorDocument: { type: "doc" },
				isEnabled: true,
			},
		}));
		render(<SystemEmailTemplateSettingsClient {...sessionA} templates={customized} />);
		fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Retained subject" } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("save"));
		expect(screen.getByLabelText("Subject")).toHaveProperty("value", "Retained subject");
		expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", false);
	});

	it("confirms before resetting a platform system template override", async () => {
		resetPlatformSystemEmailTemplateMock.mockResolvedValue({ success: true });
		const overriddenTemplates = templates.map((template) =>
			template.definition.key === "billing-trial-ending"
				? {
						...template,
						override: {
							subject: "Existing platform subject",
							html: "<p>Existing platform body</p>",
							plainText: "Existing platform body",
							editorDocument: { type: "doc" },
							isEnabled: true,
						},
					}
				: template,
		);
		render(<SystemEmailTemplateSettingsClient {...sessionA} templates={overriddenTemplates} />);

		fireEvent.click(screen.getByRole("button", { name: "Reset to system template" }));

		expect(resetPlatformSystemEmailTemplateMock).not.toHaveBeenCalled();
		expect(
			screen.getByRole("alertdialog", { name: "Reset Platform System Template?" }),
		).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "Reset platform system template" }));

		await waitFor(() => {
			expect(resetPlatformSystemEmailTemplateMock).toHaveBeenCalledWith(
				"billing-trial-ending",
				"session-a",
			);
		});
		expect(screen.getByRole("button", { name: "Reset to system template" })).toHaveProperty(
			"disabled",
			true,
		);
	});
});

const customized = templates.map((entry) => ({
	...entry,
	override: {
		subject: `Saved ${entry.definition.label}`,
		html: "<p>Saved synthetic body</p>",
		plainText: "Saved synthetic body",
		editorDocument: { type: "doc" },
		isEnabled: true,
	},
}));
const select = (name: string) =>
	fireEvent.click(screen.getByRole("button", { name: new RegExp(name) }));
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));
const subject = (value: string) =>
	fireEvent.change(screen.getByLabelText("Subject"), { target: { value } });
function held<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

describe("global template editor public behavior", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		sessionState.isPending = false;
		sessionState.data.user.id = "fixture-admin";
		sessionState.data.user.role = "admin";
		sessionState.data.session.id = "session-a";
		listMock.mockResolvedValue(
			customized.map(({ definition, override }) => ({ ...definition, override })),
		);
		savePlatformSystemEmailTemplateMock.mockResolvedValue({ success: true });
		resetPlatformSystemEmailTemplateMock.mockResolvedValue({ success: true });
		sendPlatformSystemEmailTemplateTestMock.mockResolvedValue({ success: true });
	});
	it("keeps independent subject, HTML and plain-text drafts across A-B-A", () => {
		render(<SystemEmailTemplateSettingsClient {...sessionA} templates={templates} />);
		subject("Draft A");
		fireEvent.change(screen.getByLabelText("HTML fallback"), {
			target: { value: "<p>A body</p>" },
		});
		fireEvent.change(screen.getByLabelText("Plain text"), { target: { value: "A plain" } });
		select("Subscription paused");
		subject("Draft B");
		select("Trial ending");
		expect(screen.getByLabelText("Subject")).toHaveProperty("value", "Draft A");
		expect(screen.getByLabelText("HTML fallback")).toHaveProperty("value", "<p>A body</p>");
		expect(screen.getByLabelText("Plain text")).toHaveProperty("value", "A plain");
		select("Subscription paused");
		expect(screen.getByLabelText("Subject")).toHaveProperty("value", "Draft B");
	});
	it("keeps a rich heading variable's casing and preserves a later literal plain-text edit", async () => {
		render(<SystemEmailTemplateSettingsClient {...sessionA} templates={customized} />);
		fireEvent.click(screen.getByRole("button", { name: "Export fixture heading" }));
		const plainText = screen.getByLabelText("Plain text");
		await waitFor(() =>
			expect(plainText).toHaveProperty("value", "Trial in {{daysRemaining}} days"),
		);
		save();
		await screen.findByText("System email template saved");
		expect(savePlatformSystemEmailTemplateMock).toHaveBeenLastCalledWith(
			expect.objectContaining({
				html: "<h2>Trial in {{daysRemaining}} days</h2>",
				plainText: "Trial in {{daysRemaining}} days",
			}),
			"session-a",
		);

		fireEvent.change(plainText, { target: { value: "CUSTOM text {{daysRemaining}}" } });
		save();
		await waitFor(() =>
			expect(savePlatformSystemEmailTemplateMock).toHaveBeenLastCalledWith(
				expect.objectContaining({ plainText: "CUSTOM text {{daysRemaining}}" }),
				"session-a",
			),
		);
	});
	it("retires Test feedback and hides the old draft when the same admin gets a new login", async () => {
		const testRequest = held<{ success: boolean }>();
		sendPlatformSystemEmailTemplateTestMock.mockReturnValueOnce(testRequest.promise);
		const editor = <SystemEmailTemplateSettingsClient {...sessionA} templates={customized} />;
		const view = render(editor);
		subject("Draft in the previous login");
		fireEvent.click(screen.getByRole("button", { name: "Send test" }));
		await waitFor(() => expect(sendPlatformSystemEmailTemplateTestMock).toHaveBeenCalledTimes(1));

		sessionState.data.session.id = "session-b";
		view.rerender(<SystemEmailTemplateSettingsClient {...sessionA} templates={customized} />);
		await act(async () => testRequest.resolve({ success: true }));

		expect(screen.queryByText("Test email sent to your account")).toBeNull();
		expect(screen.queryByRole("button", { name: "Send test" })).toBeNull();
		expect(screen.queryByDisplayValue("Draft in the previous login")).toBeNull();
		expect(sendPlatformSystemEmailTemplateTestMock).toHaveBeenCalledTimes(1);
	});
	it("uses a fresh login's server templates and keeps the outstanding Test locked until settlement", async () => {
		const request = held<{ success: boolean }>();
		sendPlatformSystemEmailTemplateTestMock.mockReturnValueOnce(request.promise);
		const view = render(<SystemEmailTemplateSettingsClient {...sessionA} templates={customized} />);
		subject("Previous login draft");
		fireEvent.click(screen.getByRole("button", { name: "Send test" }));
		await waitFor(() => expect(sendPlatformSystemEmailTemplateTestMock).toHaveBeenCalledTimes(1));

		sessionState.data.session.id = "session-b";
		view.rerender(
			<SystemEmailTemplateSettingsClient
				actorId="fixture-admin"
				sessionId="session-b"
				templates={templates}
			/>,
		);
		const sendTest = screen.getByRole("button", { name: "Send test" });
		expect(sendTest).toHaveProperty("disabled", true);
		expect(screen.getByLabelText("Subject")).toHaveProperty(
			"value",
			templates[0].definition.defaultSubject,
		);
		fireEvent.click(sendTest);
		expect(sendPlatformSystemEmailTemplateTestMock).toHaveBeenCalledTimes(1);

		await act(async () => request.resolve({ success: true }));
		expect(screen.queryByText("Test email sent to your account")).toBeNull();
		expect(sendTest).toHaveProperty("disabled", false);
		fireEvent.click(sendTest);
		expect(await screen.findByText("Test email sent to your account")).toBeTruthy();
		expect(sendPlatformSystemEmailTemplateTestMock).toHaveBeenLastCalledWith(
			expect.objectContaining({ templateKey: "billing-trial-ending" }),
			"session-b",
		);
	});
	it("validates the selected first override and focuses subject on keyboard form submission", async () => {
		render(<SystemEmailTemplateSettingsClient {...sessionA} templates={templates} />);
		subject("");
		fireEvent.submit(screen.getByRole("form", { name: "Trial ending" }));
		await waitFor(() =>
			expect(screen.getByRole("alert").textContent).toContain("Subject is required"),
		);
		expect(document.activeElement).toBe(screen.getByLabelText("Subject"));
		expect(savePlatformSystemEmailTemplateMock).not.toHaveBeenCalled();
		subject("Subject only");
		save();
		await waitFor(() =>
			expect(screen.getByRole("alert").textContent).toContain("Edit the email body"),
		);
		fireEvent.change(screen.getByLabelText("HTML fallback"), {
			target: { value: "<p>First A body</p>" },
		});
		save();
		await waitFor(() =>
			expect(savePlatformSystemEmailTemplateMock).toHaveBeenCalledWith(
				expect.objectContaining({
					templateKey: "billing-trial-ending",
					subject: "Subject only",
					html: "<p>First A body</p>",
				}),
				"session-a",
			),
		);
		select("Subscription paused");
		save();
		await waitFor(() =>
			expect(screen.getByRole("alert").textContent).toContain("Edit the email body"),
		);
		expect(savePlatformSystemEmailTemplateMock).toHaveBeenCalledTimes(1);
	});
	it("retires queued Save when selection changes before validation completes", async () => {
		render(<SystemEmailTemplateSettingsClient {...sessionA} templates={customized} />);
		save();
		select("Subscription paused");
		select("Trial ending");
		await act(async () => {});
		expect(savePlatformSystemEmailTemplateMock).not.toHaveBeenCalled();
	});
	it("locks duplicate requests, retains newer drafts and suppresses late A feedback after A-B-A", async () => {
		const request = held<{ success: boolean }>();
		savePlatformSystemEmailTemplateMock.mockReturnValueOnce(request.promise);
		render(<SystemEmailTemplateSettingsClient {...sessionA} templates={customized} />);
		subject("Activation A");
		save();
		await waitFor(() => expect(savePlatformSystemEmailTemplateMock).toHaveBeenCalledTimes(1));
		subject("Newer A");
		select("Subscription paused");
		subject("Newer B");
		save();
		select("Trial ending");
		await act(async () => request.resolve({ success: true }));
		expect(savePlatformSystemEmailTemplateMock).toHaveBeenCalledTimes(1);
		expect(screen.getByLabelText("Subject")).toHaveProperty("value", "Newer A");
		expect(screen.queryByText("System email template saved")).toBeNull();
		select("Subscription paused");
		expect(screen.getByLabelText("Subject")).toHaveProperty("value", "Newer B");
	});
	it("retains exact reset draft after cancellation, refusal and rejected transport; retry restores fallback", async () => {
		resetPlatformSystemEmailTemplateMock
			.mockResolvedValueOnce({ success: false, errors: ["Unauthorized"] })
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValueOnce({ success: true });
		render(<SystemEmailTemplateSettingsClient {...sessionA} templates={customized} />);
		subject("Exact reset draft");
		select("Reset to system template");
		expect(within(screen.getByRole("alertdialog")).getByText("Trial ending")).toBeTruthy();
		select("Cancel");
		expect(resetPlatformSystemEmailTemplateMock).not.toHaveBeenCalled();
		select("Reset to system template");
		select("Reset platform system template");
		await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Unauthorized"));
		expect(screen.getByLabelText("Subject")).toHaveProperty("value", "Exact reset draft");
		select("Reset platform system template");
		await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Could not reset"));
		expect(screen.getByLabelText("Subject")).toHaveProperty("value", "Exact reset draft");
		select("Reset platform system template");
		await waitFor(() =>
			expect(screen.getByLabelText("Subject")).toHaveProperty(
				"value",
				templates[0].definition.defaultSubject,
			),
		);
		expect(screen.getByRole("button", { name: "Reset to system template" })).toHaveProperty(
			"disabled",
			true,
		);
	});
	it("keeps reset confirmation and Escape locked until its transport settles", async () => {
		const request = held<{ success: boolean }>();
		resetPlatformSystemEmailTemplateMock.mockReturnValueOnce(request.promise);
		render(<SystemEmailTemplateSettingsClient {...sessionA} templates={customized} />);
		select("Reset to system template");
		select("Reset platform system template");
		await waitFor(() => expect(resetPlatformSystemEmailTemplateMock).toHaveBeenCalledTimes(1));
		fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape", code: "Escape" });
		expect(screen.getByRole("alertdialog")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Cancel" })).toHaveProperty("disabled", true);
		await act(async () => request.resolve({ success: false }));
	});
	it("separates Test outcomes from saving and leaves the template at Default", async () => {
		sendPlatformSystemEmailTemplateTestMock
			.mockResolvedValueOnce({ success: false, errors: ["Delivery unavailable"] })
			.mockResolvedValueOnce({ success: true });
		render(<SystemEmailTemplateSettingsClient {...sessionA} templates={templates} />);
		select("Send test");
		await waitFor(() =>
			expect(screen.getByRole("alert").textContent).toContain("Delivery unavailable"),
		);
		select("Send test");
		await waitFor(() => expect(screen.getByText("Test email sent to your account")).toBeTruthy());
		expect(savePlatformSystemEmailTemplateMock).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: "Reset to system template" })).toHaveProperty(
			"disabled",
			true,
		);
	});
	it("shows unknown initial read with real Retry instead of default and retains drafts after failed readback", async () => {
		listMock.mockRejectedValueOnce(new Error("offline"));
		render(<SystemEmailTemplateSettingsClient {...sessionA} templates={[]} initialReadError />);
		expect(screen.getByRole("alert")).toBeTruthy();
		select("Retry");
		await waitFor(() => expect(listMock).toHaveBeenCalledTimes(1));
		expect(screen.queryByLabelText("Subject")).toBeNull();
		select("Retry");
		await waitFor(() => expect(screen.getByLabelText("Subject")).toBeTruthy());
		subject("Retained after failed readback");
		listMock.mockRejectedValueOnce(new Error("offline"));
		save();
		await waitFor(() =>
			expect(screen.getByRole("alert").textContent).toContain("could not be loaded"),
		);
		expect(screen.getByLabelText("Subject")).toHaveProperty(
			"value",
			"Retained after failed readback",
		);
		select("Retry");
		await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
		expect(screen.getByLabelText("Subject")).toHaveProperty(
			"value",
			"Retained after failed readback",
		);
	});
	it("keeps the request reservation through Activity hiding and retires its feedback", async () => {
		const request = held<{ success: boolean }>();
		savePlatformSystemEmailTemplateMock.mockReturnValueOnce(request.promise);
		const view = (mode: "visible" | "hidden") => (
			<Activity mode={mode}>
				<SystemEmailTemplateSettingsClient {...sessionA} templates={customized} />
			</Activity>
		);
		const ui = render(view("visible"));
		save();
		await waitFor(() => expect(savePlatformSystemEmailTemplateMock).toHaveBeenCalledTimes(1));
		ui.rerender(view("hidden"));
		ui.rerender(view("visible"));
		save();
		expect(savePlatformSystemEmailTemplateMock).toHaveBeenCalledTimes(1);
		await act(async () => request.resolve({ success: true }));
		expect(screen.queryByText("System email template saved")).toBeNull();
		expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", false);
	});
	it("retires pending-account requests across actor A-B-A and blocks non-platform roles", async () => {
		const request = held<{ success: boolean }>();
		savePlatformSystemEmailTemplateMock.mockReturnValueOnce(request.promise);
		const view = () => <SystemEmailTemplateSettingsClient {...sessionA} templates={customized} />;
		const ui = render(view());
		save();
		await waitFor(() => expect(savePlatformSystemEmailTemplateMock).toHaveBeenCalledTimes(1));
		sessionState.isPending = true;
		ui.rerender(view());
		expect(screen.queryByLabelText("Subject")).toBeNull();
		sessionState.isPending = false;
		sessionState.data.user.id = "fixture-other";
		ui.rerender(view());
		expect(screen.queryByLabelText("Subject")).toBeNull();
		sessionState.data.user.id = "fixture-admin";
		ui.rerender(view());
		save();
		expect(savePlatformSystemEmailTemplateMock).toHaveBeenCalledTimes(1);
		await act(async () => request.resolve({ success: true }));
		expect(screen.queryByText("System email template saved")).toBeNull();
		sessionState.data.user.role = "owner";
		ui.rerender(view());
		expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
	});
});

describe("server refresh arrivals", () => {
	it("keeps a newer local draft after late old props and offers Retry for a failed refresh", async () => {
		sessionState.isPending = false;
		sessionState.data.user.id = "fixture-admin";
		sessionState.data.user.role = "admin";
		sessionState.data.session.id = "session-a";
		listMock.mockResolvedValue(
			customized.map(({ definition, override }) => ({ ...definition, override })),
		);
		const ui = render(<SystemEmailTemplateSettingsClient {...sessionA} templates={customized} />);
		subject("Newer than server arrival");
		ui.rerender(
			<SystemEmailTemplateSettingsClient {...sessionA} templates={templates} initialReadError />,
		);
		expect(screen.getByLabelText("Subject")).toHaveProperty("value", "Newer than server arrival");
		expect(screen.getByRole("alert").textContent).toContain("could not be loaded");
		select("Retry");
		await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
		expect(screen.getByLabelText("Subject")).toHaveProperty("value", "Newer than server arrival");
	});
});
