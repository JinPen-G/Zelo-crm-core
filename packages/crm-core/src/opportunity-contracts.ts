/** 商机的正向金额使用十进制字符串，未填值与零值分开。 */
import { z } from "zod";
import { CrmIdSchema, CrmMemberIdSchema, CrmRevisionSchema } from "./contract-values";
import { CrmCurrencySchema, CrmStageSchema } from "./contracts";

const title = z.string().trim().min(1).max(160);
const reason = z.string().trim().min(1).max(240);
export const CrmOpportunityDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$(?![\s\S])/);
export const CrmOpportunityAmountSchema = z.object({
  value: z.string().regex(/^(?:0|[1-9][0-9]{0,13})(?:\.[0-9]{1,2})?$(?![\s\S])/),
  currency: CrmCurrencySchema
}).strict();
const percentage = z.number().int().min(0).max(100);
const probabilityOverride = z.object({ value: percentage, reason }).strict();
const probability = z.discriminatedUnion("source", [
  z.object({ source: z.literal("stage"), value: percentage }).strict(),
  probabilityOverride.extend({ source: z.literal("manual") })
]);
const card = z.object({
  id: CrmIdSchema, customerId: CrmIdSchema, ownerId: CrmMemberIdSchema, title,
  pipelineVersion: CrmRevisionSchema, stageId: CrmIdSchema, stageEnteredAt: z.string().datetime(),
  expectedCloseDate: CrmOpportunityDateSchema.nullable(), revision: CrmRevisionSchema,
  createdAt: z.string().datetime(), updatedAt: z.string().datetime()
}).strict();
export const CrmOpportunityRecordSchema = card.extend({
  expectedAmount: CrmOpportunityAmountSchema.nullable(), probability
});
export type CrmOpportunityRecord = z.infer<typeof CrmOpportunityRecordSchema>;
export const CrmOpportunitySchema = card.extend({
  expectedAmount: CrmOpportunityAmountSchema.nullable().optional(), probability: probability.optional()
});
export type CrmOpportunity = z.infer<typeof CrmOpportunitySchema>;
export const CrmOpportunityAccessFieldsSchema = z.object({
  readAmount: z.boolean(), writeAmount: z.boolean(), readProbability: z.boolean(), overrideProbability: z.boolean(), redirectStage: z.boolean()
}).strict();
export type CrmOpportunityAccessFields = z.infer<typeof CrmOpportunityAccessFieldsSchema>;

const operation = z.object({ operationId: CrmIdSchema }).strict();
const existing = operation.extend({ expectedRevision: CrmRevisionSchema });
export const CreateCrmOpportunitySchema = operation.extend({
  expectedPipelineVersion: CrmRevisionSchema, title, expectedCloseDate: CrmOpportunityDateSchema.optional(),
  expectedAmount: CrmOpportunityAmountSchema.optional()
});
export const UpdateCrmOpportunitySchema = existing.extend({
  title, expectedCloseDate: CrmOpportunityDateSchema.nullable().optional(),
  expectedAmount: CrmOpportunityAmountSchema.nullable().optional(),
  probabilityOverride: probabilityOverride.nullable().optional()
});
export const MoveCrmOpportunitySchema = existing.extend({
  stageId: CrmIdSchema, reason, probabilityOverride: probabilityOverride.optional()
});
export const CrmOpportunityListQuerySchema = z.object({
  after: CrmIdSchema.optional(), limit: z.number().int().min(1).max(50).default(20)
}).strict();
export const CrmOpportunityListSchema = z.object({
  rows: z.array(CrmOpportunitySchema).max(50), next: CrmIdSchema.optional()
}).strict();
export const CrmOpportunityStageEventSchema = z.object({
  revision: CrmRevisionSchema, actorId: CrmMemberIdSchema, at: z.string().datetime(), pipelineVersion: CrmRevisionSchema,
  previousStageId: CrmIdSchema.optional(), stageId: CrmIdSchema, reason: reason.optional()
}).strict();
export type CrmOpportunityStageEvent = z.infer<typeof CrmOpportunityStageEventSchema>;
export const CrmOpportunityTimelineSchema = z.object({
  entries: z.array(CrmOpportunityStageEventSchema).max(50), next: CrmRevisionSchema.optional()
}).strict();
export const CrmOpportunityTimelineQuerySchema = z.object({
  before: CrmRevisionSchema.optional(), limit: z.number().int().min(1).max(50).default(20)
}).strict();
const pipelineView = z.object({ version: CrmRevisionSchema, name: z.string().min(1).max(80),
  stages: z.array(CrmStageSchema.extend({ probability: percentage.optional() })).min(1).max(30)
}).strict();
export const CrmOpportunityDetailSchema = z.object({
  opportunity: CrmOpportunitySchema, pipeline: pipelineView, fields: CrmOpportunityAccessFieldsSchema
}).strict();
export const CrmOpportunityCreateOptionsSchema = z.object({
  pipeline: pipelineView, defaultCurrency: CrmCurrencySchema, fields: CrmOpportunityAccessFieldsSchema
}).strict();
export const CrmOpportunityReceiptSchema = z.object({
  opportunityId: CrmIdSchema, customerId: CrmIdSchema, operationId: CrmIdSchema, revision: CrmRevisionSchema,
  action: z.enum(["created", "updated", "moved"])
}).strict();
export type CrmOpportunityReceipt = z.infer<typeof CrmOpportunityReceiptSchema>;
export const CrmOpportunityReceiptLookupSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("recorded"), receipt: CrmOpportunityReceiptSchema }).strict(),
  z.object({ status: z.literal("unavailable") }).strict()
]);

export const CRM_OPPORTUNITY_PERMISSIONS = [
  { resource: "opportunity", action: "read", name: "查看获权商机" },
  { resource: "opportunity", action: "create", name: "在本人负责的客户下新建商机" },
  { resource: "opportunity", action: "update", name: "编辑及推进获权商机" },
  { resource: "opportunity", action: "stage-redirect", name: "回退或跳转获权商机阶段" },
  { resource: "opportunity", action: "amount-read", name: "读取商机预计金额" },
  { resource: "opportunity", action: "amount-write", name: "编辑商机预计金额" },
  { resource: "opportunity", action: "probability-read", name: "读取商机预测概率" },
  { resource: "opportunity", action: "probability-override", name: "覆盖商机默认预测概率" }
] as const;
