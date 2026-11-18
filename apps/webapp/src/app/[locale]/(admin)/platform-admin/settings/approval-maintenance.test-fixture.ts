import { randomUUID } from "node:crypto";
import { integrationAdminPool, verifySuiteDatabase } from "@/test/integration-database";

/** Owned synthetic domain rows only. Auth/membership/grants must already exist via public setup/actions. */
export async function seedMaintenanceFixture(organizationId: string, ambiguous = false) {
	await verifySuiteDatabase();
	const pool = integrationAdminPool();
	const org = await pool.query("select name from organization where id=$1", [organizationId]);
	if (org.rows[0]?.name !== "R057 owned maintenance fixture")
		throw Error("Owned public-created fixture organization required");
	const person = await pool.query(
		"select id from employee where organization_id=$1 order by id limit 1",
		[organizationId],
	);
	if (!person.rows[0]) throw Error("Public-created employee prerequisite unavailable");
	const employeeId = person.rows[0].id;
	const sourceId = randomUUID(),
		approvalId = randomUUID(),
		legacyId = ambiguous ? approvalId : randomUUID(),
		stageId = randomUUID(),
		categoryId = randomUUID();
	const client = await pool.connect();
	try {
		await client.query("begin");
		await client.query(
			"insert into absence_category(id,organization_id,type,name,counts_against_vacation,updated_at) values($1,$2,'home_office','R057 synthetic category',false,now())",
			[categoryId, organizationId],
		);
		await client.query(
			"insert into absence_entry(id,organization_id,employee_id,category_id,start_date,end_date,status,updated_at) values($1,$2,$3,$4,'2026-11-02','2026-11-02','approved',now())",
			[sourceId, organizationId, employeeId, categoryId],
		);
		await client.query(
			"insert into approval_workflow(id,organization_id,workflow_type,source_type,source_id,status,policy_snapshot,context_snapshot,display_snapshot,updated_at) values($1,$2,'absence','absence_entry',$3,'pending','{}','{}','{}',now())",
			[approvalId, organizationId, sourceId],
		);
		await client.query(
			"insert into approval_request(id,organization_id,entity_type,entity_id,requested_by,approver_id,status,updated_at) values($1,$2,'absence_entry',$3,$4,$4,'pending',now())",
			[legacyId, organizationId, sourceId, employeeId],
		);
		await client.query(
			"insert into approval_workflow_stage(id,organization_id,workflow_id,stage_order,label,resolver_snapshot,activation_mode,legacy_approval_request_id,updated_at) values($1,$2,$3,0,'R057 linked stage','{}','all',$4,now())",
			[stageId, organizationId, approvalId, legacyId],
		);
		await client.query(
			"update absence_entry set approval_workflow_id=$1 where id=$2 and organization_id=$3",
			[approvalId, sourceId, organizationId],
		);
		await client.query("commit");
	} catch (error) {
		await client.query("rollback");
		throw error;
	} finally {
		client.release();
	}
	return { organizationId, sourceId, approvalId, legacyId, stageId, categoryId };
}

export async function readMaintenanceFixture(
	target: Awaited<ReturnType<typeof seedMaintenanceFixture>>,
) {
	await verifySuiteDatabase();
	const pool = integrationAdminPool();
	const source = await pool.query(
		"select id,status,start_date::text,end_date::text,approval_workflow_id from absence_entry where id=$1 and organization_id=$2",
		[target.sourceId, target.organizationId],
	);
	const workflow = await pool.query(
		"select id from approval_workflow where id=$1 and organization_id=$2",
		[target.approvalId, target.organizationId],
	);
	const legacy = await pool.query(
		"select id from approval_request where id=$1 and organization_id=$2",
		[target.legacyId, target.organizationId],
	);
	const stages = await pool.query(
		"select id from approval_workflow_stage where id=$1 and organization_id=$2",
		[target.stageId, target.organizationId],
	);
	return { source: source.rows, workflow: workflow.rows, legacy: legacy.rows, stages: stages.rows };
}
