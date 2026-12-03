import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	AVATAR_LOOKUP_LIMIT,
	type AvatarIdentityMap,
	createAvatarDirectory,
	isEmployeeIdShaped,
} from "./avatar-directory";

const ada = { userId: "user-ada", image: "https://cdn.example.test/ada.webp" };

function directoryOver(people: AvatarIdentityMap) {
	const lookup = vi.fn(async (ids: string[]) =>
		Object.fromEntries(ids.flatMap((id) => (people[id] ? [[id, people[id]]] : []))),
	);
	return { lookup, directory: createAvatarDirectory(lookup) };
}

describe("employee id shape", () => {
	it("tells an employee id, a UUID, from a user id", () => {
		expect(isEmployeeIdShaped("0a1b2c3d-0000-4000-8000-00000000ada1")).toBe(true);
		expect(isEmployeeIdShaped("0A1B2C3D-0000-4000-8000-00000000ADA1")).toBe(true);
		expect(isEmployeeIdShaped("kJ8sQ2mZx0pLr4TnVb7YcWd1Ea5Gh9Ui")).toBe(false);
		expect(isEmployeeIdShaped("")).toBe(false);
	});
});

describe("avatar directory", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("knows nothing about a person until their lookup settles", async () => {
		const { directory } = directoryOver({ "user-ada": ada });

		expect(directory.peek("user-ada")).toBeUndefined();
		directory.request("user-ada");
		expect(directory.peek("user-ada")).toBeUndefined();

		await vi.runAllTimersAsync();

		expect(directory.peek("user-ada")).toEqual(ada);
	});

	it("finds the same person by their user id and by their employee id", async () => {
		const { directory } = directoryOver({ "user-ada": ada, "employee-ada": ada });

		directory.request("user-ada");
		directory.request("employee-ada");
		await vi.runAllTimersAsync();

		expect(directory.peek("employee-ada")).toEqual(directory.peek("user-ada"));
	});

	it("sends the ids asked for together as one lookup", async () => {
		const { directory, lookup } = directoryOver({});

		directory.request("user-ada");
		directory.request("user-grace");
		directory.request("user-ada");
		await vi.runAllTimersAsync();

		expect(lookup).toHaveBeenCalledTimes(1);
		expect(lookup).toHaveBeenCalledWith(["user-ada", "user-grace"]);
	});

	it("splits more ids than one lookup carries", async () => {
		const { directory, lookup } = directoryOver({});

		for (let index = 0; index <= AVATAR_LOOKUP_LIMIT; index += 1)
			directory.request(`user-${index}`);
		await vi.runAllTimersAsync();

		expect(lookup.mock.calls.map(([ids]) => ids.length)).toEqual([AVATAR_LOOKUP_LIMIT, 1]);
	});

	it("answers null for an id that names no one in the organization", async () => {
		const { directory } = directoryOver({});

		directory.request("invitation-draft-1");
		await vi.runAllTimersAsync();

		expect(directory.peek("invitation-draft-1")).toBeNull();
	});

	it("does not look a known person up again while the answer is fresh", async () => {
		const { directory, lookup } = directoryOver({ "user-ada": ada });

		directory.request("user-ada");
		await vi.runAllTimersAsync();
		directory.request("user-ada");
		await vi.runAllTimersAsync();

		expect(lookup).toHaveBeenCalledTimes(1);
	});

	it("reads a person again once the answer is old, keeping the picture meanwhile", async () => {
		const people: AvatarIdentityMap = { "user-ada": ada };
		const { directory, lookup } = directoryOver(people);

		directory.request("user-ada");
		await vi.runAllTimersAsync();
		vi.advanceTimersByTime(5 * 60_000);
		people["user-ada"] = { userId: "user-ada", image: null };
		directory.request("user-ada");

		expect(directory.peek("user-ada")).toEqual(ada);
		await vi.runAllTimersAsync();

		expect(lookup).toHaveBeenCalledTimes(2);
		expect(directory.peek("user-ada")).toEqual({ userId: "user-ada", image: null });
	});

	it("settles a failed lookup as unknown and asks again later", async () => {
		const lookup = vi
			.fn<(ids: string[]) => Promise<AvatarIdentityMap>>()
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValue({ "user-ada": ada });
		const directory = createAvatarDirectory(lookup);

		directory.request("user-ada");
		await vi.runAllTimersAsync();
		expect(directory.peek("user-ada")).toBeNull();

		directory.request("user-ada");
		await vi.runAllTimersAsync();
		expect(lookup).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(30_000);
		directory.request("user-ada");
		await vi.runAllTimersAsync();

		expect(directory.peek("user-ada")).toEqual(ada);
	});

	it("keeps a known picture when a later lookup fails", async () => {
		const lookup = vi
			.fn<(ids: string[]) => Promise<AvatarIdentityMap>>()
			.mockResolvedValueOnce({ "user-ada": ada })
			.mockRejectedValue(new Error("offline"));
		const directory = createAvatarDirectory(lookup);

		directory.request("user-ada");
		await vi.runAllTimersAsync();
		vi.advanceTimersByTime(5 * 60_000);
		directory.request("user-ada");
		await vi.runAllTimersAsync();

		expect(directory.peek("user-ada")).toEqual(ada);
	});

	it("reads a person again under every id they are known by when their picture changes", async () => {
		const people: AvatarIdentityMap = { "user-ada": ada, "employee-ada": ada };
		const { directory, lookup } = directoryOver(people);
		directory.request("user-ada");
		directory.request("employee-ada");
		directory.request("user-grace");
		await vi.runAllTimersAsync();

		const replaced = { userId: "user-ada", image: "https://cdn.example.test/ada-2.webp" };
		people["user-ada"] = replaced;
		people["employee-ada"] = replaced;
		directory.refreshPerson("user-ada");
		await vi.runAllTimersAsync();

		expect(lookup).toHaveBeenLastCalledWith(["user-ada", "employee-ada"]);
		expect(directory.peek("user-ada")).toEqual(replaced);
		expect(directory.peek("employee-ada")).toEqual(replaced);
	});

	it("tells its subscribers when lookups settle, until they unsubscribe", async () => {
		const { directory } = directoryOver({ "user-ada": ada });
		const listener = vi.fn();
		const unsubscribe = directory.subscribe(listener);

		directory.request("user-ada");
		await vi.runAllTimersAsync();
		expect(listener).toHaveBeenCalledTimes(1);

		unsubscribe();
		directory.refreshPerson("user-ada");
		await vi.runAllTimersAsync();
		expect(listener).toHaveBeenCalledTimes(1);
	});

	it("keeps the same answer object when a later lookup finds nothing new", async () => {
		const { directory } = directoryOver({ "user-ada": ada });
		directory.request("user-ada");
		await vi.runAllTimersAsync();
		const first = directory.peek("user-ada");

		directory.refreshPerson("user-ada");
		await vi.runAllTimersAsync();

		expect(directory.peek("user-ada")).toBe(first);
	});
});
