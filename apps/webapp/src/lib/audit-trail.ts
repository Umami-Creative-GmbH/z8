/** The audit write module lives in `lib/audit/trail.ts`. */
export {
	type AuditEntityType,
	type AuditInsertClient,
	type AuditRecord,
	AuditTrail,
	recordStandalone,
	unforwardedAuditTrail,
	withAuditTrail,
	withCallerAuditTrail,
} from "@/lib/audit/trail";
