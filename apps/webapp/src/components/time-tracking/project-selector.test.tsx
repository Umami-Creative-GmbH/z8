/* @vitest-environment jsdom */

import { cleanup, screen } from "@testing-library/react";
import { TolgeeProvider } from "@tolgee/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AssignedProject } from "@/lib/query/use-assigned-projects";
import { createTestTolgee, render } from "@/test/render-with-translations";
import { ProjectSelectorView } from "./project-selector";

vi.mock("@/lib/query/use-assigned-projects", () => ({ useAssignedProjects: vi.fn() }));

afterEach(cleanup);

// Both languages, so ignoring the app's language fails whatever the runtime's own language is.
it.each([
	{ language: "de", deadline: /^31\. Okt\. · / },
	{ language: "en", deadline: /^Oct 31 · / },
])("shows the project deadline in the page language ($language)", ({ language, deadline }) => {
	const project = {
		id: "project-1",
		name: "Website",
		color: null,
		budgetHours: null,
		totalHoursBooked: 0,
		deadline: "2026-10-31",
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
});
