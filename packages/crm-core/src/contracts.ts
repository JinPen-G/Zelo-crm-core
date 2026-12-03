/** CRM 自有业务合同。公共身份/绑定来自 Core 合同；这里不定义账号、订单或支付事实。 */
import { z } from "zod";
import { CrmIdSchema, CrmMemberIdSchema, CrmRevisionSchema } from "./contract-values";
export { CrmIdSchema, CrmMemberIdSchema, CrmRevisionSchema } from "./contract-values";

export const CRM_CORE_ID = "crm";
export const CRM_CORE_VERSION = "0.1.26";
export const CRM_DATA_VERSION = "0.1.23";
export const CRM_DATA_READABLE = Object.freeze({ minInclusive: "0.1.0", maxExclusive: "0.2.0" });
export const CrmTimeZoneSchema = z.string().min(1).max(80).refine(value => {
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
}, "须使用有效的 IANA 时区");
// CRM 首版录入币种；不表示支付渠道支持，默认币种不会改写历史金额或触发换汇。
export const CrmCurrencySchema = z.enum(["CNY", "HKD", "USD", "EUR", "JPY", "GBP", "SGD", "AUD", "CAD", "TWD"]);
export const CrmSettingsInputSchema = z.object({ timeZone: CrmTimeZoneSchema, defaultCurrency: CrmCurrencySchema }).strict();
export type CrmSettingsInput = z.infer<typeof CrmSettingsInputSchema>;
export const CrmStageRequirementSchema = z.enum(["expected_amount", "expected_close_date"]);
export const CrmStageSchema = z.object({
  id: CrmIdSchema, name: z.string().trim().min(1).max(80), probability: z.number().int().min(0).max(100),
  requirements: z.array(CrmStageRequirementSchema).max(2).optional()
}).strict();
export const CrmPipelineDefinitionSchema = z.object({ name: z.string().trim().min(1).max(80),
  stages: z.array(CrmStageSchema).min(1).max(30) }).strict();
export const CrmPipelineSchema = CrmPipelineDefinitionSchema.extend({ version: CrmRevisionSchema }).superRefine((value, ctx) => {
  if (new Set(value.stages.map(stage => stage.id)).size !== value.stages.length)
    ctx.addIssue({ code: "custom", message: "阶段标识不能重复" });
  for (const [index, stage] of value.stages.entries()) {
    if (stage.requirements && new Set(stage.requirements).size !== stage.requirements.length)
      ctx.addIssue({ code: "custom", path: ["stages", index, "requirements"], message: "阶段进入条件不能重复" });
  }
});
export type CrmPipeline = z.infer<typeof CrmPipelineSchema>;
export const PublishCrmPipelineSchema = CrmPipelineDefinitionSchema.extend({
  operationId: CrmIdSchema, expectedRevision: CrmRevisionSchema, reason: z.string().trim().min(1).max(240)
});
export const CrmPipelineHistoryQuerySchema = z.object({
  before: CrmRevisionSchema.optional(), limit: z.number().int().min(1).max(50).default(20)
}).strict();
export const CrmPipelinePublicationSchema = z.object({
  operatorId: CrmMemberIdSchema, publishedAt: z.string().datetime(), reason: z.string().trim().min(1).max(240)
}).strict();
export type CrmPipelinePublication = z.infer<typeof CrmPipelinePublicationSchema>;
export const CrmPipelineHistorySchema = z.object({
  currentVersion: CrmRevisionSchema,
  entries: z.array(z.object({ pipeline: CrmPipelineSchema, publication: CrmPipelinePublicationSchema.optional() }).strict()).max(50),
  next: CrmRevisionSchema.optional()
}).strict();
export function initialCrmPipeline(): CrmPipeline {
  return { version: 1, name: "默认销售流程", stages: [
    { id: "qualification", name: "需求确认", probability: 10 },
    { id: "proposal", name: "方案沟通", probability: 30 },
    { id: "negotiation", name: "商务协商", probability: 60 },
    { id: "decision", name: "待决策", probability: 80 }
  ] };
}
export const CrmSourceSchema = z.object({ id: CrmIdSchema, name: z.string().min(1).max(80), active: z.boolean() }).strict();
export const CrmSettingsSchema = CrmSettingsInputSchema.extend({ tenantId: CrmIdSchema, revision: CrmRevisionSchema,
  defaultSourceId: CrmIdSchema, sources: z.array(CrmSourceSchema).min(1).max(100),
  pipelineVersion: CrmRevisionSchema, createdBy: CrmMemberIdSchema, updatedBy: CrmMemberIdSchema,
  createdAt: z.string().datetime(), updatedAt: z.string().datetime() }).strict().superRefine((value, ctx) => {
    if (new Set(value.sources.map(source => source.id)).size !== value.sources.length
      || !value.sources.some(source => source.id === value.defaultSourceId && source.active))
      ctx.addIssue({ code: "custom", message: "CRM 必须保留唯一标识的来源和有效默认来源" });
  });
export type CrmSettings = z.infer<typeof CrmSettingsSchema>;
export const CrmConfigurationSchema = z.object({ settings: CrmSettingsSchema, pipeline: CrmPipelineSchema }).strict();
export type CrmConfiguration = z.infer<typeof CrmConfigurationSchema>;
export const UpdateCrmSettingsSchema = CrmSettingsInputSchema.extend({ operationId: CrmIdSchema, expectedRevision: CrmRevisionSchema }).strict();
export const CrmSettingsReceiptSchema = z.object({ operationId: CrmIdSchema, settings: CrmSettingsSchema }).strict();
export type CrmSettingsReceipt = z.infer<typeof CrmSettingsReceiptSchema>;
export const CrmReceiptLookupSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("recorded"), receipt: CrmSettingsReceiptSchema }).strict(),
  z.object({ status: z.literal("unavailable") }).strict()
]);
export type CrmReceiptLookup = z.infer<typeof CrmReceiptLookupSchema>;
export class CrmError extends Error {
  constructor(readonly code: "denied" | "not_initialized" | "revision_conflict" | "operation_conflict" | "already_initialized" | "not_found" | "state_conflict", message: string) {
    super(message); this.name = "CrmError";
  }
}
export * from "./customer-contracts";
export * from "./contact-contracts";
export * from "./contact-point-contracts";
export * from "./attachment-contracts";
export * from "./customer-access-contracts";
export * from "./manual-activity-contracts";
export * from "./customer-task-contracts";
export * from "./customer-history-contracts";
export * from "./task-reminder-contracts";
export * from "./customer-handoff-contracts";
export * from "./lead-contracts";
export * from "./lead-contact-point-contracts";
export * from "./lead-conversion-contracts";
export * from "./lead-task-contracts";
