/** 线索的未来行动与已发生活动分开。已转化线索只处理明确保留的原待办，不接收新跟进。 */
import { randomUUID } from "node:crypto";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { CrmError, CrmIdSchema } from "./contracts";
import { resolveCrmTaskReminderTime } from "./task-reminder-schedule";
import type { CrmLead } from "./lead-contracts";
import type { CrmLeadExecution } from "./lead-ports";
import { CRM_MAX_PENDING_LEAD_TASKS, ChangeCrmLeadTaskSchema, CreateCrmLeadTaskSchema, CrmLeadTaskSchema,
  CrmLeadTaskQuerySchema, CrmLeadTaskHistoryQuerySchema, type CrmLeadTask, type CrmLeadTaskQuery,
  type CrmLeadTaskVersion, type CrmLeadTaskReceipt } from "./lead-task-contracts";

export type CrmLeadTaskAction = "read" | "create" | "update" | "process";
export type CrmOriginalLeadTask = { actorId: string; fingerprint: string; receipt: CrmLeadTaskReceipt };
export interface CrmLeadTaskUnit {
  lead(): Promise<CrmLead>;
  list(query: CrmLeadTaskQuery, limit: number): Promise<CrmLeadTask[]>;
  pendingCount(): Promise<number>;
  read(id: string): Promise<CrmLeadTask | undefined>;
  history(id: string, before: number | undefined, limit: number): Promise<CrmLeadTaskVersion[]>;
  insert(value: CrmLeadTask): Promise<void>;
  update(value: CrmLeadTask, expectedRevision: number): Promise<void>;
  reassign?(id: string, expectedRevision: number, receiverId: string, at: string): Promise<CrmLeadTask>;
  append(value: CrmLeadTaskVersion): Promise<void>;
  original(operationId: string): Promise<CrmOriginalLeadTask | undefined>;
  save(value: CrmOriginalLeadTask): Promise<void>;
}

/** 接收当前线索事务中的原修订与事实，供普通待办及转化参加者共用。 */
export async function recordCrmLeadTask(unit: CrmLeadTaskUnit, principal: CorePrincipal,
  operationId: string, fingerprint: string, version: CrmLeadTaskVersion) {
  await unit.append(version);
  const receipt = { operationId, leadId: version.task.leadId, taskId: version.task.id,
    revision: version.task.revision, action: version.action };
  await unit.save({ actorId: principal.subjectId, fingerprint, receipt });
  return receipt;
}

export class CrmLeadTaskService {
  constructor(private readonly execution: CrmLeadExecution,
    private readonly clock: () => Date = () => new Date(), private readonly id: () => string = randomUUID) {}

  private run<T>(principal: CorePrincipal, leadId: string, action: CrmLeadTaskAction,
    work: (unit: CrmLeadTaskUnit, lead: CrmLead) => Promise<T>, purpose: "business" | "original_receipt" = "business", includeArchived = false) {
    if (principal.audience !== "operator") throw new CrmError("denied", "线索待办只接受租户后台身份");
    CrmIdSchema.parse(leadId);
    return this.execution.run({ principal, action: "read", purpose, task: { action } }, async unit => {
      if (!unit.tasks) throw new CrmError("denied", "当前宿主未提供线索待办");
      const tasks = unit.tasks(leadId), lead = await tasks.lead();
      if (lead.ownerId !== principal.subjectId || lead.archived && (action !== "read" || !includeArchived))
        throw new CrmError("not_found", "线索待办不在当前本人范围");
      return work(tasks, lead);
    });
  }

