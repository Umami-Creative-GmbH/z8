// PROTOTYPE (#2308 / V8) — Verify Bun 1.5.0 ICU 79.1 + temporal-polyfill timezone parity
// against Z8's timekeeping invariants across multiple TZ settings.
//
// Usage: bun scripts/prototype-bun-2308/verify-icu-temporal.mjs

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const webappDir = path.join(rootDir, "apps/webapp");

const probeCode = `
import { Temporal } from "temporal-polyfill";
import { parseInstant } from "./src/lib/datetime/temporal-core.ts";

const checks = [];
const assert = (name, cond, detail) => {
	checks.push({ name, pass: Boolean(cond), detail });
	if (!cond) throw new Error("FAILED " + name + ": " + detail);
};

// 1. Cross-timezone work period (Berlin winter +01:00 -> New York EST -05:00)
const start = parseInstant("2026-01-15T08:00:00Z");
const end = parseInstant("2026-01-15T13:00:00Z");
const berlin = start.toZonedDateTimeISO("Europe/Berlin");
const ny = end.toZonedDateTimeISO("America/New_York");
assert("berlin-winter-offset", berlin.offsetNanoseconds === 3600e9, berlin.offset);
assert("ny-winter-offset", ny.offsetNanoseconds === -5 * 3600e9, ny.offset);
assert("utc-duration-5h", end.since(start).total("hours") === 5, String(end.since(start).total("hours")));

// 2. EU DST spring-forward (Europe/Berlin 2026-03-29 01:00Z -> +02:00)
const preDst = Temporal.Instant.from("2026-03-29T00:59:59Z").toZonedDateTimeISO("Europe/Berlin");
const postDst = Temporal.Instant.from("2026-03-29T01:00:00Z").toZonedDateTimeISO("Europe/Berlin");
assert("berlin-pre-dst", preDst.offset === "+01:00" && preDst.hour === 1, preDst.toString());
assert("berlin-post-dst", postDst.offset === "+02:00" && postDst.hour === 3, postDst.toString());

// 3. Positive extreme offset (Pacific/Kiritimati +14:00) local calendar boundary
const kir = Temporal.Instant.from("2026-06-30T10:30:00Z").toZonedDateTimeISO("Pacific/Kiritimati");
assert("kiritimati-next-day", kir.toPlainDate().toString() === "2026-07-01" && kir.offset === "+14:00", kir.toString());

// 4. Negative offset (America/Los_Angeles PDT -07:00) local calendar boundary
const la = Temporal.Instant.from("2026-07-01T06:30:00Z").toZonedDateTimeISO("America/Los_Angeles");
assert("la-prev-day", la.toPlainDate().toString() === "2026-06-30" && la.offset === "-07:00", la.toString());

// 5. Intl.DateTimeFormat across Z8 locales (en, de, fr, es, it, pt)
const d = new Date("2026-03-29T12:00:00Z");
for (const locale of ["en-US", "de-DE", "fr-FR", "es-ES", "it-IT", "pt-PT"]) {
	const formatted = new Intl.DateTimeFormat(locale, {
		timeZone: "Europe/Berlin",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	}).format(d);
	assert("intl-" + locale, formatted.includes("14") && formatted.includes("2026"), formatted);
}

console.log(JSON.stringify({
	tz: process.env.TZ,
	runtime: typeof Bun !== "undefined" ? "bun@" + Bun.version : "node@" + process.version,
	icu: process.versions.icu ?? "n/a",
	passed: checks.length,
}));
`;

let failed = 0;
for (const tz of ["UTC", "America/Los_Angeles", "Pacific/Kiritimati"]) {
	const r = spawnSync("bun", ["-e", probeCode], {
		cwd: webappDir,
		encoding: "utf8",
		env: { ...process.env, TZ: tz },
	});
	if (r.status === 0) {
		console.log(`[PASS] TZ=${tz} -> ${r.stdout.trim()}`);
	} else {
		failed++;
		console.log(`[FAIL] TZ=${tz} exit=${r.status}\n${r.stderr}`);
	}
}
process.exit(failed > 0 ? 1 : 0);
