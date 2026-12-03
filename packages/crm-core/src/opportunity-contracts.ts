/** 商机的正向金额使用十进制字符串，未填值与零值分开。 */
import { z } from "zod";
import { CrmIdSchema, CrmMemberIdSchema, CrmRevisionSchema } from "./contract-values";
import { CrmOpportunityTaskPlanSchema } from "./opportunity-task-contracts";
export * from "./opportunity-task-contracts";
import { CrmFileIdSchema } from "./attachment-contracts";
import { CrmCustomerNameSchema, CrmPartyKindSchema } from "./customer-contracts";
import { CrmContactPointKindSchema, CrmContactPointSchema } from "./contact-point-contracts";
import { CrmCurrencySchema, CrmStageRequirementSchema, CrmStageSchema } from "./contracts";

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
  status: z.enum(["open", "won", "lost"]).default("open"), currentCloseId: CrmIdSchema.optional(),
  createdLocalDate: CrmOpportunityDateSchema.optional(),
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
export const CrmOpportunityStakeholderSchema = z.object({
  contactId: CrmIdSchema.nullable(), role: z.string().trim().min(1).max(80), pointIds: z.array(CrmIdSchema).max(10)
}).strict();
export type CrmOpportunityStakeholder = z.infer<typeof CrmOpportunityStakeholderSchema>;
export const ChangeCrmOpportunityStakeholderSchema = z.discriminatedUnion("action", [
  existing.extend({ action: z.literal("save"), stakeholder: CrmOpportunityStakeholderSchema }),
  existing.extend({ action: z.literal("remove"), contactId: CrmIdSchema.nullable() })
]);
export const CrmOpportunityStakeholdersSchema = z.object({
  opportunityId: CrmIdSchema, revision: CrmRevisionSchema, customerKind: CrmPartyKindSchema, customerName: CrmCustomerNameSchema,
  relationshipScope: z.enum(["customer", "opportunity"]).optional(),
  entries: z.array(CrmOpportunityStakeholderSchema.extend({
    displayName: CrmCustomerNameSchema.optional(), active: z.boolean(),
    points: z.array(z.discriminatedUnion("active", [
      z.object({ id: CrmIdSchema, active: z.literal(true), kind: CrmContactPointKindSchema, value: CrmContactPointSchema.shape.value }).strict(),
      z.object({ id: CrmIdSchema, active: z.literal(false) }).strict()
    ])).max(10)
  })).max(50)
}).strict();
export const MoveCrmOpportunitySchema = existing.extend({
  stageId: CrmIdSchema, reason, probabilityOverride: probabilityOverride.optional()
});
const closeCommand = existing.extend({ date: CrmOpportunityDateSchema, taskPlan: CrmOpportunityTaskPlanSchema.optional() });
export const CloseCrmOpportunitySchema = z.discriminatedUnion("outcome", [
  closeCommand.extend({ outcome: z.literal("won"), amount: CrmOpportunityAmountSchema, zeroReason: reason.optional(),
    evidence: z.object({ source: z.string().trim().min(1).max(120), description: reason,
      verification: z.enum(["reported", "verified"]), fileIds: z.array(CrmFileIdSchema).max(10).optional() }).strict() }),
  closeCommand.extend({ outcome: z.literal("lost"), reason, competitor: z.string().trim().min(1).max(120).optional(),
    note: z.string().trim().min(1).max(240).optional() })
]);
export const ReopenCrmOpportunitySchema = existing.extend({ closeId: CrmIdSchema, expectedPipelineVersion: CrmRevisionSchema,
  stageId: CrmIdSchema, reason, basis: z.enum(["correction", "resumed_purchase"]), probabilityOverride: probabilityOverride.optional() });
const migrationSelection = z.object({
  expectedRevision: CrmRevisionSchema, sourceVersion: CrmRevisionSchema, sourceStageId: CrmIdSchema,
  targetVersion: CrmRevisionSchema, targetStageId: CrmIdSchema
}).strict();
export const PreviewCrmOpportunityMigrationSchema = migrationSelection;
const migrationStage = z.object({ id: CrmIdSchema, name: z.string().min(1).max(80) }).strict();
const previewFingerprint = z.string().regex(/^[a-f0-9]{64}$/);
export const CrmOpportunityMigrationPreviewSchema = z.object({
  selection: migrationSelection, sourceStage: migrationStage, targetStage: migrationStage,
  conditions: z.array(z.object({ requirement: CrmStageRequirementSchema,
    status: z.enum(["met", "missing", "restricted"]) }).strict()).max(2),
  probability: z.object({ before: probability, after: percentage }).strict().optional(),
  previewFingerprint
}).strict();
export const MigrateCrmOpportunitySchema = operation.extend({ selection: migrationSelection, previewFingerprint, reason });
type CrmOpportunityMigrationPreview = z.infer<typeof CrmOpportunityMigrationPreviewSchema>;
export type CrmOpportunityMigrationSelection = CrmOpportunityMigrationPreview["selection"];
const closeSnapshot = z.object({
  id: CrmIdSchema, revision: CrmRevisionSchema, opportunityId: CrmIdSchema, customerId: CrmIdSchema,
  date: CrmOpportunityDateSchema, timeZone: z.string().min(1).max(80), recordedAt: z.string().datetime(),
  actorId: CrmMemberIdSchema, ownerId: CrmMemberIdSchema, pipelineVersion: CrmRevisionSchema,
  stageId: CrmIdSchema, stageName: z.string().min(1).max(80), expectedCloseDate: CrmOpportunityDateSchema.nullable(),
  expectedAmount: CrmOpportunityAmountSchema.nullable().optional()
}).strict();
const closedWon = closeSnapshot.extend({ outcome: z.literal("won"),
  amount: CrmOpportunityAmountSchema.optional(), zeroReason: reason.optional(),
  evidence: z.object({ source: z.string().min(1).max(120), description: reason,
    verification: z.enum(["reported", "verified"]) }).strict() });
