/**
 * #1988: `db:push` re-applies migration 0333 for what schema push cannot create (baseline seed,
 * guard triggers, exclusion constraints). Re-applying it to a migrated database changes nothing.
 * #1993: migration 0335 re-applies over a pushed or migrated database without error.
 * #2017: migration 0336 (working-student daytime band) too; Drizzle declares its columns and check,
 * so `drizzle-kit push` builds them and the installer needs nothing more.
 * #2022: migration 0337 (minor contractors under JArbSchG) likewise.
 * #2130: migration 0368 (§ 7 ArbZG averaging deviation) likewise; its check is the one Drizzle
 * declares.
 * #2138: migration 0369 re-applies the severe disability periods' overlap exclusion.
 * #2116: `db:push` re-applies migration 0373 for the guard that keeps willingness events append-only;
 * #2117: it re-applies migration 0374 for the maternity working-time baselines;
 * #2119: and 0375 for the night-work baselines;
 * #2122: and 0377 for the acknowledgement guard's one path, after the 0333 it replaces.
 * Migrations 0372 (protection records) and 0376 (authorizations, #2121) have nothing that Drizzle does not declare.
 */
import { readFile } from "node:fs/promises";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";
import {
	employeeApprenticeRelease,
	employeeMaternityAuthorization,
	employeeMaternityEveningEnding,
	employeeMaternityProtection,
	employeeMaternityWillingnessEvent,
	employeeStatutoryOffset,
	employeeStudyPeriod,
	organizationStatutoryPreference,
} from "./schema/statutory";
import { installStatutoryFoundation } from "./install-statutory-foundation";

