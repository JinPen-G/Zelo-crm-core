/** 待办的提醒时间来源于原排期。旧待办使用原截止时间，提醒时刻按 UTC 比较。 */
import { CrmError } from "./contracts";

export function resolveCrmTaskReminderTime(dueAt: string, remindAt?: string): string {
  const due = new Date(dueAt);
  if (!Number.isFinite(due.valueOf()) || due.getUTCFullYear() < 1000 || due.getUTCFullYear() > 9999)
    throw new CrmError("state_conflict", "待办截止时间不可用于提醒排期");
  if (remindAt === undefined) return due.toISOString();
  const reminder = new Date(remindAt);
  if (!Number.isFinite(reminder.valueOf()) || reminder.toISOString() !== remindAt || reminder > due)
    throw new CrmError("state_conflict", "提醒时间须有效且不晚于截止时间");
  return remindAt;
}
