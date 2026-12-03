/** 本人客户的独立待办。完成不改变商机，旧修订和未知应答只按原操作核对。 */
import { randomUUID } from "node:crypto";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { CrmError, CrmIdSchema } from "./contracts";
import { resolveCrmTaskReminderTime } from "./task-reminder-schedule";
import { CRM_MAX_PENDING_CUSTOMER_TASKS, ChangeCrmCustomerTaskSchema, CreateCrmCustomerTaskSchema,
  CrmCustomerTaskSchema, CrmCustomerTaskQuerySchema, CrmCustomerTaskHistoryQuerySchema,
  type CrmCustomerTask, type CrmCustomerTaskQuery, type CrmCustomerTaskVersion,
  type CrmCustomerTaskReceipt } from "./customer-task-contracts";

export type CrmCustomerTaskRequest = { principal: CorePrincipal; customerId: string;
  action: "read" | "create" | "update" | "process"; purpose: "business" | "original_receipt"; includeArchived: boolean };
export type CrmOriginalCustomerTask = { actorId: string; fingerprint: string; receipt: CrmCustomerTaskReceipt };
export interface CrmCustomerTaskUnit {
  list(query: CrmCustomerTaskQuery, limit: number): Promise<CrmCustomerTask[]>;
  pendingCount(): Promise<number>;
  read(id: string): Promise<CrmCustomerTask | undefined>;
  history(id: string, before: number | undefined, limit: number): Promise<CrmCustomerTaskVersion[]>;
  insert(value: CrmCustomerTask): Promise<void>;
  update(value: CrmCustomerTask, expectedRevision: number): Promise<void>;
  append(value: CrmCustomerTaskVersion): Promise<void>;
  original(operationId: string): Promise<CrmOriginalCustomerTask | undefined>;
  save(value: CrmOriginalCustomerTask): Promise<void>;
}
export interface CrmCustomerTaskExecution {
  run<T>(request: CrmCustomerTaskRequest, work: (unit: CrmCustomerTaskUnit) => Promise<T>): Promise<T>;
}

export class CrmCustomerTaskService {
  constructor(private readonly execution: CrmCustomerTaskExecution,
    private readonly clock: () => Date = () => new Date(), private readonly id: () => string = randomUUID) {}

  list(principal: CorePrincipal, customerId: string, input: unknown) {
    const query = CrmCustomerTaskQuerySchema.parse(input);
    return this.run(principal, customerId, "read", async unit => {
      const found = await unit.list(query, query.limit + 1), rows = found.slice(0, query.limit), last = rows.at(-1);
      return { rows, asOf: this.clock().toISOString(), next: found.length > query.limit && last ? { dueAt: last.dueAt, id: last.id } : undefined };
    }, "business", query.includeArchived);
  }

  history(principal: CorePrincipal, customerId: string, id: string, input: unknown) {
    const { before, limit } = CrmCustomerTaskHistoryQuerySchema.parse(input);
    return this.run(principal, customerId, "read", async unit => {
      await this.current(unit, id);
      const found = await unit.history(id, before, limit + 1), entries = found.slice(0, limit);
      return { entries, next: found.length > limit ? entries.at(-1)?.task.revision : undefined };
    }, "business", true);
  }

  create(principal: CorePrincipal, customerId: string, input: unknown) {
    const command = CreateCrmCustomerTaskSchema.parse(input);
    return this.run(principal, customerId, "create", async unit => {
      const fingerprint = this.fingerprint(principal, customerId, "created", command);
      const previous = await this.previous(unit, principal, customerId, command.operationId, fingerprint);
      if (previous) return previous;
      if (await unit.pendingCount() >= CRM_MAX_PENDING_CUSTOMER_TASKS)
        throw new CrmError("state_conflict", "当前客户的未完待办已达到上限");
      const now = this.clock().toISOString(), dueAt = this.instant(command.dueAt);
      if (command.remindAt !== undefined) resolveCrmTaskReminderTime(dueAt, command.remindAt);
      const task = CrmCustomerTaskSchema.parse({ id: this.id(), customerId, title: command.title,
        dueAt, ...(command.remindAt === undefined ? {} : { remindAt: command.remindAt }),
        assigneeId: principal.subjectId, createdBy: principal.subjectId,
        state: "pending", revision: 1, createdAt: now, updatedAt: now });
      await unit.insert(task);
      return this.record(unit, principal, command.operationId, fingerprint, { task, action: "created", actorId: principal.subjectId, at: now });
    });
  }