  list(principal: CorePrincipal, leadId: string, input: unknown) {
    const query = CrmLeadTaskQuerySchema.parse(input);
    if (query.after) this.instant(query.after.dueAt);
    if (query.dueBefore) this.instant(query.dueBefore);
    return this.run(principal, leadId, "read", async unit => {
      const found = await unit.list(query, query.limit + 1), rows = found.slice(0, query.limit), last = rows.at(-1);
      return { rows, asOf: this.clock().toISOString(), next: found.length > query.limit && last ? { dueAt: last.dueAt, id: last.id } : undefined };
    }, "business", query.includeArchived);
  }
  history(principal: CorePrincipal, leadId: string, id: string, input: unknown) {
    const { before, limit } = CrmLeadTaskHistoryQuerySchema.parse(input);
    return this.run(principal, leadId, "read", async unit => {
      await this.current(unit, id);
      const found = await unit.history(id, before, limit + 1), entries = found.slice(0, limit);
      return { entries, next: found.length > limit ? entries.at(-1)?.task.revision : undefined };
    }, "business", true);
  }
  create(principal: CorePrincipal, leadId: string, input: unknown) {
    const command = CreateCrmLeadTaskSchema.parse(input);
    return this.run(principal, leadId, "create", async (unit, lead) => {
      const fingerprint = this.fingerprint(principal, leadId, "created", command);
      const previous = await this.previous(unit, principal, leadId, command.operationId, fingerprint);
      if (previous) return previous;
      this.active(lead);
      if (await unit.pendingCount() >= CRM_MAX_PENDING_LEAD_TASKS) throw new CrmError("state_conflict", "线索未完待办已达到上限");
      const now = this.clock().toISOString(), dueAt = this.instant(command.dueAt);
      if (command.remindAt !== undefined) resolveCrmTaskReminderTime(dueAt, command.remindAt);
      const task = CrmLeadTaskSchema.parse({ id: this.id(), leadId, title: command.title, dueAt,
        ...(command.remindAt === undefined ? {} : { remindAt: command.remindAt }), assigneeId: principal.subjectId,
        createdBy: principal.subjectId, state: "pending", revision: 1, scheduleRevision: 1, createdAt: now, updatedAt: now });
      await unit.insert(task);
      return recordCrmLeadTask(unit, principal, command.operationId, fingerprint, { task, action: "created", actorId: principal.subjectId, at: now });
    });
  }
  change(principal: CorePrincipal, leadId: string, id: string, input: unknown) {
    const command = ChangeCrmLeadTaskSchema.parse(input);
    const action = command.action === "reschedule" ? "rescheduled" : command.action === "complete" ? "completed" : "cancelled";
    return this.run(principal, leadId, command.action === "reschedule" ? "update" : "process", async (unit, lead) => {
      const fingerprint = this.fingerprint(principal, leadId, action, [CrmIdSchema.parse(id), command]);
      const previous = await this.previous(unit, principal, leadId, command.operationId, fingerprint);
      if (previous) return previous;
      const current = await this.current(unit, id);
      if (current.state !== "pending" || current.revision !== command.expectedRevision || current.revision >= Number.MAX_SAFE_INTEGER)
        throw new CrmError("revision_conflict", "线索待办已变化或处置，请重新读取");
      if (command.action === "reschedule") this.active(lead);
      if (lead.state === "converted" && (current.conversion?.action !== "retained" || current.conversion.id !== lead.conversionId))
        throw new CrmError("state_conflict", "已转化线索只可处置明确保留的原待办");
      const now = this.clock().toISOString();
      const task: CrmLeadTask = { ...current, revision: current.revision + 1, updatedAt: now,
        ...(command.action === "reschedule" ? { title: command.title, dueAt: this.instant(command.dueAt), remindAt: command.remindAt,
          scheduleRevision: current.revision + 1 }
          : { state: command.action === "complete" ? "completed" : "cancelled", resolution: { by: principal.subjectId, at: now, note: command.reason } }) };
      if (command.action === "reschedule") {
        if (command.remindAt === undefined) delete task.remindAt;
        else resolveCrmTaskReminderTime(task.dueAt, command.remindAt);
      }
      await unit.update(task, current.revision);
      return recordCrmLeadTask(unit, principal, command.operationId, fingerprint, { task, action, actorId: principal.subjectId, at: now, reason: command.reason });
    });
  }
  receipt(principal: CorePrincipal, leadId: string, operationId: string) {
    return this.run(principal, leadId, "read", async unit => {
      const original = await unit.original(CrmIdSchema.parse(operationId));
      if (!original || original.actorId !== principal.subjectId || original.receipt.leadId !== leadId || !await unit.read(original.receipt.taskId))
        return { status: "unavailable" as const };
      return { status: "recorded" as const, receipt: original.receipt };
    }, "original_receipt", true);
  }
  private active(lead: CrmLead) {
    if (!lead.ownerId || !["new", "following"].includes(lead.state) || lead.archived)
      throw new CrmError("state_conflict", "仅有效未转化线索可新增或改期待办");
  }
  private instant(value: string) {
    const date = new Date(value);
    if (!Number.isFinite(date.valueOf()) || date.toISOString() !== value) throw new CrmError("state_conflict", "待办时间不是实际有效日期");
    return value;
  }
  private async current(unit: CrmLeadTaskUnit, id: string) {
    const task = await unit.read(CrmIdSchema.parse(id));
    if (!task) throw new CrmError("not_found", "待办不在当前线索范围");
    return task;
  }
  private fingerprint(principal: CorePrincipal, leadId: string, action: CrmLeadTaskReceipt["action"], payload: unknown) {
    return requestFingerprint([principal.tenantId, principal.subjectId, leadId, action, payload]);
  }
  private async previous(unit: CrmLeadTaskUnit, principal: CorePrincipal, leadId: string, operationId: string, fingerprint: string) {
    const original = await unit.original(operationId);
    if (!original) return;
    if (original.actorId !== principal.subjectId || original.receipt.leadId !== leadId || original.fingerprint !== fingerprint)
      throw new CrmError("operation_conflict", "原操作键已有不同线索待办请求");
    await this.current(unit, original.receipt.taskId);
    return original.receipt;
  }
}
