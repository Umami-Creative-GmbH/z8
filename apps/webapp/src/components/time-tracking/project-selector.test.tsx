/* @vitest-environment jsdom */

import { cleanup, screen } from "@testing-library/react";
import { TolgeeProvider } from "@tolgee/react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import type { AssignedProject } from "@/lib/query/use-assigned-projects";
import { createTestTolgee, render } from "@/test/render-with-translations";
import { setRuntimeTimeZone } from "@/test/runtime-time-zone";
import { useOrganizationSettings } from "@/stores/organization-settings-store";
import { ProjectSelectorView } from "./project-selector";

vi.mock("@/lib/query/use-assigned-projects", () => ({ useAssignedProjects: vi.fn() }));

afterEach(cleanup);

// Both languages, so ignoring the app's language fails whatever the runtime's own language is.
it.each([
	{
		language: "de",
		timezone: "Europe/Berlin",
		now: "2026-10-31T03:00:00Z",
		deadline: "31. Okt. · today",
	},
	{
		language: "en",
		timezone: "Europe/Berlin",
		now: "2026-10-31T03:00:00Z",
		deadline: "Oct 31 · today",
	},
	{
		language: "en",
		timezone: "America/Los_Angeles",
		now: "2026-10-31T03:00:00Z",
		deadline: "Oct 31 · 1d left",
	},
	{
		language: "en",
		timezone: "Europe/Berlin",
		now: "2026-10-31T22:59:00Z",
		deadline: "Oct 31 · today",
	},
	{
		language: "en",
		timezone: "Europe/Berlin",
		now: "2026-10-31T23:01:00Z",
		deadline: "Oct 31 · 1d overdue",
	},
])(
	"shows $deadline to a viewer west of UTC at $now in a $timezone organization",
	({ language, timezone, now, deadline }) => {
		onTestFinished(() => {
			vi.useRealTimers();
			useOrganizationSettings.getState().reset();
		});
		setRuntimeTimeZone("America/Los_Angeles");
		vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
		useOrganizationSettings.setState({ timezone, isHydrated: true });
		const project = {
			id: "project-1",
			name: "Website",
			color: null,
			budgetHours: null,
			totalHoursBooked: 0,
			deadline: "2026-10-31T00:00:00.000Z",
		} as AssignedProject;
		const tolgee = createTestTolgee(language);
		render(
			<TolgeeProvider tolgee={tolgee}>
				<ProjectSelectorView
					value={project.id}
					onValueChange={vi.fn()}
					projects={[project]}
					isLoading={false}
					isError={false}
				/>
			</TolgeeProvider>,
		);

		expect(screen.getAllByText(deadline).length).toBeGreaterThan(0);
	},
);

it("shows only the deadline day until the organization's timezone is known", () => {
	onTestFinished(() => {
		vi.useRealTimers();
		useOrganizationSettings.getState().reset();
	});
	// Still October 31 in UTC, the store's initial timezone, but already November 1 in Berlin.
	vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-31T23:01:00Z") });
	useOrganizationSettings.getState().reset();
	const project = {
		id: "project-1",
		name: "Website",
		color: null,
		budgetHours: null,
		totalHoursBooked: 0,
		deadline: "2026-10-31T00:00:00.000Z",
	} as AssignedProject;
	render(
		<TolgeeProvider tolgee={createTestTolgee("en")}>
			<ProjectSelectorView
				value={project.id}
				onValueChange={vi.fn()}
				projects={[project]}
				isLoading={false}
				isError={false}
			/>
		</TolgeeProvider>,
	);

	expect(screen.getAllByText("Oct 31").length).toBeGreaterThan(0);
	expect(screen.queryByText(/today|left|overdue/)).toBeNull();
});
