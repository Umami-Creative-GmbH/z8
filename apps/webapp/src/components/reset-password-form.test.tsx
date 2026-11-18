/* @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Activity, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	resetPassword: vi.fn(),
	searchParams: new URLSearchParams("token=reset-token"),
}));

vi.mock("next/navigation", () => ({
	useSearchParams: () => mocks.searchParams,
}));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({
		t: (_key: string, fallback: string) => fallback,
	}),
}));

vi.mock("@/lib/auth/auth-page-client", () => ({
	authPageClient: { resetPassword: mocks.resetPassword },
}));

vi.mock("@/navigation", () => ({
	Link: ({ children, href }: { children: ReactNode; href: string }) => (
		<a href={href}>{children}</a>
	),
}));

import { DomainAuthProvider } from "@/lib/auth/domain-auth-context";
import { DEFAULT_AUTH_CONFIG, DEFAULT_BRANDING } from "@/lib/domain/types";
import { ResetPasswordForm } from "./reset-password-form";

function submit() {
	const form = screen.getByLabelText("New Password").closest("form");
	if (!form) throw new Error("Reset form missing");
	fireEvent.submit(form);
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

function fillPasswordFields(password: string, confirmation: string) {
	fireEvent.change(screen.getByLabelText("New Password"), {
		target: { value: password },
	});
	fireEvent.change(screen.getByLabelText("Confirm New Password"), {
		target: { value: confirmation },
	});
}

function activityForm(mode: "visible" | "hidden") {
	return (
		<Activity mode={mode}>
			<ResetPasswordForm />
		</Activity>
	);
}

describe("ResetPasswordForm", () => {
	afterEach(cleanup);
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.searchParams = new URLSearchParams("token=reset-token");
		mocks.resetPassword.mockResolvedValue({ error: null });
	});
	it("replaces a completed token view with a fresh editor when the token changes", async () => {
		const view = render(<ResetPasswordForm />);
		fillPasswordFields("Password1234", "Password1234");
		submit();
		await screen.findByText("Password reset successful");
		mocks.searchParams = new URLSearchParams("token=another-opaque-value");
		view.rerender(<ResetPasswordForm />);
		expect(screen.getByLabelText("New Password")).toHaveProperty("value", "");
		expect(screen.queryByText("Password reset successful")).toBeNull();
	});

	it.each(["", "token=", "error=INVALID_TOKEN", "token=present&error=INVALID_TOKEN"])(
		"offers focused generic link recovery for %s",
		(query) => {
			mocks.searchParams = new URLSearchParams(query);
			render(<ResetPasswordForm />);
			expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Invalid reset link");
			expect(document.activeElement).toBe(screen.getByRole("alert"));
			expect(
				screen.getByRole("link", { name: "Request a new reset link" }).getAttribute("href"),
			).toBe("/forgot-password");
			expect(screen.queryByLabelText("New Password")).toBeNull();
			expect(mocks.resetPassword).not.toHaveBeenCalled();
		},
	);

	it("focuses confirmation, preserves the policy and independently reveals passwords", async () => {
		render(<ResetPasswordForm />);
		fillPasswordFields("Password1234", "different");
		submit();
		await waitFor(() =>
			expect(document.activeElement).toBe(screen.getByLabelText("Confirm New Password")),
		);
		fireEvent.click(screen.getAllByRole("button", { name: "Show password" })[0]);
		expect(screen.getByLabelText("New Password")).toHaveProperty("type", "text");
		expect(screen.getByLabelText("Confirm New Password")).toHaveProperty("type", "password");
		expect(screen.getByText("12+ characters")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
		expect(screen.getByLabelText("New Password")).toHaveProperty("type", "password");
	});

	it.each(["refusal", "transport"])(
		"retains both exact drafts after %s and permits retry",
		async (kind) => {
			if (kind === "refusal")
				mocks.resetPassword.mockResolvedValueOnce({
					error: { code: "REFUSED", message: "Try again" },
				});
			else mocks.resetPassword.mockRejectedValueOnce(new Error("private transport details"));
			render(<ResetPasswordForm />);
			fillPasswordFields("Password1234", "Password1234");
			submit();
			await screen.findByRole("alert");
			expect(screen.getByLabelText("New Password")).toHaveProperty("value", "Password1234");
			expect(screen.getByLabelText("Confirm New Password")).toHaveProperty("value", "Password1234");
			expect(screen.queryByText("private transport details")).toBeNull();
			submit();
			await screen.findByText("Password reset successful");
			expect(document.activeElement).toBe(screen.getByRole("status"));
			expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/sign-in");
		},
	);

	it("keeps a settled refusal and the editable draft when the form is shown again", async () => {
		mocks.resetPassword.mockResolvedValueOnce({ error: { code: "REFUSED", message: "Try again" } });
		const view = render(activityForm("visible"));
		fillPasswordFields("Password1234", "Password1234");
		submit();
		const refusal = (await screen.findByRole("alert")).textContent;
		await screen.findByRole("button", { name: "Reset Password" });

		view.rerender(activityForm("hidden"));
		view.rerender(activityForm("visible"));

		expect(screen.getByRole("alert").textContent).toBe(refusal);
		expect(screen.queryByText(/previous reset request may have completed/)).toBeNull();
		expect(screen.getByLabelText("New Password")).toHaveProperty("value", "Password1234");
		expect(screen.getByLabelText("Confirm New Password")).toHaveProperty("value", "Password1234");
		expect(mocks.resetPassword).toHaveBeenCalledOnce();
		submit();
		await screen.findByText("Password reset successful");
		expect(mocks.resetPassword).toHaveBeenCalledTimes(2);
	});

	it("clears pending uncertainty when an interrupted request returns an explicit refusal", async () => {
		const held = deferred<{ error: { code: string; message: string } }>();
		mocks.resetPassword.mockReturnValueOnce(held.promise);
		const view = render(activityForm("visible"));
		fillPasswordFields("Password1234", "Password1234");
		submit();
		await waitFor(() => expect(mocks.resetPassword).toHaveBeenCalledOnce());

		view.rerender(activityForm("hidden"));
		view.rerender(activityForm("visible"));
		expect(screen.getByText(/previous reset request may have completed/)).toBeTruthy();
		await act(async () => held.resolve({ error: { code: "REFUSED", message: "Try again" } }));

		expect(screen.queryByText(/previous reset request may have completed/)).toBeNull();
		expect(screen.queryByText("Password reset successful")).toBeNull();
		expect(screen.getByRole("button", { name: "Reset Password" })).toBeTruthy();
		expect(screen.getByLabelText("New Password")).toHaveProperty("value", "Password1234");
		expect(screen.getByLabelText("Confirm New Password")).toHaveProperty("value", "Password1234");
	});

	it("keeps the uncertainty notice after a dispatched transport failure", async () => {
		mocks.resetPassword.mockRejectedValueOnce(new Error("private transport details"));
		const view = render(activityForm("visible"));
		fillPasswordFields("Password1234", "Password1234");
		submit();
		await screen.findByRole("alert");

		view.rerender(activityForm("hidden"));
		view.rerender(activityForm("visible"));

		expect(screen.getByText(/previous reset request may have completed/)).toBeTruthy();
		expect(screen.queryByText("private transport details")).toBeNull();
		expect(mocks.resetPassword).toHaveBeenCalledOnce();
	});

	it.each([408, 503, 504])(
		"keeps uncertainty after a resumed request receives HTTP %i",
		async (status) => {
			const held = deferred<{ error: { status: number; message: string } }>();
			mocks.resetPassword.mockReturnValueOnce(held.promise);
			const view = render(activityForm("visible"));
			fillPasswordFields("Password1234", "Password1234");
			submit();
			await waitFor(() => expect(mocks.resetPassword).toHaveBeenCalledOnce());
			view.rerender(activityForm("hidden"));
			view.rerender(activityForm("visible"));

			await act(async () => held.resolve({ error: { status, message: "Gateway diagnostic" } }));

			expect(screen.getByText(/previous reset request may have completed/)).toBeTruthy();
			expect(screen.queryByText("Gateway diagnostic")).toBeNull();
			expect(screen.getByRole("button", { name: "Reset Password" })).toBeTruthy();
			expect(screen.getByLabelText("New Password")).toHaveProperty("value", "Password1234");
			expect(screen.getByLabelText("Confirm New Password")).toHaveProperty("value", "Password1234");
		},
	);

	it("uses generic feedback for a server failure returned while the form is visible", async () => {
		mocks.resetPassword.mockResolvedValueOnce({
			error: { status: 502, message: "Gateway diagnostic" },
		});
		render(activityForm("visible"));
		fillPasswordFields("Password1234", "Password1234");
		submit();

		expect((await screen.findByRole("alert")).textContent).toBe(
			"An error occurred. Please try again.",
		);
		expect(screen.getByText(/previous reset request may have completed/)).toBeTruthy();
		expect(screen.queryByText("Gateway diagnostic")).toBeNull();
	});

	it("turns an actual invalid-token refusal into focused new-link recovery", async () => {
		mocks.resetPassword.mockResolvedValue({
			error: { code: "INVALID_TOKEN", message: "Invalid token" },
		});
		render(<ResetPasswordForm />);
		fillPasswordFields("Password1234", "Password1234");
		submit();
		await screen.findByText("Invalid reset link");
		expect(document.activeElement).toBe(screen.getByRole("alert"));
		expect(screen.queryByLabelText("New Password")).toBeNull();
	});

	it("reserves native duplicate activations before validation and while pending", async () => {
		const held = deferred<{ error: null }>();
		mocks.resetPassword.mockReturnValue(held.promise);
		render(<ResetPasswordForm />);
		fillPasswordFields("Password1234", "Password1234");
		submit();
		submit();
		await waitFor(() => expect(mocks.resetPassword).toHaveBeenCalledOnce());
		submit();
		expect(screen.getByLabelText("New Password")).toHaveProperty("disabled", true);
		expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy();
		expect(mocks.resetPassword).toHaveBeenCalledOnce();
		await act(async () => held.resolve({ error: null }));
		await screen.findByText("Password reset successful");
	});

	it("captures the activation password before queued TanStack validation", async () => {
		render(<ResetPasswordForm />);
		fillPasswordFields("Password1234", "Password1234");
		submit();
		// A queued DOM update cannot replace the payload that the person activated.
		fillPasswordFields("Different12345", "Different12345");
		await waitFor(() =>
			expect(mocks.resetPassword).toHaveBeenCalledWith({
				newPassword: "Password1234",
				token: "reset-token",
			}),
		);
	});

	it.each(["queued", "dispatched"])("retires %s token A to B to A work", async (stage) => {
		const held = deferred<{ error: null }>();
		mocks.resetPassword.mockReturnValueOnce(held.promise);
		const view = render(<ResetPasswordForm />);
		fillPasswordFields("Password1234", "Password1234");
		submit();
		if (stage === "dispatched")
			await waitFor(() => expect(mocks.resetPassword).toHaveBeenCalledOnce());
		mocks.searchParams = new URLSearchParams("token=second");
		view.rerender(<ResetPasswordForm />);
		mocks.searchParams = new URLSearchParams("token=reset-token");
		view.rerender(<ResetPasswordForm />);
		await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
		if (stage === "queued") expect(mocks.resetPassword).not.toHaveBeenCalled();
		await act(async () => held.resolve({ error: null }));
		expect(screen.queryByText("Password reset successful")).toBeNull();
		expect(screen.getByLabelText("New Password")).toHaveProperty("value", "");
	});

	it("keeps domain branding separate from the account authorized by the opaque token", async () => {
		render(
			<DomainAuthProvider
				domainContext={{
					organizationId: "brand-only",
					domain: "brand.example.test",
					authConfig: DEFAULT_AUTH_CONFIG,
					branding: { ...DEFAULT_BRANDING, appName: "Recovery workspace", primaryColor: "#2563eb" },
					socialOAuthConfigured: { google: false, github: false, linkedin: false, apple: false },
					turnstile: { enabled: false, isEnterprise: false, siteKey: null },
				}}
			>
				<ResetPasswordForm />
			</DomainAuthProvider>,
		);
		expect(screen.getByText("Recovery workspace")).toBeTruthy();
		fillPasswordFields("Password1234", "Password1234");
		submit();
		await waitFor(() =>
			expect(mocks.resetPassword).toHaveBeenCalledWith({
				newPassword: "Password1234",
				token: "reset-token",
			}),
		);
	});

	it("captures the password at activation before queued validation", async () => {
		render(<ResetPasswordForm />);
		fillPasswordFields("Password1234", "Password1234");
		submit();
		// Public events while TanStack's submission continuation is queued.
		fillPasswordFields("Different1234", "Different1234");
		await waitFor(() =>
			expect(mocks.resetPassword).toHaveBeenCalledWith({
				newPassword: "Password1234",
				token: "reset-token",
			}),
		);
	});

	it("retires queued submission when its token leaves and returns", async () => {
		const view = render(<ResetPasswordForm />);
		fillPasswordFields("Password1234", "Password1234");
		submit();
		mocks.searchParams = new URLSearchParams("token=second");
		view.rerender(<ResetPasswordForm />);
		mocks.searchParams = new URLSearchParams("token=reset-token");
		view.rerender(<ResetPasswordForm />);
		await act(async () => new Promise((done) => setTimeout(done, 30)));
		expect(mocks.resetPassword).not.toHaveBeenCalled();
		expect(screen.getByLabelText("New Password")).toHaveProperty("value", "");
		fillPasswordFields("Different1234", "Different1234");
		submit();
		await waitFor(() =>
			expect(mocks.resetPassword).toHaveBeenCalledWith({
				newPassword: "Different1234",
				token: "reset-token",
			}),
		);
	});

	it("does not display stale completion in a replacement token editor", async () => {
		const held = deferred<{ error: null }>();
		mocks.resetPassword.mockReturnValue(held.promise);
		const view = render(<ResetPasswordForm />);
		fillPasswordFields("Password1234", "Password1234");
		submit();
		await waitFor(() => expect(mocks.resetPassword).toHaveBeenCalledOnce());
		mocks.searchParams = new URLSearchParams("token=second");
		view.rerender(<ResetPasswordForm />);
		fillPasswordFields("Different1234", "Different1234");
		submit();
		expect(mocks.resetPassword).toHaveBeenCalledOnce();
		await act(async () => held.resolve({ error: null }));
		expect(screen.queryByText("Password reset successful")).toBeNull();
		expect(screen.getByLabelText("New Password")).toHaveProperty("value", "Different1234");
	});

	it.each(["queued", "dispatched"])(
		"retires %s Activity work without implying server rollback",
		async (stage) => {
			const held = deferred<{ error: null }>();
			mocks.resetPassword.mockReturnValue(held.promise);
			const view = render(activityForm("visible"));
			fillPasswordFields("Password1234", "Password1234");
			submit();
			if (stage === "dispatched")
				await waitFor(() => expect(mocks.resetPassword).toHaveBeenCalledOnce());
			view.rerender(activityForm("hidden"));
			view.rerender(activityForm("visible"));
			await act(async () => new Promise((done) => setTimeout(done, 30)));
			if (stage === "queued") expect(mocks.resetPassword).not.toHaveBeenCalled();
			else {
				expect(screen.getByText(/previous reset request may have completed/)).toBeTruthy();
				submit();
				expect(mocks.resetPassword).toHaveBeenCalledOnce();
			}
			await act(async () => held.resolve({ error: null }));
			expect(screen.queryByText("Password reset successful")).toBeNull();
			expect(screen.getByLabelText("New Password")).toHaveProperty("value", "Password1234");
		},
	);

	it("shows password and confirmation validation errors", async () => {
		render(<ResetPasswordForm />);
		fillPasswordFields("short", "different");

		fireEvent.click(screen.getByRole("button", { name: "Reset Password" }));

		expect(await screen.findByText("Password must be at least 12 characters")).toBeTruthy();
		expect(screen.getByText("Passwords do not match")).toBeTruthy();
		expect(mocks.resetPassword).not.toHaveBeenCalled();
		await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("New Password")));
	});

	it("submits the new password and shows the success state", async () => {
		render(<ResetPasswordForm />);
		fillPasswordFields("Password1234", "Password1234");

		fireEvent.click(screen.getByRole("button", { name: "Reset Password" }));

		await waitFor(() => {
			expect(mocks.resetPassword).toHaveBeenCalledWith({
				newPassword: "Password1234",
				token: "reset-token",
			});
		});
		expect(await screen.findByText("Password reset successful")).toBeTruthy();
	});

	it("submits corrected values without requiring another blur", async () => {
		render(<ResetPasswordForm />);
		const passwordInput = screen.getByLabelText("New Password");
		const confirmationInput = screen.getByLabelText("Confirm New Password");

		fillPasswordFields("short", "different");
		fireEvent.blur(passwordInput);
		fireEvent.blur(confirmationInput);
		expect(await screen.findByText("Password must be at least 12 characters")).toBeTruthy();

		fillPasswordFields("Password1234", "Password1234");
		fireEvent.click(screen.getByRole("button", { name: "Reset Password" }));

		await waitFor(() => {
			expect(mocks.resetPassword).toHaveBeenCalledTimes(1);
		});
	});
});