  change(principal: CorePrincipal, customerId: string, id: string, input: unknown) {
    const command = ChangeCrmCustomerTaskSchema.parse(input);
    const action = command.action === "reschedule" ? "rescheduled" : command.action === "complete" ? "completed" : "cancelled";
    return this.run(principal, customerId, command.action === "reschedule" ? "update" : "process", async unit => {
      const fingerprint = this.fingerprint(principal, customerId, action, [CrmIdSchema.parse(id), command]);
      const previous = await this.previous(unit, principal, customerId, command.operationId, fingerprint);
      if (previous) return previous;
      const current = await this.current(unit, id);
      if (current.state !== "pending" || current.revision !== command.expectedRevision || current.revision >= Number.MAX_SAFE_INTEGER)
        throw new CrmError("revision_conflict", "待办已变化或处置，请重新读取");
      const now = this.clock().toISOString();
      const task: CrmCustomerTask = { ...current, revision: current.revision + 1, updatedAt: now,
        ...(command.action === "reschedule" ? this.rescheduledFields(command)
          : { state: command.action === "complete" ? "completed" : "cancelled",
            resolution: { by: principal.subjectId, at: now, note: command.reason } }) };
      if (command.action === "reschedule" && command.remindAt === undefined) delete task.remindAt;
      await unit.update(task, current.revision);
      return this.record(unit, principal, command.operationId, fingerprint, { task, action, actorId: principal.subjectId, at: now, reason: command.reason });
    });
  }

  receipt(principal: CorePrincipal, customerId: string, operationId: string) {
    return this.run(principal, customerId, "read", async unit => {
      const original = await unit.original(CrmIdSchema.parse(operationId));
      if (!original || original.actorId !== principal.subjectId || original.receipt.customerId !== customerId
        || !await unit.read(original.receipt.taskId)) return { status: "unavailable" as const };
      return { status: "recorded" as const, receipt: original.receipt };
    }, "original_receipt", true);
  }

  private run<T>(principal: CorePrincipal, customerId: string, action: CrmCustomerTaskRequest["action"],
    work: (unit: CrmCustomerTaskUnit) => Promise<T>, purpose: CrmCustomerTaskRequest["purpose"] = "business", includeArchived = false) {
    if (principal.audience !== "operator") throw new CrmError("denied", "待办只接受租户后台身份");
    return this.execution.run({ principal, customerId: CrmIdSchema.parse(customerId), action, purpose, includeArchived }, work);
  }
  private instant(input: string) {
    const date = new Date(input);
    if (!Number.isFinite(date.valueOf()) || date.toISOString() !== input)
      throw new CrmError("state_conflict", "待办截止时间无效");
    return input;
  }
  private rescheduledFields(input: { title: string; dueAt: string; remindAt?: string }) {
    const dueAt = this.instant(input.dueAt);
    if (input.remindAt !== undefined) resolveCrmTaskReminderTime(dueAt, input.remindAt);
    return { title: input.title, dueAt, ...(input.remindAt === undefined ? {} : { remindAt: input.remindAt }) };
  }
  private async current(unit: CrmCustomerTaskUnit, id: string) {
    const task = await unit.read(CrmIdSchema.parse(id));
    if (!task) throw new CrmError("not_found", "待办不在当前客户范围");
    return task;
  }
  private fingerprint(principal: CorePrincipal, customerId: string, action: CrmCustomerTaskReceipt["action"], payload: unknown) {
    return requestFingerprint([principal.tenantId, principal.subjectId, customerId, action, payload]);
  }
  private async previous(unit: CrmCustomerTaskUnit, principal: CorePrincipal, customerId: string, operationId: string, fingerprint: string) {
    const original = await unit.original(operationId);
    if (!original) return;
    if (original.actorId !== principal.subjectId || original.receipt.customerId !== customerId || original.fingerprint !== fingerprint)
      throw new CrmError("operation_conflict", "原操作键已有不同待办请求");
    await this.current(unit, original.receipt.taskId);
    return original.receipt;
  }
  private async record(unit: CrmCustomerTaskUnit, principal: CorePrincipal, operationId: string, fingerprint: string, version: CrmCustomerTaskVersion) {
    await unit.append(version);
    const receipt = { operationId, customerId: version.task.customerId, taskId: version.task.id,
      revision: version.task.revision, action: version.action };
    await unit.save({ actorId: principal.subjectId, fingerprint, receipt });
    return receipt;
  }
}
