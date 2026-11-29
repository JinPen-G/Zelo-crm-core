/** 原客户业务服务，不执行来源租赁动作。活动与后继待办独立提交，各有同事务原收据。
 * HTTP和自动化共用这些用例；join只能由已授权执行器在活跃原事务调用。 */
import { createHash, randomUUID } from "node:crypto";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { CrmError, CrmIdSchema } from "./contracts";
import type { CrmCustomer } from "./customer-contracts";
import { CrmActivitySchema, CrmFollowUpTaskSchema, CrmRecordServiceSchema, CrmCreateFollowUpSchema,
  CrmServiceSourceSchema, CrmTimelineReceiptSchema, CrmTimelineQuerySchema,
  type CrmActivity, type CrmFollowUpTask, type CrmServiceSource, type CrmTimelineReceipt, type CrmRecordService } from "./timeline-contracts";

export interface CrmTimelineAccess { tenantId: string; userId: string }
export interface CrmTimelineRequest { principal: CorePrincipal; action: "read" | "activity.recordService" | "task.createFollowUp";
  purpose: "business" | "original_receipt"; authentication: "session" | "automation" }
export interface CrmStoredTimelineReceipt extends CrmTimelineReceipt { tenantId: string; actorId: string; fingerprint: string }
export interface CrmTimelineStore {
  customer(id: string, ownerId: string): Promise<CrmCustomer | undefined>;
  activity(id: string): Promise<CrmActivity | undefined>;
  task(id: string): Promise<CrmFollowUpTask | undefined>;
  list(customerId: string, offset: number, limit: number): Promise<{ activities: CrmActivity[]; tasks: CrmFollowUpTask[]; nextOffset: number | null }>;
  receipt(operationId: string): Promise<CrmStoredTimelineReceipt | undefined>;
  recordActivity(value: CrmActivity): Promise<void>;
  createTask(value: CrmFollowUpTask): Promise<void>;
  saveReceipt(value: CrmStoredTimelineReceipt): Promise<void>;
}
export interface CrmTimelineContext {
  store: CrmTimelineStore; access: CrmTimelineAccess;
  confirmSource(command: CrmRecordService): Promise<CrmServiceSource>;
  confirmFollowUp(command: ReturnType<typeof CrmCreateFollowUpSchema.parse>): Promise<void>;
  /** 记录过来源不保留读取许可；列表、后继动作和原收据继续核双方当前范围。 */
  observeSource(source: CrmServiceSource): Promise<void>;
  assertAssignee(customerId: string, assigneeId: string): Promise<void>;
  /** 原领域业务/收据后同Tx可靠交接，失败回滚本次领域提交。 */
  committed(receipt: CrmTimelineReceipt, object: CrmActivity | CrmFollowUpTask): Promise<void>;
}
export interface CrmTimelineExecution<Tx> {
  run<T>(request: CrmTimelineRequest, work: (context: CrmTimelineContext) => Promise<T>): Promise<T>;
  join<T>(transaction: Tx, request: CrmTimelineRequest, work: (context: CrmTimelineContext) => Promise<T>): Promise<T>;
}
export class CrmTimelineService<Tx> {
  constructor(readonly execution: CrmTimelineExecution<Tx>, private readonly clock: () => Date = () => new Date(),
    private readonly id: () => string = randomUUID) {}
  recordService(principal: CorePrincipal, input: unknown) {
    return this.execution.run({ principal, action: "activity.recordService", purpose: "business", authentication: "session" },
      context => this.record(context, CrmRecordServiceSchema.parse(input)));
  }
  recordServiceInTransaction(transaction: Tx, principal: CorePrincipal, input: unknown) {
    return this.execution.join(transaction, { principal, action: "activity.recordService", purpose: "business", authentication: "automation" },
      context => this.record(context, CrmRecordServiceSchema.parse(input)));
  }
  inspectRecordService(context: CrmTimelineContext, input: unknown) {
    return this.recordFacts(context, CrmRecordServiceSchema.parse(input));
  }
  private async recordFacts(context: CrmTimelineContext, command: CrmRecordService) {
    const customer = await this.customer(context, command.customerId, command.customerRevision);
    const source = CrmServiceSourceSchema.parse(await context.confirmSource(command));
    if (source.reference.tenantId !== context.access.tenantId || source.eventId !== command.sourceEventId)
      throw new CrmError("denied", "原服务完成事实不属于当前租户及事件");
    return { customer, source };
  }
  private async record(context: CrmTimelineContext, command: CrmRecordService): Promise<CrmTimelineReceipt> {
    const fingerprint = this.fingerprint(context, "activity.recordService", command);
    const previous = await this.previous(context, command.operationId, fingerprint);
    if (previous) return previous;
    const { source } = await this.recordFacts(context, command);
    const activity = CrmActivitySchema.parse({ id: this.id(), operationId: command.operationId, tenantId: context.access.tenantId, customerId: command.customerId,
      collaborationId: command.collaborationId, kind: "service_completed", source, summary: "已完成的租赁服务",
      occurredAt: source.occurredAt, recordedAt: this.clock().toISOString(), createdBy: context.access.userId, revision: 1, revoked: false });
    await context.store.recordActivity(activity);
    return this.finish(context, { operationId: command.operationId, action: "activity.recordService", customerId: command.customerId,
      objectId: activity.id, revision: 1 }, fingerprint, activity);
  }
  createFollowUp(principal: CorePrincipal, input: unknown) {
    return this.execution.run({ principal, action: "task.createFollowUp", purpose: "business", authentication: "session" },
      context => this.followUp(context, input));
  }
  createFollowUpInTransaction(transaction: Tx, principal: CorePrincipal, input: unknown) {
    return this.execution.join(transaction, { principal, action: "task.createFollowUp", purpose: "business", authentication: "automation" },
      context => this.followUp(context, input));
  }
  private async followUp(context: CrmTimelineContext, input: unknown): Promise<CrmTimelineReceipt> {
    const command = CrmCreateFollowUpSchema.parse(input), fingerprint = this.fingerprint(context, "task.createFollowUp", command);
    const previous = await this.previous(context, command.operationId, fingerprint);
    if (previous) return previous;
    const { activity } = await this.inspectFollowUp(context, command);
    const now = this.clock().toISOString();
    const task = CrmFollowUpTaskSchema.parse({ id: this.id(), operationId: command.operationId, tenantId: context.access.tenantId, customerId: command.customerId,
      activityId: activity.id, collaborationId: command.collaborationId, title: command.title, dueAt: command.dueAt,
      assigneeId: command.assigneeId, state: "pending", revision: 1, createdBy: context.access.userId, createdAt: now, updatedAt: now });
    await context.store.createTask(task);
    return this.finish(context, { operationId: command.operationId, action: "task.createFollowUp", customerId: command.customerId,
      objectId: task.id, revision: 1 }, fingerprint, task);
  }
  async inspectFollowUp(context: CrmTimelineContext, input: unknown) {
    const command = CrmCreateFollowUpSchema.parse(input);
    await context.confirmFollowUp(command);
    const customer = await this.customer(context, command.customerId, command.customerRevision);
    const activity = await context.store.activity(command.activityId);
    if (!activity || activity.revoked || activity.tenantId !== context.access.tenantId || activity.customerId !== command.customerId
      || activity.collaborationId !== command.collaborationId) throw new CrmError("not_found", "后续跟进缺少当前获权的原服务记录");
    await context.observeSource(activity.source);
    await context.assertAssignee(command.customerId, command.assigneeId);
    return { customer, activity };
  }
  list(principal: CorePrincipal, input: unknown) {
    const query = CrmTimelineQuerySchema.parse(input);
    return this.execution.run({ principal, action: "read", purpose: "business", authentication: "session" }, async context => {
      await this.customer(context, query.customerId);
      const page = await context.store.list(query.customerId, query.offset, query.limit);
      for (const activity of page.activities) await context.observeSource(activity.source);
      for (const task of page.tasks) {
        const activity = await context.store.activity(task.activityId);
        if (!activity || activity.customerId !== query.customerId) throw new CrmError("not_found", "原服务记录不可读");
        await context.observeSource(activity.source);
      }
      return page;
    });
  }
  receipt(principal: CorePrincipal, operationId: string) {
    return this.execution.run({ principal, action: "read", purpose: "original_receipt", authentication: "session" },
      context => this.readReceipt(context, operationId));
  }
  receiptInTransaction(transaction: Tx, principal: CorePrincipal, operationId: string) {
    return this.execution.join(transaction, { principal, action: "read", purpose: "original_receipt", authentication: "automation" },
      context => this.readReceipt(context, operationId));
  }
  private async readReceipt(context: CrmTimelineContext, operationId: string) {
    const value = await context.store.receipt(CrmIdSchema.parse(operationId));
    if (!value || value.tenantId !== context.access.tenantId || value.actorId !== context.access.userId)
      return { status: "unavailable" as const };
    await this.customer(context, value.customerId);
    await this.receiptSource(context, value);
    return { status: "recorded" as const, receipt: this.publicReceipt(value) };
  }
  private async customer(context: CrmTimelineContext, id: string, revision?: number) {
    const customer = await context.store.customer(id, context.access.userId);
    if (!customer || customer.tenantId !== context.access.tenantId || customer.ownerId !== context.access.userId)
      throw new CrmError("not_found", "客户不在当前主关联读取范围");
    if (revision !== undefined && (customer.archived || customer.revision !== revision))
      throw new CrmError("revision_conflict", "客户已归档或版本变化，请重新确认");
    return customer;
  }
  private fingerprint(context: CrmTimelineContext, action: string, command: unknown) {
    return createHash("sha256").update(JSON.stringify([context.access.tenantId, context.access.userId, action, command])).digest("hex");
  }
  private publicReceipt(value: CrmTimelineReceipt) {
    return CrmTimelineReceiptSchema.parse({ operationId: value.operationId, action: value.action, customerId: value.customerId,
      objectId: value.objectId, revision: value.revision });
  }
  private async previous(context: CrmTimelineContext, operationId: string, fingerprint: string) {
    const value = await context.store.receipt(operationId);
    if (!value) return;
    if (value.tenantId !== context.access.tenantId || value.actorId !== context.access.userId || value.fingerprint !== fingerprint)
      throw new CrmError("operation_conflict", "原操作键已有不同的服务记录或跟进请求");
    await this.customer(context, value.customerId);
    await this.receiptSource(context, value);
    return this.publicReceipt(value);
  }
  private async receiptSource(context: CrmTimelineContext, value: CrmTimelineReceipt) {
    const task = value.action === "task.createFollowUp" ? await context.store.task(value.objectId) : undefined;
    const activity = await context.store.activity(value.action === "activity.recordService" ? value.objectId : task?.activityId ?? "");
    if (!activity || activity.customerId !== value.customerId || activity.revoked)
      throw new CrmError("not_found", "原服务记录不可读");
    await context.observeSource(activity.source);
  }
  private async finish(context: CrmTimelineContext, value: CrmTimelineReceipt, fingerprint: string, object: CrmActivity | CrmFollowUpTask) {
    const receipt = this.publicReceipt(value);
    await context.store.saveReceipt({ ...receipt, tenantId: context.access.tenantId, actorId: context.access.userId, fingerprint });
    await context.committed(receipt, object);
    return receipt;
  }
}
