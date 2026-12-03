/** 联系点属于 CRM 关系。联系依据按联系点、渠道和用途分别记录。 */
import { z } from "zod";
import { CrmIdSchema, CrmMemberIdSchema, CrmRevisionSchema } from "./contract-values";

export const CrmContactPointKindSchema = z.enum(["email", "phone"]);
export const CrmContactChannelSchema = z.enum(["email", "call", "sms"]);
export const CrmContactPurposeSchema = z.enum(["sales_follow_up", "service", "marketing"]);
export const CrmContactDecisionSchema = z.enum(["unknown", "allowed", "denied"]);
export const CrmContactEvidenceScopeSchema = z.enum(["relationship", "destination", "unresolved"]);
const source = z.string().trim().min(1).max(240);
const value = z.string().trim().min(1).max(254);
export const CrmContactPointRelationSchema = z.object({ contactId: CrmIdSchema.optional() }).strict();

export const CrmContactPreferenceInputSchema = z.object({
  channel: CrmContactChannelSchema, purpose: CrmContactPurposeSchema, decision: CrmContactDecisionSchema,
  scope: CrmContactEvidenceScopeSchema, source, observedAt: z.string().datetime()
}).strict();
export type CrmContactPreferenceInput = z.infer<typeof CrmContactPreferenceInputSchema>;
export const CrmContactPreferenceSchema = CrmContactPreferenceInputSchema.extend({
  recordedBy: CrmMemberIdSchema, recordedAt: z.string().datetime(), revision: CrmRevisionSchema
}).strict();
export type CrmContactPreference = z.infer<typeof CrmContactPreferenceSchema>;

export const CrmContactPointSchema = CrmContactPointRelationSchema.extend({
  id: CrmIdSchema, customerId: CrmIdSchema, kind: CrmContactPointKindSchema, value, source,
  revision: CrmRevisionSchema, createdBy: CrmMemberIdSchema, createdAt: z.string().datetime(),
  retiredAt: z.string().datetime().optional(), preferences: z.array(CrmContactPreferenceSchema).max(6)
}).strict();
export type CrmContactPoint = z.infer<typeof CrmContactPointSchema>;

export const CrmContactPointQuerySchema = CrmContactPointRelationSchema.extend({
  includeRetired: z.boolean().default(false),
  offset: z.number().int().min(0).max(1000000).default(0),
  limit: z.number().int().min(1).max(100).default(30)
}).strict();
export type CrmContactPointQuery = z.infer<typeof CrmContactPointQuerySchema>;
export const CrmContactPointPageSchema = z.object({
  rows: z.array(CrmContactPointSchema).max(100), total: z.number().int().safe().nonnegative()
}).strict();
export const CrmContactBasisQuerySchema = CrmContactPointRelationSchema.extend({
  channel: CrmContactChannelSchema, purpose: CrmContactPurposeSchema
});
export const CrmContactBasisSchema = z.object({
  decision: CrmContactDecisionSchema
}).strict();

export const CreateCrmContactPointSchema = CrmContactPointRelationSchema.extend({
  operationId: CrmIdSchema, kind: CrmContactPointKindSchema, value, source
}).strict();
const change = CrmContactPointRelationSchema.extend({ operationId: CrmIdSchema, expectedRevision: CrmRevisionSchema });
export const ChangeCrmContactPointSchema = z.discriminatedUnion("action", [
  change.extend({ action: z.literal("retire") }),
  change.extend({ action: z.literal("preference"), evidence: CrmContactPreferenceInputSchema })
]);
export const CrmContactPointReceiptQuerySchema = CrmContactPointRelationSchema.extend({ operationId: CrmIdSchema });
export const CrmContactPointReceiptSchema = CrmContactPointReceiptQuerySchema.extend({
  customerId: CrmIdSchema, pointId: CrmIdSchema, revision: CrmRevisionSchema,
  action: z.enum(["created", "retired", "preference_recorded"])
}).strict();
export type CrmContactPointReceipt = z.infer<typeof CrmContactPointReceiptSchema>;
export const CrmContactPointReceiptLookupSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("recorded"), receipt: CrmContactPointReceiptSchema }).strict(),
  z.object({ status: z.literal("unavailable") }).strict()
]);
export type CrmContactPointReceiptLookup = z.infer<typeof CrmContactPointReceiptLookupSchema>;

export const CRM_CONTACT_POINT_PERMISSIONS = [
  { resource: "contact-point", action: "read", name: "读取获权联系方式和联系偏好" },
  { resource: "contact-point", action: "create", name: "录入获权联系方式" },
  { resource: "contact-point", action: "update", name: "停用联系方式或记录联系偏好" },
  { resource: "contact-point", action: "scope-denial", name: "记录影响其他关系的联系拒绝或暂停" }
] as const;
