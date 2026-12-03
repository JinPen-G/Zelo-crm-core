/** 线索与客户身份分开。未核明的线索不自动创建 Person，公海只返回最小摘要。 */
import { z } from "zod";
import { CrmIdSchema, CrmMemberIdSchema, CrmRevisionSchema, CrmTaskReminderTimeSchema } from "./contract-values";
import { CrmCustomerNameSchema } from "./customer-contracts";
import { CrmContactChannelSchema } from "./contact-point-contracts";
import { CrmLeadTaskDispositionPlanSchema } from "./lead-task-contracts";

export const CrmLeadStateSchema = z.enum(["new", "following", "invalid", "converted"]);
export const CrmLeadKindSchema = z.enum(["unknown", "organization", "person"]);
export const CrmLeadFieldsSchema = z.object({
  name: CrmCustomerNameSchema, kind: CrmLeadKindSchema, sourceId: CrmIdSchema,
  demand: z.string().trim().min(1).max(1000), nextContactAt: CrmTaskReminderTimeSchema.nullable()
}).strict();
export const CrmLeadEngagementInputSchema = z.object({
  kind: z.enum(["phone", "email", "meeting", "other"]), occurredAt: CrmTaskReminderTimeSchema,
  summary: z.string().trim().min(1).max(1000)
}).strict();
export const CrmLeadSchema = CrmLeadFieldsSchema.extend({
  tenantId: CrmIdSchema, id: CrmIdSchema, ownerId: CrmMemberIdSchema.nullable(), state: CrmLeadStateSchema,
  archived: z.boolean(), invalidReason: z.string().min(1).max(240).nullable(), conversionId: CrmIdSchema.nullable(),
  engagement: CrmLeadEngagementInputSchema.extend({ recordedBy: CrmMemberIdSchema, recordedAt: CrmTaskReminderTimeSchema }).nullable(),
  contactPath: z.object({ pointId: CrmIdSchema, channel: CrmContactChannelSchema, pointRevision: CrmRevisionSchema,
    verifiedAt: CrmTaskReminderTimeSchema }).strict().optional(),
  revision: CrmRevisionSchema, createdBy: CrmMemberIdSchema, updatedBy: CrmMemberIdSchema,
  createdAt: CrmTaskReminderTimeSchema, updatedAt: CrmTaskReminderTimeSchema
}).strict();
export type CrmLead = z.infer<typeof CrmLeadSchema>;
export const CreateCrmLeadSchema = CrmLeadFieldsSchema.extend({ operationId: CrmIdSchema }).strict();
export const UpdateCrmLeadSchema = CrmLeadFieldsSchema.extend({ operationId: CrmIdSchema, expectedRevision: CrmRevisionSchema }).strict();
const command = z.object({ operationId: CrmIdSchema, expectedRevision: CrmRevisionSchema }).strict();
const reason = z.string().trim().min(1).max(240);
export const FollowCrmLeadSchema = command.extend({ engagement: CrmLeadEngagementInputSchema.optional(),
  contactPath: z.object({ pointId: CrmIdSchema, channel: CrmContactChannelSchema }).strict().optional() });
const taskPlan = CrmLeadTaskDispositionPlanSchema.default([]);
export const InvalidateCrmLeadSchema = command.extend({ reason, taskPlan });
export const RestoreCrmLeadSchema = command.extend({ reason, ownerId: CrmMemberIdSchema.nullable(), taskPlan });
export const AssignCrmLeadSchema = command.extend({ reason, ownerId: CrmMemberIdSchema, taskPlan });
export const ReturnCrmLeadToPoolSchema = command.extend({ reason, taskPlan });
export const ClaimCrmLeadSchema = command;
export const CrmLeadQuerySchema = z.object({
  scope: z.enum(["own", "tenant"]).default("own"), ownerId: CrmMemberIdSchema.optional(),
  state: CrmLeadStateSchema.optional(), sourceId: CrmIdSchema.optional(), search: z.string().trim().max(160).optional(),
  includeArchived: z.boolean().default(false), offset: z.number().int().min(0).max(1000000).default(0),
  limit: z.number().int().min(1).max(100).default(30)
}).strict();
export type CrmLeadQuery = z.infer<typeof CrmLeadQuerySchema>;
export const CrmLeadPageSchema = z.object({ rows: z.array(CrmLeadSchema).max(100), total: z.number().int().safe().nonnegative() }).strict();
export const CrmLeadPoolQuerySchema = z.object({
  sourceId: CrmIdSchema.optional(), search: z.string().trim().max(160).optional(),
  offset: z.number().int().min(0).max(1000000).default(0), limit: z.number().int().min(1).max(100).default(30)
}).strict();
export type CrmLeadPoolQuery = z.infer<typeof CrmLeadPoolQuerySchema>;
export const CrmLeadPoolEntrySchema = z.object({ id: CrmIdSchema, name: CrmCustomerNameSchema,
  kind: CrmLeadKindSchema, sourceId: CrmIdSchema, summary: z.string().min(1).max(240),
  revision: CrmRevisionSchema, createdAt: CrmTaskReminderTimeSchema }).strict();
