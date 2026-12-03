/** 手工销售活动按单一主关联核权。协作活动的来源及收据保持在原合同。 */
import { z } from "zod";
import { CrmIdSchema, CrmMemberIdSchema, CrmRevisionSchema } from "./contract-values";

export const CrmManualActivityScopeSchema = z.object({ objectType: z.enum(["customer", "opportunity", "lead"]), objectId: CrmIdSchema }).strict();
export type CrmManualActivityScope = z.infer<typeof CrmManualActivityScopeSchema>;
const summary = z.string().trim().min(1).max(1000);
const reason = z.string().trim().min(1).max(240);
const time = z.string().datetime({ precision: 3 });
const fields = z.object({ kind: z.enum(["call", "meeting", "communication"]), occurredAt: time, summary,
  participants: z.array(z.string().trim().min(1).max(120)).max(20) }).strict();

export const CrmManualActivitySchema = fields.extend({
  scope: CrmManualActivityScopeSchema, id: CrmIdSchema, createdBy: CrmMemberIdSchema, recordedAt: time,
  revision: CrmRevisionSchema, revoked: z.boolean()
});
export type CrmManualActivity = z.infer<typeof CrmManualActivitySchema>;
export const CreateCrmManualActivitySchema = fields.extend({ operationId: CrmIdSchema });

const change = z.object({ operationId: CrmIdSchema, expectedRevision: CrmRevisionSchema, reason }).strict();
export const ChangeCrmManualActivitySchema = z.discriminatedUnion("action", [
  change.extend({ action: z.literal("correct"), summary }),
  change.extend({ action: z.literal("revoke") })
]);
const outcome = z.enum(["created", "corrected", "revoked"]);
export const CrmManualActivityVersionSchema = z.object({
  activity: CrmManualActivitySchema, action: outcome, actorId: CrmMemberIdSchema, at: time, reason: reason.optional()
}).strict();
export type CrmManualActivityVersion = z.infer<typeof CrmManualActivityVersionSchema>;
export const CrmManualActivityReceiptSchema = z.object({
  operationId: CrmIdSchema, id: CrmIdSchema, scope: CrmManualActivityScopeSchema, action: outcome, revision: CrmRevisionSchema
}).strict();
export type CrmManualActivityReceipt = z.infer<typeof CrmManualActivityReceiptSchema>;
export const CrmManualActivityReceiptLookupSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("recorded"), receipt: CrmManualActivityReceiptSchema }).strict(),
  z.object({ status: z.literal("unavailable") }).strict()
]);
const cursor = z.object({ occurredAt: time, id: CrmIdSchema }).strict();
const limit = z.number().int().min(1).max(50).default(30);
export const CrmManualActivityQuerySchema = z.object({ before: cursor.optional(), limit,
  includeRevoked: z.boolean().default(false), includeArchived: z.boolean().default(false) }).strict();
export type CrmManualActivityQuery = z.infer<typeof CrmManualActivityQuerySchema>;
export const CrmManualActivityPageSchema = z.object({ rows: z.array(CrmManualActivitySchema).max(50), next: cursor.optional() }).strict();
export const CrmManualActivityHistoryQuerySchema = z.object({ before: CrmRevisionSchema.optional(), limit }).strict();
export const CrmManualActivityHistorySchema = z.object({
  entries: z.array(CrmManualActivityVersionSchema).max(50), next: CrmRevisionSchema.optional()
}).strict();
export const CRM_MANUAL_ACTIVITY_PERMISSIONS = [
  { resource: "activity", action: "create", name: "记录本人线索、客户或商机的销售活动" },
  { resource: "activity", action: "update", name: "修正或撤销获权销售活动" }
] as const;
