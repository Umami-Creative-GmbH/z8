// PROTOTYPE (#2308 / V1) — Preload to observe unhandledRejection / rejectionHandled
// under `bun server.js` specifically checking for oven-sh/bun#39847
// (`NEXT_PRERENDER_INTERRUPTED` leaks with cacheComponents + partialPrefetching).

let unhandledCount = 0;
let prerenderInterruptedCount = 0;

process.on("unhandledRejection", (reason) => {
	unhandledCount++;
	const digest =
		reason && typeof reason === "object" && "digest" in reason
			? String(reason.digest)
			: undefined;
	const message =
		reason instanceof Error
			? reason.message
			: typeof reason === "string"
				? reason
				: String(reason);
	const isPrerenderInterrupted =
		digest === "NEXT_PRERENDER_INTERRUPTED" ||
		message.includes("NEXT_PRERENDER_INTERRUPTED");
	if (isPrerenderInterrupted) {
		prerenderInterruptedCount++;
	}
	console.error(
		`[Z8_PROTO_UNHANDLED_REJECTION] ${JSON.stringify({
			unhandledCount,
			prerenderInterruptedCount,
			digest,
			message: message.slice(0, 300),
		})}`,
	);
});

process.on("rejectionHandled", () => {
	console.error(
		`[Z8_PROTO_REJECTION_HANDLED] ${JSON.stringify({ unhandledCount, prerenderInterruptedCount })}`,
	);
});

process.on("exit", (code) => {
	console.error(
		`[Z8_PROTO_EXIT] ${JSON.stringify({
			code,
			unhandledCount,
			prerenderInterruptedCount,
			runtime: typeof Bun !== "undefined" ? `bun@${Bun.version}` : `node@${process.version}`,
		})}`,
	);
});