const closedLost = closeSnapshot.extend({ outcome: z.literal("lost"), reason,
  competitor: z.string().min(1).max(120).optional(), note: reason.optional() });
export const CrmOpportunityCloseViewSchema = z.discriminatedUnion("outcome", [closedWon, closedLost]);
export const CrmOpportunityCloseRecordSchema = z.discriminatedUnion("outcome", [
  closedWon.extend({ amount: CrmOpportunityAmountSchema, expectedAmount: CrmOpportunityAmountSchema.nullable() }),
  closedLost.extend({ expectedAmount: CrmOpportunityAmountSchema.nullable() })
]);
export type CrmOpportunityCloseRecord = z.infer<typeof CrmOpportunityCloseRecordSchema>;
export const CrmOpportunityCloseHistorySchema = z.object({
  entries: z.array(CrmOpportunityCloseViewSchema).max(50), next: CrmRevisionSchema.optional()
}).strict();
export const CrmOpportunityListQuerySchema = z.object({
  after: CrmIdSchema.optional(), limit: z.number().int().min(1).max(50).default(20)
}).strict();
export const CrmOpportunityListSchema = z.object({
  rows: z.array(CrmOpportunitySchema).max(50), next: CrmIdSchema.optional()
}).strict();
export const CrmOpportunityStageEventSchema = z.object({
  revision: CrmRevisionSchema, actorId: CrmMemberIdSchema, at: z.string().datetime(), pipelineVersion: CrmRevisionSchema,
  previousStageId: CrmIdSchema.optional(), stageId: CrmIdSchema, stageName: z.string().min(1).max(80).optional(), reason: reason.optional(),
  previousPipelineVersion: CrmRevisionSchema.optional(), reopenedCloseId: CrmIdSchema.optional(),
  reopenBasis: z.enum(["correction", "resumed_purchase"]).optional()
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
export const CrmOpportunityBoardQuerySchema = z.object({
  pipelineVersion: CrmRevisionSchema.optional(), after: CrmIdSchema.optional(), versionsBefore: CrmRevisionSchema.optional(),
  limit: z.number().int().min(1).max(50).default(30)
}).strict();
export const CrmOpportunityBoardSchema = z.object({
  pipeline: pipelineView, currentVersion: CrmRevisionSchema, versions: z.array(CrmRevisionSchema).max(30),
  nextVersionPage: CrmRevisionSchema.optional(), next: CrmIdSchema.optional(), canRedirect: z.boolean(),
  rows: z.array(z.object({ customerName: CrmCustomerNameSchema, opportunity: CrmOpportunitySchema }).strict()).max(50)
}).strict();
export const CrmOpportunityDetailSchema = z.object({
  opportunity: CrmOpportunitySchema, pipeline: pipelineView, currentPipeline: pipelineView, fields: CrmOpportunityAccessFieldsSchema,
  today: CrmOpportunityDateSchema
}).strict();
export const CrmOpportunityCreateOptionsSchema = z.object({
  pipeline: pipelineView, defaultCurrency: CrmCurrencySchema, fields: CrmOpportunityAccessFieldsSchema, today: CrmOpportunityDateSchema,
  canCreate: z.boolean().optional()
}).strict();
export const CrmOpportunityReceiptSchema = z.object({
  opportunityId: CrmIdSchema, customerId: CrmIdSchema, operationId: CrmIdSchema, revision: CrmRevisionSchema,
  action: z.enum(["created", "updated", "moved", "closed", "reopened", "migrated", "stakeholder_saved", "stakeholder_removed", "task_created", "task_resolved"]),
  // 新待办操作保存最小目标映射；既有只含商机编号的历史收据仍可读取，不据此重发。
  taskId: CrmIdSchema.optional(), taskRevision: CrmRevisionSchema.optional()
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
  { resource: "opportunity", action: "close", name: "记录商机赢单或失单" },
  { resource: "opportunity", action: "reopen", name: "重新打开已关闭商机" },
  { resource: "opportunity", action: "stakeholder-edit", name: "管理商机采购参与人与联系点关联" },
  { resource: "opportunity", action: "migrate", name: "逐笔迁移开放商机的流程版本" },
  { resource: "opportunity", action: "stage-redirect", name: "回退或跳转获权商机阶段" },
  { resource: "opportunity", action: "amount-read", name: "读取商机预计金额" },
  { resource: "opportunity", action: "amount-write", name: "编辑商机预计金额" },
  { resource: "opportunity", action: "probability-read", name: "读取商机预测概率" },
  { resource: "opportunity", action: "probability-override", name: "覆盖商机默认预测概率" }
] as const;