describe("installStatutoryFoundation (PostgreSQL)", () => {
	vi.setConfig({ testTimeout: 60_000 });
	const pool = integrationAdminPool();

	async function snapshot() {
		const baselines = await pool.query<{ count: string }>(
			`SELECT count(*) FROM statutory_threshold WHERE organization_id IS NULL AND country_code = 'DE'`,
		);
		const constraints = await pool.query<{ conname: string }>(
			`SELECT conname FROM pg_constraint
			 WHERE conname IN (
				'statutory_threshold_system_no_overlap',
				'employee_study_period_no_overlap',
				'employee_apprentice_release_no_overlap',
				'employee_apprentice_release_pre_exam_no_overlap',
				'employee_severe_disability_period_no_overlap',
				'contract_review_ack_statutory_shape_check'
			 ) ORDER BY conname`,
		);
		const releaseOverlap = await pool.query<{ definition: string }>(
			`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
			 WHERE conname = 'employee_apprentice_release_no_overlap'`,
		);
		const triggers = await pool.query<{ tgname: string }>(
			`SELECT tgname FROM pg_trigger
			 WHERE tgname IN ('statutory_threshold_baseline_guard', 'contract_review_ack_statutory_immutable')
			 ORDER BY tgname`,
		);
		return {
			baselines: Number(baselines.rows[0]?.count),
			constraints: constraints.rows.map((row) => row.conname),
			releaseOverlap: releaseOverlap.rows[0]?.definition,
			triggers: triggers.rows.map((row) => row.tgname),
		};
	}

	it("is safe to repeat on a migrated database", async () => {
		const before = await snapshot();
		expect(before.baselines).toBeGreaterThan(30);
		expect(before.constraints).toHaveLength(6);
		expect(before.releaseOverlap).toContain("pre_exam_day");
		expect(before.triggers).toHaveLength(2);

		await installStatutoryFoundation(pool);
		await installStatutoryFoundation(pool);

		expect(await snapshot()).toEqual(before);
	});

	it("upgrades a pushed release overlap constraint that predates the pre-exam day exception", async () => {
		await pool.query(`ALTER TABLE "employee_apprentice_release"
			DROP CONSTRAINT "employee_apprentice_release_no_overlap",
			DROP CONSTRAINT "employee_apprentice_release_pre_exam_no_overlap",
			ADD CONSTRAINT "employee_apprentice_release_no_overlap" EXCLUDE USING gist (
				"organization_id" WITH =, "employee_id" WITH =, daterange("starts_on", "ends_on", '[]') WITH &&
			) WHERE ("voided_at" IS NULL)`);
		const strict = await snapshot();
		expect(strict.releaseOverlap).not.toContain("pre_exam_day");

		await installStatutoryFoundation(pool);

		const upgraded = await snapshot();
		expect(upgraded.constraints).toHaveLength(6);
		expect(upgraded.releaseOverlap).toContain("pre_exam_day");
	});

	it("restores the guard that keeps willingness events append-only (#2116)", async () => {
		async function guard() {
			const { rows } = await pool.query<{ trigger: string; body: string; tgenabled: string }>(
				`SELECT pg_get_triggerdef(t.oid) AS trigger, p.prosrc AS body, t.tgenabled
				 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
				 WHERE NOT t.tgisinternal
					AND t.tgrelid = 'public.employee_maternity_willingness_event'::regclass`,
			);
			return rows;
		}
		const migrated = await guard();
		expect(migrated).toHaveLength(1);
		expect(migrated[0]?.trigger).toContain("BEFORE DELETE OR UPDATE");

		// As schema push leaves the table: no trigger, no function.
		await pool.query(`DROP FUNCTION "z8_guard_maternity_willingness_event"() CASCADE`);
		expect(await guard()).toEqual([]);

		await installStatutoryFoundation(pool);
		await installStatutoryFoundation(pool);

		expect(await guard()).toEqual(migrated);
	});

	it("restores the acknowledgement guard with the maternity retention's path (#2122)", async () => {
		const guard = async () =>
			(
				await pool.query<{ body: string; tgenabled: string }>(
					`SELECT p.prosrc AS body, t.tgenabled
					 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
					 WHERE t.tgname = 'contract_review_ack_statutory_immutable'`,
				)
			).rows;
		const migrated = await guard();
		expect(migrated).toHaveLength(1);
		expect(migrated[0]?.body).toContain("z8.maternity_retention_erasure");

		// As schema push leaves the table: no trigger, no function.
		await pool.query(`DROP FUNCTION "z8_guard_statutory_acknowledgement"() CASCADE`);
		expect(await guard()).toEqual([]);

		await installStatutoryFoundation(pool);
		await installStatutoryFoundation(pool);

		expect(await guard()).toEqual(migrated);
	});

	it("restores the maternity working-time and night-work baselines (#2117, #2119)", async () => {
		const maternity = async () =>
			(
				await pool.query(
					`SELECT country_code, threshold_key, effective_from_date, effective_until_date,
						integer_value, unit, legal_reference
					 FROM statutory_threshold
					 WHERE organization_id IS NULL AND threshold_key ~ '^de_(muschg|arbzg_break)_'
					 ORDER BY threshold_key`,
				)
			).rows;
		const migrated = await maternity();
		expect(migrated).toHaveLength(10);

		// As schema push leaves the table: no baselines.
		const client = await pool.connect();
		try {
			await client.query("BEGIN");
			await client.query(`SELECT set_config('z8.statutory_baseline_maintenance', 'on', true)`);
			await client.query(
				`DELETE FROM statutory_threshold
				 WHERE organization_id IS NULL AND threshold_key ~ '^de_(muschg|arbzg_break)_'`,
			);
			await client.query("COMMIT");
		} finally {
			client.release();
		}
		expect(await maternity()).toEqual([]);

		await installStatutoryFoundation(pool);
		await installStatutoryFoundation(pool);

		expect(await maternity()).toEqual(migrated);
	});

	it("declares in Drizzle every index the migrations create on maternity protection tables (#2116)", async () => {
		for (const table of [
			employeeMaternityProtection,
			employeeMaternityWillingnessEvent,
			employeeMaternityEveningEnding,
			employeeMaternityAuthorization,
		]) {
			const config = getTableConfig(table);
			const { rows } = await pool.query<{ relname: string }>(
				`SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
				 WHERE i.indrelid = to_regclass($1) AND NOT i.indisprimary ORDER BY c.relname`,
				[`public.${config.name}`],
			);
			expect(config.indexes.map((index) => index.config.name).sort(), config.name).toEqual(
				rows.map((row) => row.relname),
			);
		}
	});

	it("adds the severe disability exclusion even when another table has a constraint of that name (#2138)", async () => {
		await pool.query(`ALTER TABLE "employee_severe_disability_period"
			DROP CONSTRAINT "employee_severe_disability_period_no_overlap"`);
		await pool.query(`ALTER TABLE "organization_statutory_preference"
			ADD CONSTRAINT "employee_severe_disability_period_no_overlap" CHECK (true)`);
		try {
			await installStatutoryFoundation(pool);
			const { rows } = await pool.query<{ table: string }>(
				`SELECT conrelid::regclass::text AS table FROM pg_constraint
				 WHERE conname = 'employee_severe_disability_period_no_overlap' AND contype = 'x'`,
			);
			expect(rows).toEqual([{ table: "employee_severe_disability_period" }]);
		} finally {
			await pool.query(`ALTER TABLE "organization_statutory_preference"
				DROP CONSTRAINT IF EXISTS "employee_severe_disability_period_no_overlap"`);
		}
	});

	it("adds the severe disability periods' overlap exclusion to a pushed table (#2138)", async () => {
		const before = await snapshot();
		await pool.query(`ALTER TABLE "employee_severe_disability_period"
			DROP CONSTRAINT "employee_severe_disability_period_no_overlap"`);
		expect((await snapshot()).constraints).not.toContain(
			"employee_severe_disability_period_no_overlap",
		);

		await installStatutoryFoundation(pool);

		expect(await snapshot()).toEqual(before);
	});

	describe("migration 0335 (#1993)", () => {
		const RELEASE_CONSTRAINTS = [
			"employee_apprentice_release_exam_link_check",
			"employee_apprentice_release_exam_release_fk",
			"employee_apprentice_release_exam_time_check",
			"employee_apprentice_release_school_time_check",
			"employee_apprentice_release_superseded_by_fk",
			"employee_apprentice_release_superseded_check",
		];

		async function apply0331() {
			const migration = await readFile(
				new URL("../../drizzle/0335_jarbschg_violation_types.sql", import.meta.url),
				"utf8",
			);
			const client = await pool.connect();
			try {
				await client.query("BEGIN");
				await client.query("SET LOCAL search_path TO public");
				await client.query(migration);
				await client.query("COMMIT");
			} catch (error) {
				await client.query("ROLLBACK");
				throw error;
			} finally {
				client.release();
			}
		}

		async function releaseConstraints() {
			const { rows } = await pool.query<{ conname: string; definition: string }>(
				`SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
				 WHERE conname = ANY($1::text[]) ORDER BY conname`,
				[RELEASE_CONSTRAINTS],
			);
			return rows;
		}

		it("re-applies over a database that already has its constraints, twice", async () => {
			// The migrated test database has them, as does one `drizzle-kit push` built.
			const before = await releaseConstraints();
			expect(before.map((row) => row.conname)).toEqual(RELEASE_CONSTRAINTS);

			await apply0331();
			await apply0331();

			expect(await releaseConstraints()).toEqual(before);
			expect((await snapshot()).releaseOverlap).toContain("pre_exam_day");
		});

		it("creates the constraints a database is missing", async () => {
			const before = await releaseConstraints();
			await pool.query(
				`ALTER TABLE "employee_apprentice_release"
				 ${RELEASE_CONSTRAINTS.map((name) => `DROP CONSTRAINT "${name}"`).join(", ")}`,
			);
			expect(await releaseConstraints()).toEqual([]);

			await apply0331();

			expect(await releaseConstraints()).toEqual(before);
		});
	});

	describe("migration 0336 (#2017)", () => {
		async function apply0336() {
			const migration = await readFile(
				new URL("../../drizzle/0336_working_student_daytime_band.sql", import.meta.url),
				"utf8",
			);
			const client = await pool.connect();
			try {
				await client.query("BEGIN");
				await client.query("SET LOCAL search_path TO public");
				await client.query(migration);
				await client.query("COMMIT");
			} catch (error) {
				await client.query("ROLLBACK");
				throw error;
			} finally {
				client.release();
			}
		}

		async function band() {
			const columns = await pool.query<{ column_name: string; column_default: string }>(
				`SELECT column_name, column_default FROM information_schema.columns
				 WHERE table_schema = 'public' AND table_name = 'organization_statutory_preference'
					AND column_name LIKE 'working_student_daytime_%'
				 ORDER BY column_name`,
			);
			const check = await pool.query<{ definition: string }>(
				`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
				 WHERE conname = 'organization_statutory_preference_daytime_band_check'`,
			);
			return { columns: columns.rows, check: check.rows.map((row) => row.definition) };
		}

		it("re-applies over a database that already has the band, twice", async () => {
			const before = await band();
			expect(before.columns).toEqual([
				{ column_name: "working_student_daytime_end_minute", column_default: "1080" },
				{ column_name: "working_student_daytime_start_minute", column_default: "360" },
			]);
			expect(before.check).toHaveLength(1);

			await apply0336();
			await apply0336();

			expect(await band()).toEqual(before);
		});

		it("gives an organization's existing preferences the 06:00–18:00 band", async () => {
			const before = await band();
			const organizationId = `t2017-band-${crypto.randomUUID()}`;
			await pool.query(
				`ALTER TABLE "organization_statutory_preference"
				 DROP COLUMN "working_student_daytime_start_minute",
				 DROP COLUMN "working_student_daytime_end_minute"`,
			);
			try {
				await pool.query(
					`INSERT INTO organization (id, name, slug, created_at) VALUES ($1, $1, $1, now())`,
					[organizationId],
				);
				await pool.query(
					`INSERT INTO organization_statutory_preference (organization_id, warning_threshold_percent)
					 VALUES ($1, 70)`,
					[organizationId],
				);

				await apply0336();

				expect(await band()).toEqual(before);
				const { rows } = await pool.query(
					`SELECT warning_threshold_percent, working_student_daytime_start_minute,
						working_student_daytime_end_minute
					 FROM organization_statutory_preference WHERE organization_id = $1`,
					[organizationId],
				);
				expect(rows).toEqual([
					{
						warning_threshold_percent: 70,
						working_student_daytime_start_minute: 360,
						working_student_daytime_end_minute: 1080,
					},
				]);
			} finally {
				await apply0336();
				await pool.query(`DELETE FROM organization WHERE id = $1`, [organizationId]);
			}
		});
	});

	describe("migration 0337 (#2022)", () => {
		async function apply0337() {
			const migration = await readFile(
				new URL("../../drizzle/0337_jarbschg_minor_contractors.sql", import.meta.url),
				"utf8",
			);
			const client = await pool.connect();
			try {
				await client.query("BEGIN");
				await client.query("SET LOCAL search_path TO public");
				await client.query(migration);
				await client.query("COMMIT");
			} catch (error) {
				await client.query("ROLLBACK");
				throw error;
			} finally {
				client.release();
			}
		}

		async function column() {
			const { rows } = await pool.query<{
				column_default: string;
				is_nullable: string;
				data_type: string;
			}>(
				`SELECT column_default, is_nullable, data_type FROM information_schema.columns
				 WHERE table_schema = 'public' AND table_name = 'organization_statutory_preference'
					AND column_name = 'apply_jarbschg_to_minor_contractors'`,
			);
			return rows;
		}

		it("re-applies over a database that already has the column, twice", async () => {
			const before = await column();
			expect(before).toEqual([
				{ column_default: "false", is_nullable: "NO", data_type: "boolean" },
			]);

			await apply0337();
			await apply0337();

			expect(await column()).toEqual(before);
		});

		it("keeps flagging minor contractors for review in an organization's existing preferences", async () => {
			const before = await column();
			const organizationId = `t2022-minor-${crypto.randomUUID()}`;
			await pool.query(
				`ALTER TABLE "organization_statutory_preference" DROP COLUMN "apply_jarbschg_to_minor_contractors"`,
			);
			try {
				await pool.query(
					`INSERT INTO organization (id, name, slug, created_at) VALUES ($1, $1, $1, now())`,
					[organizationId],
				);
				await pool.query(
					`INSERT INTO organization_statutory_preference (organization_id, block_jarbschg_shift_publish)
					 VALUES ($1, true)`,
					[organizationId],
				);

				await apply0337();

				expect(await column()).toEqual(before);
				const { rows } = await pool.query(
					`SELECT block_jarbschg_shift_publish, apply_jarbschg_to_minor_contractors
					 FROM organization_statutory_preference WHERE organization_id = $1`,
					[organizationId],
				);
				expect(rows).toEqual([
					{ block_jarbschg_shift_publish: true, apply_jarbschg_to_minor_contractors: false },
				]);
			} finally {
				await apply0337();
				await pool.query(`DELETE FROM organization WHERE id = $1`, [organizationId]);
			}
		});
	});

	describe("migration 0368 (#2130)", () => {
		const CHECK = "organization_statutory_preference_arbzg_deviation_check";

		async function apply0367() {
			const migration = await readFile(
				new URL("../../drizzle/0368_arbzg_section_7_deviation.sql", import.meta.url),
				"utf8",
			);
			const client = await pool.connect();
			try {
				await client.query("BEGIN");
				await client.query("SET LOCAL search_path TO public");
				await client.query(migration);
				await client.query("COMMIT");
			} catch (error) {
				await client.query("ROLLBACK");
				throw error;
			} finally {
				client.release();
			}
		}

		async function deviation() {
			const columns = await pool.query<{
				column_name: string;
				column_default: string | null;
				is_nullable: string;
				data_type: string;
			}>(
				`SELECT column_name, column_default, is_nullable, data_type
				 FROM information_schema.columns
				 WHERE table_schema = 'public' AND table_name = 'organization_statutory_preference'
					AND column_name LIKE 'arbzg_deviation_%'
				 ORDER BY column_name`,
			);
			const check = await pool.query<{ definition: string }>(
				`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = $1`,
				[CHECK],
			);
			return { columns: columns.rows, check: check.rows.map((row) => row.definition) };
		}

		async function storedPreference(organizationId: string) {
			const { rows } = await pool.query(
				`SELECT warning_threshold_percent, arbzg_deviation_agreement_reference,
					arbzg_deviation_standard_window_weeks, arbzg_deviation_night_worker_window_weeks
				 FROM organization_statutory_preference WHERE organization_id = $1`,
				[organizationId],
			);
			return rows;
		}

		async function organization() {
			const organizationId = `t2130-deviation-${crypto.randomUUID()}`;
			await pool.query(
				`INSERT INTO organization (id, name, slug, created_at) VALUES ($1, $1, $1, now())`,
				[organizationId],
			);
			return organizationId;
		}

		it("re-applies over a database that already has the deviation, twice, keeping a stored one", async () => {
			const before = await deviation();
			expect(before.columns).toEqual([
				{
					column_name: "arbzg_deviation_agreement_reference",
					column_default: null,
					is_nullable: "YES",
					data_type: "text",
				},
				{
					column_name: "arbzg_deviation_night_worker_window_weeks",
					column_default: null,
					is_nullable: "YES",
					data_type: "integer",
				},
				{
					column_name: "arbzg_deviation_standard_window_weeks",
					column_default: null,
					is_nullable: "YES",
					data_type: "integer",
				},
			]);
			expect(before.check).toHaveLength(1);
			const organizationId = await organization();
			try {
				await pool.query(
					`INSERT INTO organization_statutory_preference (
						organization_id, warning_threshold_percent, arbzg_deviation_agreement_reference,
						arbzg_deviation_standard_window_weeks, arbzg_deviation_night_worker_window_weeks
					 ) VALUES ($1, 70, 'MTV Metall NRW, § 3 Nr. 2', 26, 8)`,
					[organizationId],
				);

				await apply0367();
				await apply0367();

				expect(await deviation()).toEqual(before);
				expect(await storedPreference(organizationId)).toEqual([
					{
						warning_threshold_percent: 70,
						arbzg_deviation_agreement_reference: "MTV Metall NRW, § 3 Nr. 2",
						arbzg_deviation_standard_window_weeks: 26,
						arbzg_deviation_night_worker_window_weeks: 8,
					},
				]);
			} finally {
				await pool.query(`DELETE FROM organization WHERE id = $1`, [organizationId]);
			}
		});

		it("leaves an organization's existing preferences without a deviation", async () => {
			const before = await deviation();
			const organizationId = await organization();
			// Dropping the columns drops the check over them too.
			await pool.query(
				`ALTER TABLE "organization_statutory_preference"
				 DROP COLUMN "arbzg_deviation_agreement_reference",
				 DROP COLUMN "arbzg_deviation_standard_window_weeks",
				 DROP COLUMN "arbzg_deviation_night_worker_window_weeks"`,
			);
			try {
				expect(await deviation()).toEqual({ columns: [], check: [] });
				await pool.query(
					`INSERT INTO organization_statutory_preference (organization_id, warning_threshold_percent)
					 VALUES ($1, 70)`,
					[organizationId],
				);

				await apply0367();

				expect(await deviation()).toEqual(before);
				expect(await storedPreference(organizationId)).toEqual([
					{
						warning_threshold_percent: 70,
						arbzg_deviation_agreement_reference: null,
						arbzg_deviation_standard_window_weeks: null,
						arbzg_deviation_night_worker_window_weeks: null,
					},
				]);
			} finally {
				await apply0367();
				await pool.query(`DELETE FROM organization WHERE id = $1`, [organizationId]);
			}
		});

		it("creates the check Drizzle declares, with the same verdict on every deviation", async () => {
			const declared = getTableConfig(organizationStatutoryPreference).checks.find(
				(check) => check.name === CHECK,
			);
			if (!declared) throw new Error("expected the deviation check in the Drizzle schema");
			const schemaExpression = new PgDialect().sqlToQuery(declared.value).sql;
			const { rows } = await pool.query<{ expression: string }>(
				`SELECT pg_get_expr(conbin, conrelid) AS expression FROM pg_constraint WHERE conname = $1`,
				[CHECK],
			);
			const migratedExpression = rows[0]?.expression;
			if (!migratedExpression) throw new Error("expected the deviation check in the database");

			// PostgreSQL normalizes both to the same constraint.
			const [migratedDefinition] = (await deviation()).check;
			const client = await pool.connect();
			try {
				await client.query("BEGIN");
				await client.query(
					`ALTER TABLE public.organization_statutory_preference DROP CONSTRAINT "${CHECK}",
					 ADD CONSTRAINT "${CHECK}" CHECK (${schemaExpression})`,
				);
				const rebuilt = await client.query<{ definition: string }>(
					`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = $1`,
					[CHECK],
				);
				expect(rebuilt.rows).toEqual([{ definition: migratedDefinition }]);
			} finally {
				await client.query("ROLLBACK");
				client.release();
			}

			const cases: readonly (readonly [
				reference: string | null,
				standardWeeks: number | null,
				nightWorkerWeeks: number | null,
				valid: boolean,
			])[] = [
				[null, null, null, true],
				["MTV Metall NRW, § 3 Nr. 2", 1, 52, true],
				["MTV Metall NRW, § 3 Nr. 2", 52, 1, true],
				["\t\u00a0x\n", 26, 8, true],
				// Letters and backslashes of the escapes are themselves ordinary characters.
				["t", 26, 8, true],
				["u", 26, 8, true],
				["\\", 26, 8, true],
				// JavaScript's trim() keeps a zero-width space.
				["\u200b", 26, 8, true],
				["x".repeat(500), 26, 8, true],
				[` ${"x".repeat(500)} `, 26, 8, true],
				["x".repeat(501), 26, 8, false],
				["", 26, 8, false],
				...[
					..."\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009",
					..."\u200a\u2028\u2029\u202f\u205f\u3000\ufeff",
				].map((blank) => [blank, 26, 8, false] as const),
				[" \t\r\n\u2003\ufeff", 26, 8, false],
				["MTV", 0, 8, false],
				["MTV", 53, 8, false],
				["MTV", 26, 0, false],
				["MTV", 26, 53, false],
				[null, 26, 8, false],
				["MTV", null, 8, false],
				["MTV", 26, null, false],
				["MTV", null, null, false],
			];
			const expected = cases.map(([reference, standard, night, valid]) => ({
				deviation: [reference, standard, night],
				valid,
			}));
			for (const expression of [schemaExpression, migratedExpression]) {
				const verdicts = [];
				for (const [reference, standard, night] of cases) {
					// Like a CHECK, an unknown result passes.
					const verdict = await pool.query<{ valid: boolean }>(
						`SELECT (${expression}) IS NOT FALSE AS valid
						 FROM (SELECT $1::text AS arbzg_deviation_agreement_reference,
							$2::integer AS arbzg_deviation_standard_window_weeks,
							$3::integer AS arbzg_deviation_night_worker_window_weeks) AS deviation`,
						[reference, standard, night],
					);
					verdicts.push({
						deviation: [reference, standard, night],
						valid: verdict.rows[0]?.valid,
					});
				}
				expect(verdicts).toEqual(expected);
			}
		});
	});

	it("declares in Drizzle every CHECK and foreign key the migration creates on statutory tables", async () => {
		// `drizzle-kit push` builds these tables from Drizzle, and re-applying 0333 then skips its
		// CREATE TABLE blocks: a constraint only in SQL would silently be missing on pushed databases.
		for (const table of [
			organizationStatutoryPreference,
			employeeStatutoryOffset,
			employeeStudyPeriod,
			employeeApprenticeRelease,
			employeeMaternityProtection,
			employeeMaternityWillingnessEvent,
			employeeMaternityEveningEnding,
		]) {
			const config = getTableConfig(table);
			const { rows } = await pool.query<{ conname: string }>(
				`SELECT conname FROM pg_constraint
				 WHERE conrelid = to_regclass($1) AND contype IN ('c', 'f')
				 ORDER BY conname`,
				[`public.${config.name}`],
			);
			const declared = [
				...config.checks.map((check) => check.name),
				...config.foreignKeys.map((foreignKey) => foreignKey.getName()),
			].sort();
			expect({ table: config.name, constraints: declared }).toEqual({
				table: config.name,
				constraints: rows.map((row) => row.conname),
			});
		}
	});

	it("declares in Drizzle every column the migrations add to statutory tables", async () => {
		for (const table of [
			organizationStatutoryPreference,
			employeeStatutoryOffset,
			employeeStudyPeriod,
			employeeApprenticeRelease,
			employeeMaternityProtection,
			employeeMaternityWillingnessEvent,
			employeeMaternityEveningEnding,
		]) {
			const config = getTableConfig(table);
			const { rows } = await pool.query<{ column_name: string }>(
				`SELECT column_name FROM information_schema.columns
				 WHERE table_schema = 'public' AND table_name = $1
				 ORDER BY column_name`,
				[config.name],
			);
			expect({
				table: config.name,
				columns: config.columns.map((column) => column.name).sort(),
			}).toEqual({ table: config.name, columns: rows.map((row) => row.column_name) });
		}
		expect(getTableConfig(employeeApprenticeRelease).columns.map((column) => column.name)).toEqual(
			expect.arrayContaining([
				"exam_release_id",
				"school_start_time",
				"school_end_time",
				"superseded_by_release_id",
			]),
		);
	});
});
