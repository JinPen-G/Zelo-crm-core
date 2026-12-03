/** 客户直接安排的下一步行动；与已发生活动、来源服务跟进及商机待办分别存储。 */
import { z } from "zod";
import { CrmIdSchema, CrmMemberIdSchema, CrmRevisionSchema, CrmTaskReminderTimeSchema } from "./contract-values";

const title = z.string().trim().min(1).max(160);
const note = z.string().trim().min(1).max(240);
const instant = z.string().datetime({ precision: 3 }).regex(/^[1-9][0-9]{3}-/);
const state = z.enum(["pending", "completed", "cancelled"]);
export const CRM_MAX_PENDING_CUSTOMER_TASKS = 100;
export const CrmCustomerTaskSchema = z.object({
  id: CrmIdSchema, customerId: CrmIdSchema, assigneeId: CrmMemberIdSchema,
  title, dueAt: instant, remindAt: CrmTaskReminderTimeSchema.optional(), state, revision: CrmRevisionSchema,
  createdBy: CrmMemberIdSchema, createdAt: instant, updatedAt: instant,
  resolution: z.object({ by: CrmMemberIdSchema, at: instant, note }).strict().optional()
}).strict();
export type CrmCustomerTask = z.infer<typeof CrmCustomerTaskSchema>;
export const CreateCrmCustomerTaskSchema = z.object({ operationId: CrmIdSchema, title, dueAt: instant,
  remindAt: CrmTaskReminderTimeSchema.optional() }).strict();
const change = z.object({ operationId: CrmIdSchema, expectedRevision: CrmRevisionSchema, reason: note }).strict();
export const RescheduleCrmCustomerTaskSchema = change.extend({ action: z.literal("reschedule"), title, dueAt: instant,
  remindAt: CrmTaskReminderTimeSchema.optional() });
export const ResolveCrmCustomerTaskSchema = z.discriminatedUnion("action", [
  change.extend({ action: z.literal("complete") }),
  change.extend({ action: z.literal("cancel") })
]);
export const ChangeCrmCustomerTaskSchema = z.discriminatedUnion("action", [
  RescheduleCrmCustomerTaskSchema, ...ResolveCrmCustomerTaskSchema.options
]);
const action = z.enum(["created", "rescheduled", "completed", "cancelled", "transferred"]);
export const CrmCustomerTaskVersionSchema = z.object({
  task: CrmCustomerTaskSchema, action, actorId: CrmMemberIdSchema, at: instant, reason: note.optional()
}).strict();
export type CrmCustomerTaskVersion = z.infer<typeof CrmCustomerTaskVersionSchema>;
export const CrmCustomerTaskReceiptSchema = z.object({
  operationId: CrmIdSchema, customerId: CrmIdSchema, taskId: CrmIdSchema, revision: CrmRevisionSchema, action
}).strict();
export type CrmCustomerTaskReceipt = z.infer<typeof CrmCustomerTaskReceiptSchema>;
export const CrmCustomerTaskReceiptLookupSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("recorded"), receipt: CrmCustomerTaskReceiptSchema }).strict(),
  z.object({ status: z.literal("unavailable") }).strict()
]);
export const CrmCustomerTaskQuerySchema = z.object({
  after: z.object({ dueAt: instant, id: CrmIdSchema }).strict().optional(),
  state: z.enum(["all", "pending", "completed", "cancelled"]).default("all"),
  dueBefore: instant.optional(), includeArchived: z.boolean().default(false),
  limit: z.number().int().min(1).max(50).default(30)
}).strict();
export type CrmCustomerTaskQuery = z.infer<typeof CrmCustomerTaskQuerySchema>;
export const CrmCustomerTaskPageSchema = z.object({
  rows: z.array(CrmCustomerTaskSchema).max(50), asOf: instant,
  next: z.object({ dueAt: instant, id: CrmIdSchema }).strict().optional()
}).strict();
export const CrmCustomerTaskHistoryQuerySchema = z.object({
  before: CrmRevisionSchema.optional(), limit: z.number().int().min(1).max(50).default(30)
}).strict();
export const CrmCustomerTaskHistorySchema = z.object({
  entries: z.array(CrmCustomerTaskVersionSchema).max(50), next: CrmRevisionSchema.optional()
}).strict();
// read/create/process 已由原跟进合同登记，修改排期是单独的动作权限。
export const CRM_CUSTOMER_TASK_PERMISSIONS = [
  { resource: "task", action: "update", name: "修改获权待办标题与截止时间" }
] as const;
