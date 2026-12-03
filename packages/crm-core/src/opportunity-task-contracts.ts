/** 手工商机待办；原服务活动的协作待办继续使用自己的业务来源。 */
import { z } from "zod";
import { CrmIdSchema, CrmMemberIdSchema, CrmRevisionSchema, CrmTaskReminderTimeSchema } from "./contract-values";

export const CRM_MAX_PENDING_OPPORTUNITY_TASKS = 100;
const title = z.string().trim().min(1).max(160);
const note = z.string().trim().min(1).max(240);
const dateTime = z.string().datetime();
const taskState = z.enum(["pending", "completed", "cancelled"]);
export const CrmOpportunityTaskSchema = z.object({
  id: CrmIdSchema, customerId: CrmIdSchema, opportunityId: CrmIdSchema, assigneeId: CrmMemberIdSchema,
  title, dueAt: dateTime, remindAt: CrmTaskReminderTimeSchema.optional(), state: taskState, revision: CrmRevisionSchema, createdAt: dateTime, updatedAt: dateTime,
  resolution: z.object({ by: CrmMemberIdSchema, at: dateTime, note, closeId: CrmIdSchema.optional() }).strict().optional()
}).strict();
export type CrmOpportunityTask = z.infer<typeof CrmOpportunityTaskSchema>;
export const CreateCrmOpportunityTaskSchema = z.object({ operationId: CrmIdSchema, title, dueAt: dateTime,
  remindAt: CrmTaskReminderTimeSchema.optional() }).strict();
const taskDecision = z.object({ expectedRevision: CrmRevisionSchema,
  decision: z.enum(["completed", "cancelled"]), note }).strict();
export const ChangeCrmOpportunityTaskSchema = taskDecision.extend({ operationId: CrmIdSchema });
const planEntry = z.object({ taskId: CrmIdSchema, expectedRevision: CrmRevisionSchema, decision: z.literal("retain") }).strict();
export const CrmOpportunityTaskPlanItemSchema = z.discriminatedUnion("decision", [
  planEntry,
  taskDecision.extend({ taskId: CrmIdSchema, decision: z.literal("completed") }),
  taskDecision.extend({ taskId: CrmIdSchema, decision: z.literal("cancelled") })
]);
export type CrmOpportunityTaskPlanItem = z.infer<typeof CrmOpportunityTaskPlanItemSchema>;
export const CrmOpportunityTaskPlanSchema = z.array(CrmOpportunityTaskPlanItemSchema).max(CRM_MAX_PENDING_OPPORTUNITY_TASKS);
export const CrmOpportunityPendingTasksSchema = z.object({
  expectedRevision: CrmRevisionSchema, rows: z.array(CrmOpportunityTaskSchema).max(CRM_MAX_PENDING_OPPORTUNITY_TASKS)
}).strict();
export const CrmOpportunityTaskListQuerySchema = z.object({
  after: CrmIdSchema.optional(), limit: z.number().int().min(1).max(50).default(30)
}).strict();
export const CrmOpportunityTaskListSchema = z.object({
  rows: z.array(CrmOpportunityTaskSchema).max(50), next: CrmIdSchema.optional()
}).strict();
