/**
 * `audit_log` entity type and action of an on-call frame change (`frame-changes.ts`); the entity id
 * is the employee's. The audit cleanup keeps these entries while the employee exists.
 */
export const ON_CALL_FRAME_CHANGE_ENTITY = "employee_on_call_frame";
export const ON_CALL_FRAME_CHANGE_ACTION = "employee_on_call_frame.changed";
