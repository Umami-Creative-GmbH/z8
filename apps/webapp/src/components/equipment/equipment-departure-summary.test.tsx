// @vitest-environment jsdom
/**
 * Q32 (#2104): the departure preview lists each outstanding return with the
 * photo it shows elsewhere: the item's cover, else its type's photo, else an icon.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { EquipmentDepartureReturn } from "@/lib/organization/equipment/contracts";
import { EquipmentDepartureSummary } from "./equipment-departure-summary";

vi.mock("@/navigation", () => ({
	Link: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("@tolgee/react", async () => {
	const { translate } = await import("./testing/equipment-view.test-fixture");
	return { useTranslate: () => ({ t: translate }) };
});
vi.mock("@/stores/organization-settings-store", () => ({ useEquipmentEnabled: () => true }));
afterEach(cleanup);

const outstanding = (
	identifier: string,
	photo: EquipmentDepartureReturn["photo"],
): EquipmentDepartureReturn => ({
	assignmentId: `21040000-0000-4000-8000-0000000003${identifier.slice(-2)}`,
	identifier,
	typeName: "Laptop",
	outstandingQuantity: 1,
	accessories: [],
	explicitDeadline: null,
	effectiveDeadline: null,
	photo,
});

it("lists the accessories still owed, also once the item itself is back (#2172)", () => {
	render(
		<EquipmentDepartureSummary
			employeeId="21040000-0000-4000-8000-000000000001"
			locale="en"
			equipment={[
				{
					...outstanding("L-01", null),
					outstandingQuantity: 0,
					accessories: [
						{ name: "Charger", outstandingQuantity: 1 },
						{ name: "Mouse", outstandingQuantity: 2 },
					],
				},
			]}
		/>,
	);
	const [line] = screen.getAllByRole("listitem");
	expect(line.textContent).not.toContain("0 outstanding");
	expect(line.textContent).toContain("Accessories outstanding: Charger × 1, Mouse × 2");
});

it("shows each outstanding item with its photo, or the equipment icon without one", () => {
	render(
		<EquipmentDepartureSummary
			employeeId="21040000-0000-4000-8000-000000000001"
			locale="en"
			equipment={[
				outstanding("L-01", {
					id: "cover",
					url: "/api/organization/equipment/photos/cover",
					width: 80,
					height: 40,
				}),
				outstanding("L-02", null),
			]}
		/>,
	);
	const [withPhoto, withoutPhoto] = screen.getAllByRole("listitem");
	expect(withPhoto.querySelector("img")?.getAttribute("src")).toBe(
		"/api/organization/equipment/photos/cover",
	);
	expect(within(withPhoto).getByText("L-01")).toBeTruthy();
	expect(withoutPhoto.querySelector("img")).toBeNull();
	expect(within(withoutPhoto).getByTestId("equipment-photo-placeholder")).toBeTruthy();
});
