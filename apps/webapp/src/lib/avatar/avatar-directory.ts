/**
 * The avatar directory: the one place that knows whose picture an avatar shows.
 *
 * Views name a person by user id or by employee id, and not every read carries
 * the uploaded picture. The directory looks both up by that id, so every avatar
 * of one person shows the same picture and the same generated fallback, however
 * the view that renders it loaded its data.
 */

/** A person as avatars show them. */
export interface AvatarIdentity {
	/** The person's user id: the one seed of their generated fallback. */
	userId: string;
	/** Their uploaded picture, if they have one. */
	image: string | null;
}

/** The people found, keyed by the id each was asked for with. */
export type AvatarIdentityMap = Record<string, AvatarIdentity>;

/** The most ids one lookup carries. */
export const AVATAR_LOOKUP_LIMIT = 200;

/** The longest id a lookup accepts. */
export const AVATAR_ID_MAX_LENGTH = 128;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether `id` can be an employee id: those are UUIDs, user ids are not. A user
 * id is already the seed of the person's generated fallback; an employee id
 * only leads to it.
 */
export function isEmployeeIdShaped(id: string): boolean {
	return UUID.test(id);
}

export interface AvatarDirectory {
	/**
	 * What is known about `id`: undefined until its first lookup settles, null
	 * when it names no one in the organization or the lookup failed.
	 */
	peek(id: string): AvatarIdentity | null | undefined;
	/** Asks for `id`. Ids asked for together travel as one lookup. */
	request(id: string): void;
	subscribe(listener: () => void): () => void;
	/** Reads a person again, under every id they are known by, after their picture changed. */
	refreshPerson(userId: string): void;
}

export interface AvatarDirectoryOptions {
	/** How long a found answer is used before it is read again. */
	freshForMs?: number;
	/** How long a failed lookup waits before its ids are asked for again. */
	retryAfterMs?: number;
	/** How long requests collect before they travel as one lookup. */
	batchDelayMs?: number;
	now?: () => number;
}

interface Entry {
	identity: AvatarIdentity | null;
	settledAt: number;
	failed: boolean;
}

function sameIdentity(left: AvatarIdentity | null, right: AvatarIdentity | null) {
	return left?.userId === right?.userId && left?.image === right?.image;
}

export function createAvatarDirectory(
	lookup: (ids: string[]) => Promise<AvatarIdentityMap>,
	options: AvatarDirectoryOptions = {},
): AvatarDirectory {
	const { freshForMs = 5 * 60_000, retryAfterMs = 30_000, batchDelayMs = 10 } = options;
	const now = options.now ?? Date.now;
	const entries = new Map<string, Entry>();
	const queued = new Set<string>();
	const inFlight = new Set<string>();
	const listeners = new Set<() => void>();
	let timer: ReturnType<typeof setTimeout> | null = null;

	const isFresh = (entry: Entry) =>
		now() - entry.settledAt < (entry.failed ? retryAfterMs : freshForMs);

	const settle = (ids: string[], found: AvatarIdentityMap | null) => {
		const settledAt = now();
		for (const id of ids) {
			inFlight.delete(id);
			const previous = entries.get(id);
			if (found === null) {
				// A failed lookup keeps what was known, so a picture never disappears over an error.
				entries.set(id, { identity: previous?.identity ?? null, settledAt, failed: true });
				continue;
			}
			const next = found[id] ?? null;
			// The same answer keeps its object, so avatars showing it do not render again.
			const identity = previous && sameIdentity(previous.identity, next) ? previous.identity : next;
			entries.set(id, { identity, settledAt, failed: false });
		}
		for (const listener of listeners) listener();
	};

	const flush = () => {
		timer = null;
		const ids = [...queued];
		queued.clear();
		for (let start = 0; start < ids.length; start += AVATAR_LOOKUP_LIMIT) {
			const batch = ids.slice(start, start + AVATAR_LOOKUP_LIMIT);
			for (const id of batch) inFlight.add(id);
			lookup(batch).then(
				(found) => settle(batch, found),
				() => settle(batch, null),
			);
		}
	};

	const enqueue = (id: string) => {
		queued.add(id);
		timer ??= setTimeout(flush, batchDelayMs);
	};

	return {
		peek: (id) => entries.get(id)?.identity ?? (entries.has(id) ? null : undefined),
		request(id) {
			if (!id || id.length > AVATAR_ID_MAX_LENGTH || queued.has(id) || inFlight.has(id)) return;
			const entry = entries.get(id);
			if (entry && isFresh(entry)) return;
			enqueue(id);
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		refreshPerson(userId) {
			for (const [id, entry] of entries) {
				if (id === userId || entry.identity?.userId === userId) enqueue(id);
			}
		},
	};
}