export type CrmLeadPoolEntry = z.infer<typeof CrmLeadPoolEntrySchema>;
export const CrmLeadPoolPageSchema = z.object({ rows: z.array(CrmLeadPoolEntrySchema).max(100), total: z.number().int().safe().nonnegative() }).strict();
export const CrmLeadActionSchema = z.enum(["created", "updated", "following", "invalidated", "restored", "assigned", "returned", "claimed", "converted"]);
export const CrmLeadReceiptSchema = z.object({ operationId: CrmIdSchema, leadId: CrmIdSchema,
  action: CrmLeadActionSchema, revision: CrmRevisionSchema }).strict();
export type CrmLeadReceipt = z.infer<typeof CrmLeadReceiptSchema>;
export const CrmLeadReceiptLookupSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("recorded"), receipt: CrmLeadReceiptSchema }).strict(),
  z.object({ status: z.literal("unavailable") }).strict()
]);
export const CrmLeadVersionSchema = z.object({ lead: CrmLeadSchema, action: CrmLeadActionSchema,
  actorId: CrmMemberIdSchema, at: CrmTaskReminderTimeSchema, reason: reason.optional(),
  taskPlan: CrmLeadTaskDispositionPlanSchema.optional() }).strict();
export type CrmLeadVersion = z.infer<typeof CrmLeadVersionSchema>;
export const CrmLeadHistoryQuerySchema = z.object({ before: CrmRevisionSchema.optional(), limit: z.number().int().min(1).max(50).default(30) }).strict();
export const CrmLeadHistorySchema = z.object({ entries: z.array(CrmLeadVersionSchema).max(50), next: CrmRevisionSchema.optional() }).strict();
export const CrmLeadOptionsSchema = z.object({ timeZone: z.string().min(1).max(80),
  sources: z.array(z.object({ id: CrmIdSchema, name: z.string().min(1).max(80) }).strict()).max(100),
  readTenant: z.boolean(), assign: z.boolean(), assignTenant: z.boolean(), readPool: z.boolean(), claim: z.boolean(), returnPool: z.boolean(),
  contactPointsAvailable: z.boolean().optional(), leadTasksAvailable: z.boolean().optional(), leadTaskDispositionAvailable: z.boolean().optional()
}).strict();

export const CRM_LEAD_PERMISSIONS = [
  { resource: "lead", action: "read", name: "读取获权线索及本人原收据" },
  { resource: "lead", action: "create", name: "创建本人负责的线索" },
  { resource: "lead", action: "update", name: "修改本人线索资料" },
  { resource: "lead", action: "follow", name: "依据可用联系路径或实际接洽开始跟进线索" },
  { resource: "lead", action: "convert", name: "按预览将本人线索原子转为获权客户及后继对象" },
  { resource: "lead", action: "invalidate", name: "记录本人线索无效原因" },
  { resource: "lead", action: "restore", name: "恢复获权无效线索" },
  { resource: "lead", action: "assign", name: "分配可管理线索给有效 CRM 成员" },
  { resource: "lead", action: "assign-tenant", name: "管理本租户线索的分配与恢复" },
  { resource: "lead", action: "read-tenant", name: "读取本租户线索资料" },
  { resource: "lead", action: "pool-read", name: "读取线索公海最小摘要" },
  { resource: "lead", action: "claim", name: "领取当前可领取的公海线索" },
  { resource: "lead", action: "return-pool", name: "将可管理线索退回公海" }
] as const;
