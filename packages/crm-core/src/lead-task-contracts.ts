/** 线索待办保留独立主关联。转化后的保留或转交记录不改变原活动与附件的访问范围。 */
import { z } from "zod";
import { CrmIdSchema, CrmRevisionSchema, CrmTaskReminderTimeSchema as instant } from "./contract-values";
import { CrmCustomerTaskSchema, CreateCrmCustomerTaskSchema, ChangeCrmCustomerTaskSchema, RescheduleCrmCustomerTaskSchema, ResolveCrmCustomerTaskSchema,
  CrmCustomerTaskQuerySchema, CrmCustomerTaskHistoryQuerySchema } from "./customer-task-contracts";

export const CRM_MAX_PENDING_LEAD_TASKS = 100;
export const CrmLeadTaskDestinationSchema = z.object({
  objectType: z.enum(["customer", "opportunity"]), objectId: CrmIdSchema, taskId: CrmIdSchema
}).strict();
export type CrmLeadTaskDestination = z.infer<typeof CrmLeadTaskDestinationSchema>;
export const CrmLeadTaskSchema = CrmCustomerTaskSchema.omit({ customerId: true }).extend({
  leadId: CrmIdSchema, scheduleRevision: CrmRevisionSchema, state: z.enum(["pending", "completed", "cancelled", "transferred"]),
  conversion: z.object({ id: CrmIdSchema, action: z.enum(["retained", "transferred"]), at: instant,
    destination: CrmLeadTaskDestinationSchema.optional() }).strict().optional()
}).strict();
export type CrmLeadTask = z.infer<typeof CrmLeadTaskSchema>;
export const CrmLeadTaskDispositionSchema = z.object({ taskId: CrmIdSchema, expectedRevision: CrmRevisionSchema,
  action: z.enum(["retain", "transfer", "complete", "cancel"]), reason: z.string().trim().min(1).max(240) }).strict();
export type CrmLeadTaskDisposition = z.infer<typeof CrmLeadTaskDispositionSchema>;
export const CrmLeadTaskDispositionPlanSchema = z.array(CrmLeadTaskDispositionSchema).max(CRM_MAX_PENDING_LEAD_TASKS);
// 截止时间、提醒时间和普通处置输入沿用已有待办合同，不另造时间或完成事实。
export const CreateCrmLeadTaskSchema = CreateCrmCustomerTaskSchema;
export const ChangeCrmLeadTaskSchema = ChangeCrmCustomerTaskSchema;
export const RescheduleCrmLeadTaskSchema = RescheduleCrmCustomerTaskSchema;
export const ResolveCrmLeadTaskSchema = ResolveCrmCustomerTaskSchema;
export const CrmLeadTaskQuerySchema = CrmCustomerTaskQuerySchema.extend({
  state: z.enum(["all", "pending", "completed", "cancelled", "transferred"]).default("all")
});
export type CrmLeadTaskQuery = z.infer<typeof CrmLeadTaskQuerySchema>;
export const CrmLeadTaskHistoryQuerySchema = CrmCustomerTaskHistoryQuerySchema;
const action = z.enum(["created", "rescheduled", "completed", "cancelled", "retained", "transferred", "reassigned"]);
export const CrmLeadTaskVersionSchema = z.object({ task: CrmLeadTaskSchema, action,
  actorId: CrmCustomerTaskSchema.shape.createdBy, at: instant,
  reason: z.string().trim().min(1).max(240).optional(), leadOperationId: CrmIdSchema.optional() }).strict();
export type CrmLeadTaskVersion = z.infer<typeof CrmLeadTaskVersionSchema>;
export const CrmLeadTaskReceiptSchema = z.object({ operationId: CrmIdSchema, leadId: CrmIdSchema,
  taskId: CrmIdSchema, revision: CrmRevisionSchema, action }).strict();
export type CrmLeadTaskReceipt = z.infer<typeof CrmLeadTaskReceiptSchema>;
export const CrmLeadTaskReceiptLookupSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("recorded"), receipt: CrmLeadTaskReceiptSchema }).strict(),
  z.object({ status: z.literal("unavailable") }).strict()
]);
export const CrmLeadTaskPageSchema = z.object({ rows: z.array(CrmLeadTaskSchema).max(50), asOf: instant,
  next: z.object({ dueAt: instant, id: CrmIdSchema }).strict().optional() }).strict();
export const CrmLeadTaskHistorySchema = z.object({ entries: z.array(CrmLeadTaskVersionSchema).max(50),
  next: CrmRevisionSchema.optional() }).strict();
