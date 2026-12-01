/**
 * The condition recorded with every equipment handover, receipt and custody proposal.
 * Kept free of imports so the schema and client-safe contracts share one list.
 */
export const EQUIPMENT_CONDITIONS = ["good", "worn", "damaged", "unknown"] as const;
export type EquipmentCondition = (typeof EQUIPMENT_CONDITIONS)[number];
