/* @vitest-environment jsdom */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Activity } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformDiagnosticsSnapshot } from "@/lib/platform-diagnostics";

const {
	viewer,
	refreshPlatformDiagnosticsActionMock,
	testPlatformKeyManagerEncryptionActionMock,
	sendPlatformDiagnosticsTestEmailActionMock,
} = vi.hoisted(() => ({
	viewer: {
		data: {
			user: { id: "platform-a", role: "admin", email: "admin@example.com" },
			session: { id: "session-a", activeOrganizationId: "org-a" },
		} as {
			user: { id: string; role: string; email: string };
			session: { id: string; activeOrganizationId: string };
		} | null,
		isPending: false,
	},
	refreshPlatformDiagnosticsActionMock: vi.fn(),
	testPlatformKeyManagerEncryptionActionMock: vi.fn(),
	sendPlatformDiagnosticsTestEmailActionMock: vi.fn(),
}));

vi.mock("@/lib/auth-client", () => ({ useSession: () => viewer }));

vi.mock("./actions", () => ({
	refreshPlatformDiagnosticsAction: refreshPlatformDiagnosticsActionMock,
	testPlatformKeyManagerEncryptionAction: testPlatformKeyManagerEncryptionActionMock,
	sendPlatformDiagnosticsTestEmailAction: sendPlatformDiagnosticsTestEmailActionMock,
}));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, defaultValue?: string, params?: Record<string, string>) => {
			let value = defaultValue ?? _key;
			for (const [param, replacement] of Object.entries(params ?? {})) {
				value = value.replace(`{${param}}`, replacement);
			}
			return value;
		},
	}),
}));

vi.mock("@/components/ui/badge", () => ({
	Badge: ({ children, ...props }: React.HTMLAttributes<HTMLSpanElement>) => (
		<span {...props}>{children}</span>
	),
}));

vi.mock("@/components/ui/button", () => ({
	Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
		<button {...props}>{children}</button>
	),
}));

vi.mock("@/components/ui/card", () => ({
	Card: ({ children, ...props }: React.HTMLAttributes<HTMLElement>) => (
		<section {...props}>{children}</section>
	),
	CardContent: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
		<div {...props}>{children}</div>
	),
	CardDescription: ({ children, ...props }: React.HTMLAttributes<HTMLParagraphElement>) => (
		<p {...props}>{children}</p>
	),
	CardHeader: ({ children, ...props }: React.HTMLAttributes<HTMLElement>) => (
		<header {...props}>{children}</header>
	),
	CardTitle: ({ children, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => (
		<h2 {...props}>{children}</h2>
	),
}));

vi.mock("@/navigation", () => ({
	Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
		<a href={href}>{children}</a>
	),
}));

function snapshot(
	overrides: Partial<PlatformDiagnosticsSnapshot> = {},
): PlatformDiagnosticsSnapshot {
	return {
		fetchedAt: "2026-05-10T12:00:00.000Z",
		overallStatus: "healthy",
		secretStoreProvider: "scaleway",
		configuration: [
			{
				title: "Billing",
				status: "disabled",
				value: "Disabled",
				description: "Runtime value of BILLING_ENABLED.",
			},
		],
		health: [
			{
				title: "Database",
				status: "healthy",
				value: "Connected",
				description: "Lightweight read against system configuration storage.",
			},
		],
		recommendedActions: [],
		...overrides,
	};
}

import { DiagnosticsClient } from "./diagnostics-client";

