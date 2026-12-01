/**
 * #2174: a handout line's accessory checklist follows the item's refreshed list,
 * matching names the way the server does, whatever the browser's locale.
 */
import { afterEach, expect, it, vi } from "vitest";
import { issueAccessoryDrafts } from "./equipment-accessory-checklist";
import { reconcileAccessories } from "./equipment-handout-draft";

afterEach(() => {
	vi.restoreAllMocks();
});

it("keeps a ticked accessory whose name only changed letter case, even under a Turkish locale", () => {
	// Turkish lowercases the dotted capital I to a dotless ı: HDMI becomes hdmı there.
	vi.spyOn(String.prototype, "toLocaleLowerCase").mockImplementation(function (this: string) {
		return this.replace(/I/g, "ı").toLowerCase();
	});
	const ticked = issueAccessoryDrafts([{ name: "HDMI", quantity: 2 }]).map((draft) => ({
		...draft,
		checked: true,
	}));

	const next = reconcileAccessories(ticked, [{ name: "hdmi", quantity: 1 }]);

	expect(next).toEqual([{ key: "hdmi", name: "hdmi", maximum: 1, checked: true, quantity: "1" }]);
});

it("drops accessories no longer listed and adds new ones unticked", () => {
	const drafts = issueAccessoryDrafts([
		{ name: "Charger", quantity: 1 },
		{ name: "Bag", quantity: 1 },
	]).map((draft) => ({ ...draft, checked: true }));

	expect(
		reconcileAccessories(drafts, [
			{ name: "Charger", quantity: 1 },
			{ name: "Mouse", quantity: 1 },
		]),
	).toEqual([
		{ key: "Charger", name: "Charger", maximum: 1, checked: true, quantity: "1" },
		{ key: "Mouse", name: "Mouse", maximum: 1, checked: false, quantity: "1" },
	]);
	// An unchanged list changes nothing.
	expect(
		reconcileAccessories(drafts, [
			{ name: "Charger", quantity: 1 },
			{ name: "Bag", quantity: 1 },
		]),
	).toBeUndefined();
});
