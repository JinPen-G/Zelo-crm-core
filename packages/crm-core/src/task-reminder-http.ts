import { z } from "zod";
import { CrmIdSchema } from "./contract-values";
import { CrmTaskReminderQuerySchema, CrmTaskReminderPageSchema, CrmTaskReminderSchema, CrmTaskScheduleContextSchema } from "./task-reminder-contracts";

const route = { method: "POST", resource: "task", permission: "read", purpose: "business", startsNewBusiness: false } as const;
export const CRM_TASK_REMINDER_HTTP = {
  taskScheduleContext: { ...route, method: "GET", path: "task-reminders/schedule-context",
    response: CrmTaskScheduleContextSchema, summary: "读取待办排期使用的 CRM 时区" },
  taskReminderList: { ...route, path: "task-reminders/query", body: CrmTaskReminderQuerySchema,
    response: CrmTaskReminderPageSchema, summary: "读取当前获权的本人待办提醒" },
  taskReminderRead: { ...route, path: "task-reminders/:reminderId/read", params: z.object({ reminderId: CrmIdSchema }).strict(),
    response: CrmTaskReminderSchema, summary: "将当前可读的本人待办提醒标记已读" }
} as const;
