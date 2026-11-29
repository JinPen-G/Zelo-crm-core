/** 客户主关联的已发生服务记录和待跟进任务；租赁完成事实须由原来源参加者确认。 */
import { z } from "zod";
import { CoreObjectReferenceSchema } from "@rental-os/core-contracts";
import { CrmIdSchema, CrmMemberIdSchema, CrmRevisionSchema } from "./contract-values";

const source = z.object({ reference: CoreObjectReferenceSchema, eventId: z.string().min(1).max(128),
  receipt: z.object({ type: z.string().min(1).max(80), id: z.string().min(1).max(191) }).strict(),
  occurredAt: z.string().datetime({ precision: 3 }), factsHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export const CrmServiceSourceSchema = source;
export type CrmServiceSource = z.infer<typeof source>;
export const CrmActivitySchema = z.object({ tenantId: CrmIdSchema, id: CrmIdSchema, customerId: CrmIdSchema,
  operationId: CrmIdSchema,
  kind: z.literal("service_completed"), source, collaborationId: z.string().min(1).max(128),
  summary: z.string().min(1).max(300), occurredAt: z.string().datetime({ precision: 3 }),
  recordedAt: z.string().datetime({ precision: 3 }), createdBy: CrmMemberIdSchema, revision: CrmRevisionSchema,
  revoked: z.boolean() }).strict();
export type CrmActivity = z.infer<typeof CrmActivitySchema>;
export const CrmFollowUpTaskSchema = z.object({ tenantId: CrmIdSchema, id: CrmIdSchema, customerId: CrmIdSchema,
  operationId: CrmIdSchema,
  activityId: CrmIdSchema, collaborationId: z.string().min(1).max(128), title: z.string().min(1).max(160),
  assigneeId: CrmMemberIdSchema, dueAt: z.string().datetime({ precision: 3 }),
  state: z.enum(["pending", "completed", "cancelled"]), revision: CrmRevisionSchema,
  createdBy: CrmMemberIdSchema, createdAt: z.string().datetime({ precision: 3 }), updatedAt: z.string().datetime({ precision: 3 }) }).strict();
export type CrmFollowUpTask = z.infer<typeof CrmFollowUpTaskSchema>;
export const CrmRecordServiceSchema = z.object({ operationId: CrmIdSchema, customerId: CrmIdSchema,
  customerRevision: CrmRevisionSchema, collaborationId: z.string().min(1).max(128), sourceEventId: z.string().min(1).max(128) }).strict();
export type CrmRecordService = z.infer<typeof CrmRecordServiceSchema>;
export const CrmCreateFollowUpSchema = z.object({ operationId: CrmIdSchema, customerId: CrmIdSchema,
  customerRevision: CrmRevisionSchema, activityId: CrmIdSchema, collaborationId: z.string().min(1).max(128),
  assigneeId: CrmMemberIdSchema, dueAt: z.string().datetime({ precision: 3 }), title: z.string().trim().min(1).max(160) }).strict();
export const CrmTimelineReceiptSchema = z.object({ operationId: CrmIdSchema,
  action: z.enum(["activity.recordService", "task.createFollowUp"]), customerId: CrmIdSchema,
  objectId: CrmIdSchema, revision: CrmRevisionSchema }).strict();
export type CrmTimelineReceipt = z.infer<typeof CrmTimelineReceiptSchema>;
export const CrmTimelineReceiptLookupSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("recorded"), receipt: CrmTimelineReceiptSchema }).strict(),
  z.object({ status: z.literal("unavailable") }).strict()
]);
export const CrmTimelineQuerySchema = z.object({ customerId: CrmIdSchema, offset: z.number().int().min(0).max(1000000).default(0),
  limit: z.number().int().min(1).max(100).default(30) }).strict();
export const CrmTimelinePageSchema = z.object({ activities: z.array(CrmActivitySchema).max(100),
  tasks: z.array(CrmFollowUpTaskSchema).max(100), nextOffset: z.number().int().nonnegative().nullable() }).strict();
export const CRM_TIMELINE_PERMISSIONS = [
  { resource: "customer", action: "link", name: "显式关联获权 CRM 客户" },
  { resource: "customer-field-name", action: "read", name: "读取 CRM 客户名称投影" },
  { resource: "activity", action: "read", name: "读取客户主关联活动" },
  { resource: "activity", action: "record", name: "登记原服务完成记录" },
  { resource: "task", action: "read", name: "读取客户主关联待办" },
  { resource: "task", action: "create", name: "建立客户后续跟进" },
  { resource: "task", action: "process", name: "处理本人获权跟进待办" }
] as const;
