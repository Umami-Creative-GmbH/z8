/* @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type AvatarDirectory,
	type AvatarIdentityMap,
	createAvatarDirectory,
} from "@/lib/avatar/avatar-directory";
import { AvatarDirectoryContext } from "@/lib/avatar/use-avatar-identity";
import { UserAvatar } from "./user-avatar";

vi.mock("@/lib/avatar", () => ({
	generateAvatarDataUri: vi.fn(({ seed }: { seed: string }) => `data:image/svg+xml,${seed}`),
	getInitials: vi.fn((name?: string | null) => (name ? name.slice(0, 2).toUpperCase() : "?")),
}));

type LoadingStatus = "idle" | "loading" | "loaded" | "error";

// The real image only appears once the browser loaded it, which jsdom never
// does. This one is always drawn; its load and error events stand in for the
// browser's outcome.
vi.mock("@/components/ui/avatar", () => ({
	Avatar: ({ children, ...props }: React.HTMLAttributes<HTMLSpanElement>) => (
		<span data-slot="avatar" {...props}>
			{children}
		</span>
	),
	AvatarFallback: ({ children, ...props }: React.HTMLAttributes<HTMLSpanElement>) => (
		<span data-slot="avatar-fallback" {...props}>
			{children}
		</span>
	),
	AvatarImage: ({
		onLoadingStatusChange,
		...props
	}: React.ImgHTMLAttributes<HTMLImageElement> & {
		onLoadingStatusChange?: (status: LoadingStatus) => void;
	}) =>
		React.createElement("img", {
			alt: props.alt ?? "",
			"data-slot": "avatar-image",
			...props,
			onLoad: () => onLoadingStatusChange?.("loaded"),
			onError: () => onLoadingStatusChange?.("error"),
		}),
}));

vi.mock("@tolgee/react", () => ({
	useTranslate: () => ({ t: (_key: string, fallback: string) => fallback }),
}));

const ADA_PICTURE = "https://cdn.example.test/avatars/user-ada/1.webp";
const ADA_EMPLOYEE_ID = "0a1b2c3d-0000-4000-8000-00000000ada1";

function shownSource() {
	return screen.queryByAltText("Ada Lovelace")?.getAttribute("src") ?? null;
}

function renderInOrganization(people: AvatarIdentityMap, avatar: React.ReactNode) {
	const lookup = vi.fn(async (ids: string[]) =>
		Object.fromEntries(ids.flatMap((id) => (people[id] ? [[id, people[id]]] : []))),
	);
	const directory: AvatarDirectory = createAvatarDirectory(lookup);
	const view = render(
		<AvatarDirectoryContext.Provider value={directory}>{avatar}</AvatarDirectoryContext.Provider>,
	);
	return { ...view, lookup, directory };
}

async function settleLookups() {
	await act(async () => {
		await vi.runAllTimersAsync();
	});
}

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe("UserAvatar", () => {
	it("renders a green status badge for clocked-in users", () => {
		render(<UserAvatar seed="user-1" name="Ada Lovelace" clockStatus="clocked-in" />);

		const badge = screen.getByRole("status", { name: "Clocked in" });
		expect(badge.className).toContain("bg-emerald-500");
	});

	it("renders a red status badge for clocked-out users", () => {
		render(<UserAvatar seed="user-1" name="Ada Lovelace" clockStatus="clocked-out" />);

		const badge = screen.getByRole("status", { name: "Clocked out" });
		expect(badge.className).toContain("bg-red-500");
	});

	it("renders the status badge outside the clipped avatar root", () => {
		render(<UserAvatar seed="user-1" name="Ada Lovelace" clockStatus="clocked-in" />);

		const avatar = document.querySelector('[data-slot="avatar"]');
		const badge = screen.getByRole("status", { name: "Clocked in" });

		expect(avatar).not.toBeNull();
		expect(avatar?.contains(badge)).toBe(false);
		expect(avatar?.parentElement?.contains(badge)).toBe(true);
	});

	it("does not render a status badge when status is unknown or omitted", () => {
		const { rerender } = render(
			<UserAvatar seed="user-1" name="Ada Lovelace" clockStatus="unknown" />,
		);

		expect(screen.queryByRole("status", { name: "Clocked in" })).toBeNull();
		expect(screen.queryByRole("status", { name: "Clocked out" })).toBeNull();

		rerender(<UserAvatar seed="user-1" name="Ada Lovelace" />);

		expect(screen.queryByRole("status", { name: "Clocked in" })).toBeNull();
		expect(screen.queryByRole("status", { name: "Clocked out" })).toBeNull();
	});

	it("keeps using uploaded images before generated fallbacks", () => {
		render(<UserAvatar seed="user-1" name="Ada Lovelace" image="https://example.com/avatar.png" />);

		const image = screen.getByAltText("Ada Lovelace") as HTMLImageElement;
		expect(image.getAttribute("src")).toBe("https://example.com/avatar.png");
	});

	it("shows the generated avatar of its seed outside an organization", () => {
		render(<UserAvatar seed="user-ada" name="Ada Lovelace" />);

		expect(shownSource()).toBe("data:image/svg+xml,user-ada");
	});

	describe("in an organization", () => {
		it("shows the uploaded picture of a person the view passed no picture for", async () => {
			vi.useFakeTimers();
			renderInOrganization(
				{ "user-ada": { userId: "user-ada", image: ADA_PICTURE } },
				<UserAvatar seed="user-ada" name="Ada Lovelace" />,
			);
			await settleLookups();

			expect(shownSource()).toBe(ADA_PICTURE);
		});

		it("shows the same picture whether the view names the person by user id or employee id", async () => {
			vi.useFakeTimers();
			const ada = { userId: "user-ada", image: ADA_PICTURE };
			renderInOrganization(
				{ "user-ada": ada, [ADA_EMPLOYEE_ID]: ada },
				<>
					<UserAvatar seed="user-ada" name="Ada by user" />
					<UserAvatar seed={ADA_EMPLOYEE_ID} name="Ada by employee" image={null} />
				</>,
			);
			await settleLookups();

			expect(screen.getByAltText("Ada by user").getAttribute("src")).toBe(ADA_PICTURE);
			expect(screen.getByAltText("Ada by employee").getAttribute("src")).toBe(ADA_PICTURE);
		});

		it("seeds the generated avatar by the person's user id, whichever id the view passed", async () => {
			vi.useFakeTimers();
			renderInOrganization(
				{ [ADA_EMPLOYEE_ID]: { userId: "user-ada", image: null } },
				<UserAvatar seed={ADA_EMPLOYEE_ID} name="Ada Lovelace" />,
			);
			await settleLookups();

			expect(shownSource()).toBe("data:image/svg+xml,user-ada");
		});

		it("draws the generated face of a user id at once, while the person is looked up", () => {
			vi.useFakeTimers();
			renderInOrganization({}, <UserAvatar seed="user-ada" name="Ada Lovelace" />);

			expect(shownSource()).toBe("data:image/svg+xml,user-ada");
		});

		it("draws no generated face for an employee id until the person is known", () => {
			vi.useFakeTimers();
			renderInOrganization({}, <UserAvatar seed={ADA_EMPLOYEE_ID} name="Ada Lovelace" />);

			expect(shownSource()).toBeNull();
			expect(document.querySelector('[data-slot="avatar-fallback"] svg')).not.toBeNull();
		});

		it("shows the generated avatar of its seed for an id the organization does not know", async () => {
			vi.useFakeTimers();
			renderInOrganization({}, <UserAvatar seed="invitation-draft-1" name="Ada Lovelace" />);
			await settleLookups();

			expect(shownSource()).toBe("data:image/svg+xml,invitation-draft-1");
		});

		it("shows the passed picture at once, without a lookup", async () => {
			vi.useFakeTimers();
			const { lookup } = renderInOrganization(
				{},
				<UserAvatar seed="user-ada" name="Ada Lovelace" image={ADA_PICTURE} />,
			);

			expect(shownSource()).toBe(ADA_PICTURE);
			await settleLookups();
			expect(lookup).not.toHaveBeenCalled();
		});

		it("replaces a passed picture that no longer loads with the person's current one", async () => {
			vi.useFakeTimers();
			const replaced = "https://cdn.example.test/avatars/user-ada/2.webp";
			renderInOrganization(
				{ "user-ada": { userId: "user-ada", image: replaced } },
				<UserAvatar seed="user-ada" name="Ada Lovelace" image={ADA_PICTURE} />,
			);

			fireEvent.error(screen.getByAltText("Ada Lovelace"));
			await settleLookups();

			expect(shownSource()).toBe(replaced);
		});

		it("falls back to the generated avatar when the person's picture does not load", async () => {
			vi.useFakeTimers();
			renderInOrganization(
				{ "user-ada": { userId: "user-ada", image: ADA_PICTURE } },
				<UserAvatar seed="user-ada" name="Ada Lovelace" image={ADA_PICTURE} />,
			);

			fireEvent.error(screen.getByAltText("Ada Lovelace"));
			await settleLookups();

			expect(shownSource()).toBe("data:image/svg+xml,user-ada");
		});

		it("shows a person's new picture once their directory entry is refreshed", async () => {
			vi.useFakeTimers();
			const people: AvatarIdentityMap = { "user-ada": { userId: "user-ada", image: null } };
			const { directory } = renderInOrganization(
				people,
				<UserAvatar seed="user-ada" name="Ada Lovelace" />,
			);
			await settleLookups();
			expect(shownSource()).toBe("data:image/svg+xml,user-ada");

			people["user-ada"] = { userId: "user-ada", image: ADA_PICTURE };
			directory.refreshPerson("user-ada");
			await settleLookups();

			expect(shownSource()).toBe(ADA_PICTURE);
		});
	});

	it("stops the spinner and shows initials when nothing can be drawn", () => {
		render(<UserAvatar seed="user-ada" name="Ada Lovelace" />);
		const fallback = document.querySelector('[data-slot="avatar-fallback"]');
		expect(fallback?.querySelector("svg")).not.toBeNull();

		fireEvent.error(screen.getByAltText("Ada Lovelace"));

		expect(fallback?.querySelector("svg")).toBeNull();
		expect(fallback?.textContent).toBe("AD");
	});
});
