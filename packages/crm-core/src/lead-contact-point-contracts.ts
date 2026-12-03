/** 线索联系点独立于客户关系。原结果不含联系值，转化前不会给自然人或客户授权。 */
import { z } from "zod";
import { CrmIdSchema, CrmRevisionSchema } from "./contract-values";
import { CrmContactPointSchema, CrmContactPreferenceInputSchema, CrmContactPreferenceSchema,
  CreateCrmContactPointSchema } from "./contact-point-contracts";

export const CrmLeadContactPointSchema = CrmContactPointSchema.omit({ customerId: true, contactId: true })
  .extend({ leadId: CrmIdSchema });
export type CrmLeadContactPoint = z.infer<typeof CrmLeadContactPointSchema>;
export const CreateCrmLeadContactPointSchema = CreateCrmContactPointSchema.omit({ contactId: true });
const change = z.object({ operationId: CrmIdSchema, expectedRevision: CrmRevisionSchema }).strict();
export const ChangeCrmLeadContactPointSchema = z.discriminatedUnion("action", [
  change.extend({ action: z.literal("retire") }),
  change.extend({ action: z.literal("preference"), evidence: CrmContactPreferenceInputSchema })
]);
export const CrmLeadContactPointQuerySchema = z.object({ includeRetired: z.boolean().default(false),
  offset: z.number().int().min(0).max(1000000).default(0), limit: z.number().int().min(1).max(100).default(30) }).strict();
export type CrmLeadContactPointQuery = z.infer<typeof CrmLeadContactPointQuerySchema>;
export const CrmLeadContactPointPageSchema = z.object({ rows: z.array(CrmLeadContactPointSchema).max(100),
  total: z.number().int().safe().nonnegative() }).strict();
export const CrmLeadContactPointReceiptSchema = z.object({ operationId: CrmIdSchema, leadId: CrmIdSchema,
  pointId: CrmIdSchema, revision: CrmRevisionSchema, action: z.enum(["created", "retired", "preference_recorded"]) }).strict();
export type CrmLeadContactPointReceipt = z.infer<typeof CrmLeadContactPointReceiptSchema>;
export const CrmLeadContactPointReceiptLookupSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("recorded"), receipt: CrmLeadContactPointReceiptSchema }).strict(),
  z.object({ status: z.literal("unavailable") }).strict()
]);
export const CrmLeadContactPointHistoryQuerySchema = z.object({ before: CrmRevisionSchema.optional(),
  limit: z.number().int().min(1).max(50).default(30) }).strict();
export const CrmLeadContactPointHistorySchema = z.object({ entries: z.array(CrmContactPreferenceSchema).max(50),
  next: CrmRevisionSchema.optional() }).strict();
export const CRM_LEAD_CONTACT_POINT_PERMISSIONS = [
  { resource: "lead-contact-point", action: "read", name: "读取本人线索联系方式、依据与原结果" },
  { resource: "lead-contact-point", action: "create", name: "录入本人线索联系方式" },
  { resource: "lead-contact-point", action: "update", name: "维护本人线索联系方式及联系依据" },
  { resource: "lead-contact-point", action: "scope-denial", name: "记录跨关系的线索联系拒绝或暂停" }
] as const;
