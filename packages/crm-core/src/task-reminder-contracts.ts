/** 提醒只返回当前待办可见的最小字段，原排期和提醒记录各自保留。 */
import { z } from "zod";
import { CrmIdSchema, CrmTaskReminderTimeSchema as instant } from "./contract-values";

const cursor = z.object({ generatedAt: instant, id: CrmIdSchema }).strict();
export const CrmTaskReminderQuerySchema = z.object({ before: cursor.optional(), limit: z.number().int().min(1).max(50).default(30) }).strict();
const fields = z.object({
  id: CrmIdSchema, parentId: CrmIdSchema,
  taskId: CrmIdSchema, title: z.string().min(1).max(160), scheduledAt: instant, generatedAt: instant,
  state: z.enum(["pending", "processed"]), readAt: instant.optional()
}).strict();
export const CrmTaskReminderSchema = z.discriminatedUnion("kind", [
  fields.extend({ kind: z.literal("customer"), customerId: CrmIdSchema }),
  fields.extend({ kind: z.literal("opportunity"), customerId: CrmIdSchema }),
  fields.extend({ kind: z.literal("lead") })
]);
export const CrmTaskReminderPageSchema = z.object({
  rows: z.array(CrmTaskReminderSchema).max(50), next: cursor.optional(), workerConfigured: z.boolean()
}).strict();
export type CrmTaskReminder = z.infer<typeof CrmTaskReminderSchema>;
export const CrmTaskScheduleContextSchema = z.object({ timeZone: z.string().min(1).max(80), workerConfigured: z.boolean() }).strict();