describe("DiagnosticsClient", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		viewer.data = {
			user: { id: "platform-a", role: "admin", email: "admin@example.com" },
			session: { id: "session-a", activeOrganizationId: "org-a" },
		};
		viewer.isPending = false;
	});

	it("denies an organization admin without global platform authority", () => {
		if (viewer.data) viewer.data.user.role = "user";
		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		expect(screen.queryByText("Connected")).toBeNull();
		expect(screen.queryByLabelText("SMTP password")).toBeNull();
		expect(screen.queryByRole("button", { name: "Refresh diagnostics" })).toBeNull();
	});

	it("withholds a different session's first snapshot and keeps the draft when current evidence arrives", () => {
		if (viewer.data) viewer.data.session.id = "session-b";
		const view = render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminUserId="platform-a"
				adminSessionId="session-a"
			/>,
		);
		expect(screen.queryByText("Connected")).toBeNull();
		expect(screen.queryByRole("button", { name: "Test encryption" })).toBeNull();
		expect(screen.getByRole("button", { name: "Refresh diagnostics" })).toBeTruthy();

		const recipient = screen.getByLabelText<HTMLInputElement>(/recipient email/i);
		fireEvent.change(recipient, { target: { value: "draft@example.test" } });
		const current = snapshot({
			health: [{ title: "Database", status: "healthy", value: "Current connection" }],
		});
		view.rerender(
			<DiagnosticsClient
				initialSnapshot={current}
				adminUserId="platform-a"
				adminSessionId="session-b"
			/>,
		);
		expect(screen.getByText("Current connection")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Test encryption" })).toBeTruthy();
		expect(screen.getByLabelText<HTMLInputElement>(/recipient email/i).value).toBe(
			"draft@example.test",
		);
	});

	it("retires a late refresh across actor scope changes and requires a fresh read after returning", async () => {
		let finish!: (value: unknown) => void;
		refreshPlatformDiagnosticsActionMock.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const view = render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Refresh diagnostics" }));
		if (viewer.data) viewer.data.session.activeOrganizationId = "org-b";
		view.rerender(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		if (viewer.data) viewer.data.session.activeOrganizationId = "org-a";
		view.rerender(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		await act(async () =>
			finish({
				success: true,
				data: snapshot({ health: [{ title: "Retired result", status: "healthy", value: "late" }] }),
			}),
		);
		expect(screen.queryByText("Retired result")).toBeNull();
		expect(screen.queryByText("Connected")).toBeNull();
		expect(
			screen.getByText(
				"Diagnostics have not been loaded for this session. Refresh to inspect current evidence.",
			),
		).toBeTruthy();
	});

	it("keeps an unsettled email reservation through Activity retirement and ignores retired feedback", async () => {
		let finish!: (value: unknown) => void;
		sendPlatformDiagnosticsTestEmailActionMock.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const content = (
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>
		);
		const view = render(<Activity mode="visible">{content}</Activity>);
		fireEvent.click(screen.getByRole("button", { name: "Send test email" }));
		await waitFor(() => expect(sendPlatformDiagnosticsTestEmailActionMock).toHaveBeenCalledOnce());
		view.rerender(<Activity mode="hidden">{content}</Activity>);
		view.rerender(<Activity mode="visible">{content}</Activity>);
		fireEvent.click(screen.getByRole("button", { name: "Send test email" }));
		expect(sendPlatformDiagnosticsTestEmailActionMock).toHaveBeenCalledOnce();
		await act(async () => finish({ success: true, data: { recipient: "retired@example.test" } }));
		expect(screen.queryByText(/Test email sent to/)).toBeNull();
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Send test email" })).toHaveProperty(
				"disabled",
				false,
			),
		);
	});

	it("renders the initial diagnostics snapshot", () => {
		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);

		expect(screen.getByText("Deployment Diagnostics")).toBeTruthy();
		expect(screen.getAllByText("Healthy").length).toBeGreaterThan(0);
		expect(screen.getByText("Billing")).toBeTruthy();
		expect(screen.getAllByText("Disabled").length).toBeGreaterThan(0);
		expect(screen.getByText("Database")).toBeTruthy();
		expect(screen.getByText("Connected")).toBeTruthy();
	});

	it("keeps admitted content during a retained-session refetch and starts unknown without evidence", () => {
		viewer.isPending = true;
		const view = render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		expect(screen.getByText("Connected")).toBeTruthy();
		view.unmount();
		render(
			<DiagnosticsClient
				initialSnapshot={null}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		expect(screen.getByText("Unknown")).toBeTruthy();
		expect(screen.queryByText("Connected")).toBeNull();
	});

	it("distinguishes empty evidence from disabled configuration", () => {
		render(
			<DiagnosticsClient
				initialSnapshot={snapshot({ configuration: [], health: [] })}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		expect(screen.getAllByText("No diagnostic evidence was returned.")).toHaveLength(2);
	});

	it("reserves refresh immediately and keeps evidence while pending", async () => {
		let finish!: (value: unknown) => void;
		refreshPlatformDiagnosticsActionMock.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		const refresh = screen.getByRole("button", { name: "Refresh diagnostics" });
		fireEvent.click(refresh);
		fireEvent.click(refresh);
		expect(refresh).toHaveProperty("disabled", true);
		expect(screen.getByText("Connected")).toBeTruthy();
		expect(refreshPlatformDiagnosticsActionMock).toHaveBeenCalledOnce();
		await act(async () => finish({ success: false, error: "Refused safely" }));
		expect(screen.getByText("Refused safely")).toBeTruthy();
	});

	it("recovers a refused test with its draft and previous successful outcome retained", async () => {
		sendPlatformDiagnosticsTestEmailActionMock.mockResolvedValueOnce({
			success: true,
			data: { recipient: "recovered@example.test" },
		});
		sendPlatformDiagnosticsTestEmailActionMock.mockRejectedValueOnce(
			new Error("synthetic-private-marker"),
		);
		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		const recipient = screen.getByLabelText("Recipient email");
		fireEvent.change(recipient, { target: { value: "recovered@example.test" } });
		const send = screen.getByRole("button", { name: "Send test email" });
		fireEvent.click(send);
		fireEvent.click(send);
		await waitFor(() =>
			expect(screen.getByText("Test email sent to recovered@example.test.")).toBeTruthy(),
		);
		expect(sendPlatformDiagnosticsTestEmailActionMock).toHaveBeenCalledOnce();
		fireEvent.click(send);
		await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
		expect(recipient).toHaveProperty("value", "recovered@example.test");
		expect(screen.getByText("Test email sent to recovered@example.test.")).toBeTruthy();
		expect(document.body.textContent?.includes("synthetic-private-marker")).toBe(false);
	});

	it("defaults the email test recipient to the signed-in admin email", () => {
		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);

		expect(screen.getByLabelText("Recipient email")).toHaveProperty("value", "admin@example.com");
	});

	it("validates the recipient inline and focuses it without sending or clearing the draft", async () => {
		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		const recipient = screen.getByLabelText("Recipient email");
		fireEvent.change(recipient, { target: { value: "invalid" } });
		fireEvent.click(screen.getByRole("button", { name: "Send test email" }));
		await waitFor(() => expect(recipient.getAttribute("aria-invalid")).toBe("true"));
		await waitFor(() => expect(document.activeElement).toBe(recipient));
		expect(recipient).toHaveProperty("value", "invalid");
		expect(sendPlatformDiagnosticsTestEmailActionMock).not.toHaveBeenCalled();
	});

	it("submits the DOM activation snapshot even when the draft changes before queued validation settles", async () => {
		sendPlatformDiagnosticsTestEmailActionMock.mockResolvedValue({
			success: false,
			error: "Refused safely",
		});
		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		const field = screen.getByLabelText("Recipient email");
		fireEvent.change(field, { target: { value: "activation@example.test" } });
		const element = field.closest("form");
		if (!element) throw new Error("Expected the email test form");
		fireEvent.submit(element);
		fireEvent.change(field, { target: { value: "later@example.test" } });
		await waitFor(() =>
			expect(sendPlatformDiagnosticsTestEmailActionMock).toHaveBeenCalledWith({
				to: "activation@example.test",
				smtpOverride: undefined,
			}),
		);
	});

	it("does not submit a queued validation after Activity retires its activation", async () => {
		const content = (
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>
		);
		const view = render(<Activity mode="visible">{content}</Activity>);
		fireEvent.click(screen.getByRole("button", { name: "Send test email" }));
		view.rerender(<Activity mode="hidden">{content}</Activity>);
		await act(async () => {});
		expect(sendPlatformDiagnosticsTestEmailActionMock).not.toHaveBeenCalled();
	});

	it("keeps item status labels accessible when the visual label is hidden", () => {
		const { container } = render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);

		const hiddenStatusLabels = Array.from(container.querySelectorAll(".sr-only")).map(
			(element) => element.textContent,
		);

		expect(hiddenStatusLabels).toContain("Disabled");
		expect(hiddenStatusLabels).toContain("Healthy");
	});

	it("refreshes the snapshot when the refresh action succeeds", async () => {
		refreshPlatformDiagnosticsActionMock.mockResolvedValue({
			success: true,
			data: snapshot({
				fetchedAt: "2026-05-10T12:05:00.000Z",
				overallStatus: "warning",
				recommendedActions: ["Check Redis connectivity and worker queue configuration."],
				health: [
					{
						title: "Queue / Redis",
						status: "warning",
						value: "Unavailable",
						description: "BullMQ queue connectivity check.",
					},
				],
			}),
		});

		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Refresh diagnostics" }));

		await waitFor(() => expect(screen.getAllByText("Warning").length).toBeGreaterThan(0));
		const diagnosticsStatus = screen
			.getAllByRole("status")
			.find((element) => element.textContent?.includes("Diagnostics status"));
		expect(diagnosticsStatus?.getAttribute("aria-live")).toBe("polite");
		expect(diagnosticsStatus?.textContent).toContain("Warning");
		expect(diagnosticsStatus?.textContent).toContain("2026-05-10T12:05:00.000Z");
		expect(screen.getByText("Queue / Redis")).toBeTruthy();
		expect(screen.getByText("Unavailable")).toBeTruthy();
		expect(
			screen.getByText("Check Redis connectivity and worker queue configuration."),
		).toBeTruthy();
	});

	it("keeps the previous snapshot visible when refresh fails", async () => {
		refreshPlatformDiagnosticsActionMock.mockResolvedValue({
			success: false,
			error: "Platform admin access required",
		});

		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Refresh diagnostics" }));

		await waitFor(() => expect(screen.getByText("Platform admin access required")).toBeTruthy());
		expect(screen.getByText("Database")).toBeTruthy();
		expect(screen.getByText("Connected")).toBeTruthy();
	});

	it("recovers a rejected refresh locally without replacing evidence or the email draft", async () => {
		refreshPlatformDiagnosticsActionMock.mockRejectedValueOnce(
			new Error("synthetic transport failure"),
		);
		refreshPlatformDiagnosticsActionMock.mockResolvedValueOnce({ success: true, data: snapshot() });
		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		fireEvent.change(screen.getByLabelText("Recipient email"), {
			target: { value: "recovery@example.test" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Refresh diagnostics" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy());
		expect(screen.getByText("Connected")).toBeTruthy();
		expect(screen.getByLabelText("Recipient email")).toHaveProperty(
			"value",
			"recovery@example.test",
		);
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		await waitFor(() => expect(screen.queryByRole("button", { name: "Retry" })).toBeNull());
	});

	it("sends a test email to the edited recipient and shows success", async () => {
		sendPlatformDiagnosticsTestEmailActionMock.mockResolvedValue({
			success: true,
			data: { recipient: "ops@example.com", messageId: "msg_123" },
		});
		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);

		fireEvent.change(screen.getByLabelText("Recipient email"), {
			target: { value: "ops@example.com" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Send test email" }));

		await waitFor(() =>
			expect(screen.getByText("Test email sent to ops@example.com.")).toBeTruthy(),
		);
		expect(screen.getByText("Message ID: msg_123")).toBeTruthy();
		expect(sendPlatformDiagnosticsTestEmailActionMock).toHaveBeenCalledWith({
			to: "ops@example.com",
		});
	});

	it("submits temporary SMTP override settings when provided", async () => {
		sendPlatformDiagnosticsTestEmailActionMock.mockResolvedValue({
			success: true,
			data: { recipient: "ops@example.com", messageId: "override-msg" },
		});
		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);

		fireEvent.change(screen.getByLabelText("Recipient email"), {
			target: { value: "ops@example.com" },
		});
		fireEvent.change(screen.getByLabelText("SMTP host"), {
			target: { value: "smtp.example.com" },
		});
		fireEvent.change(screen.getByLabelText("SMTP port"), {
			target: { value: "587" },
		});
		fireEvent.change(screen.getByLabelText("SMTP username"), {
			target: { value: "smtp-user" },
		});
		fireEvent.change(screen.getByLabelText("SMTP password"), {
			target: { value: "smtp-password" },
		});
		fireEvent.change(screen.getByLabelText("From email"), {
			target: { value: "noreply@example.com" },
		});
		fireEvent.change(screen.getByLabelText("From name"), {
			target: { value: "Z8 Ops" },
		});
		fireEvent.change(screen.getByLabelText("IP mode"), {
			target: { value: "ipv4" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Send test email" }));

		await waitFor(() =>
			expect(screen.getByText("Test email sent to ops@example.com.")).toBeTruthy(),
		);
		expect(sendPlatformDiagnosticsTestEmailActionMock).toHaveBeenCalledWith({
			to: "ops@example.com",
			smtpOverride: {
				host: "smtp.example.com",
				port: 587,
				username: "smtp-user",
				password: "smtp-password",
				fromEmail: "noreply@example.com",
				fromName: "Z8 Ops",
				secure: true,
				requireTls: true,
				ipMode: "ipv4",
			},
		});
	});

	it("omits the temporary SMTP override from name when blank", async () => {
		sendPlatformDiagnosticsTestEmailActionMock.mockResolvedValue({
			success: true,
			data: { recipient: "ops@example.com", messageId: "override-msg" },
		});
		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);

		fireEvent.change(screen.getByLabelText("Recipient email"), {
			target: { value: "ops@example.com" },
		});
		fireEvent.change(screen.getByLabelText("SMTP host"), {
			target: { value: "smtp.example.com" },
		});
		fireEvent.change(screen.getByLabelText("From email"), {
			target: { value: "noreply@example.com" },
		});
		fireEvent.change(screen.getByLabelText("SMTP username"), {
			target: { value: "synthetic-user" },
		});
		fireEvent.change(screen.getByLabelText("SMTP password"), {
			target: { value: "synthetic-password" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Send test email" }));

		await waitFor(() =>
			expect(screen.getByText("Test email sent to ops@example.com.")).toBeTruthy(),
		);
		expect(sendPlatformDiagnosticsTestEmailActionMock).toHaveBeenCalledWith({
			to: "ops@example.com",
			smtpOverride: {
				host: "smtp.example.com",
				port: 587,
				username: "synthetic-user",
				password: "synthetic-password",
				fromEmail: "noreply@example.com",
				secure: true,
				requireTls: true,
				ipMode: "auto",
			},
		});
		const [{ smtpOverride }] = sendPlatformDiagnosticsTestEmailActionMock.mock.calls[0];
		expect(Object.hasOwn(smtpOverride, "fromName")).toBe(false);
	});

	it("shows an inline error when the email test fails", async () => {
		sendPlatformDiagnosticsTestEmailActionMock.mockResolvedValue({
			success: false,
			error: "Failed to send test email.",
		});
		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Send test email" }));

		await waitFor(() => expect(screen.getByText("Failed to send test email.")).toBeTruthy());
		expect(screen.getByRole("alert").getAttribute("aria-live")).toBe("polite");
	});

	it("renders the Scaleway Key Manager encryption test card", () => {
		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);

		expect(screen.getByText("Scaleway Key Manager Encryption")).toBeTruthy();
		expect(screen.getByText("Run an end-to-end platform key encrypt/decrypt test.")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Test encryption" })).toBeTruthy();
	});

	it("hides the Scaleway Key Manager encryption test card for Vault secret store deployments", () => {
		render(
			<DiagnosticsClient
				initialSnapshot={snapshot({ secretStoreProvider: "vault" })}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);

		expect(screen.queryByText("Scaleway Key Manager Encryption")).toBeNull();
		expect(screen.queryByRole("button", { name: "Test encryption" })).toBeNull();
	});

	it("runs the platform key manager encryption test and renders the successful result", async () => {
		testPlatformKeyManagerEncryptionActionMock.mockResolvedValue({
			success: true,
			data: {
				input: "Ada Lovelace",
				output: "Ada Lovelace",
				matches: true,
				ciphertextPreview: "ciphertext-value",
				platformKeyId: "key-created",
				keyStatus: "created",
			},
		});

		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Test encryption" }));

		await waitFor(() => expect(screen.getByText("Input and output match")).toBeTruthy());
		expect(screen.getAllByText("Ada Lovelace")).toHaveLength(2);
		expect(screen.getByText("key-created")).toBeTruthy();
		expect(screen.getByText("Created new platform key")).toBeTruthy();
		expect(screen.getByText("ciphertext-value")).toBeTruthy();
	});

	it("shows an inline error when the encryption test fails", async () => {
		testPlatformKeyManagerEncryptionActionMock.mockResolvedValue({
			success: false,
			error: "Scaleway Key Manager request failed",
		});

		render(
			<DiagnosticsClient
				initialSnapshot={snapshot()}
				adminSessionId="session-a"
				adminUserId="platform-a"
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Test encryption" }));

		await waitFor(() =>
			expect(screen.getByText("Scaleway Key Manager request failed")).toBeTruthy(),
		);
		expect(screen.getByRole("alert").getAttribute("aria-live")).toBe("polite");
	});
});
