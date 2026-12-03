/** 状态、归属与公海独立。原操作先核对，领取/分配以当前修订提交，历史不覆盖。 */
import { randomUUID } from "node:crypto";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { CrmError, CrmIdSchema } from "./contracts";
import { CrmCustomerAccessCandidateQuerySchema } from "./customer-access-contracts";
import { AssignCrmLeadSchema, ClaimCrmLeadSchema, CreateCrmLeadSchema, CrmLeadHistoryQuerySchema,
  CrmLeadOptionsSchema, CrmLeadPoolQuerySchema, CrmLeadQuerySchema, CrmLeadReceiptSchema, CrmLeadSchema,
  FollowCrmLeadSchema, InvalidateCrmLeadSchema, RestoreCrmLeadSchema, ReturnCrmLeadToPoolSchema, UpdateCrmLeadSchema,
  type CrmLead, type CrmLeadReceipt, type CrmLeadVersion } from "./lead-contracts";
import type { CrmLeadAccess, CrmLeadExecution, CrmLeadOperation, CrmLeadRequest, CrmLeadUnit } from "./lead-ports";
import { CRM_MAX_PENDING_LEAD_TASKS, CrmLeadTaskQuerySchema, type CrmLeadTask, type CrmLeadTaskDisposition } from "./lead-task-contracts";
import { recordCrmLeadTask } from "./lead-task-service";

export class CrmLeadService {
  constructor(private readonly execution: CrmLeadExecution, private readonly clock: () => Date = () => new Date(),
    private readonly id: () => string = randomUUID) {}
  private run<T>(principal: CorePrincipal, action: CrmLeadOperation, work: (unit: CrmLeadUnit, access: CrmLeadAccess) => Promise<T>,
    purpose: "business" | "original_receipt" = "business", contactPath?: CrmLeadRequest["contactPath"], taskDisposition = false) {
    if (principal.audience !== "operator") throw new CrmError("denied", "线索需要租户后台身份");
    return this.execution.run({ principal, action, purpose, ...(contactPath ? { contactPath } : {}), ...(taskDisposition ? { taskDisposition: true } : {}) }, (unit, access) => {
      if (access.tenantId !== principal.tenantId || access.userId !== principal.subjectId)
        throw new CrmError("denied", "线索操作与当前主体不一致");
      return work(unit, access);
    });
  }
  options(principal: CorePrincipal) {
    return this.run(principal, "read", async (unit, access) => CrmLeadOptionsSchema.parse({ ...await unit.options(),
      readTenant: access.readTenant, assign: access.assign, assignTenant: access.assignTenant,
      readPool: access.readPool, claim: access.claim, returnPool: access.returnPool, contactPointsAvailable: access.contactPointsAvailable ?? false,
      leadTasksAvailable: access.leadTasksAvailable ?? false, leadTaskDispositionAvailable: access.leadTaskDispositionAvailable ?? false }));
  }
  list(principal: CorePrincipal, input: unknown) {
    const query = CrmLeadQuerySchema.parse(input);
    return this.run(principal, "read", (unit, access) => {
      if (query.scope === "tenant" && !access.readTenant || query.scope === "own" && query.ownerId && query.ownerId !== access.userId)
        throw new CrmError("denied", "线索查询范围未获授权");
      return unit.list(query);
    });
  }
  pool(principal: CorePrincipal, input: unknown) {
    const query = CrmLeadPoolQuerySchema.parse(input);
    return this.run(principal, "pool-read", unit => unit.pool(query));
  }
  private async current(unit: CrmLeadUnit, id: string) {
    const lead = await unit.read(CrmIdSchema.parse(id));
    if (!lead) throw new CrmError("not_found", "线索不在当前获权范围");
    return CrmLeadSchema.parse(lead);
  }
  read(principal: CorePrincipal, id: string) { return this.run(principal, "read", unit => this.current(unit, id)); }
  history(principal: CorePrincipal, id: string, input: unknown) {
    const { before, limit } = CrmLeadHistoryQuerySchema.parse(input);
    return this.run(principal, "read", async unit => {
      await this.current(unit, id); const found = await unit.history(id, before, limit + 1), entries = found.slice(0, limit);
      return { entries, next: found.length > limit ? entries.at(-1)?.lead.revision : undefined };
    });
  }
  candidates(principal: CorePrincipal, id: string, input: unknown) {
    const query = CrmCustomerAccessCandidateQuerySchema.parse(input);
    return this.run(principal, "assign", async unit => { const lead = await this.current(unit, id);
      if (lead.archived || lead.state === "converted") throw new CrmError("state_conflict", "当前线索不接受销售分配");
      return unit.candidates(query); });
  }
  private async previous(unit: CrmLeadUnit, principal: CorePrincipal, operationId: string, fingerprint: string) {
    const original = await unit.original(operationId); if (!original) return;
    if (original.actorId !== principal.subjectId || original.fingerprint !== fingerprint)
      throw new CrmError("operation_conflict", "原操作键已用于其他线索请求");
    return original.receipt;
  }
  private async save(unit: CrmLeadUnit, principal: CorePrincipal, lead: CrmLead, operationId: string,
    fingerprint: string, action: CrmLeadReceipt["action"], reason?: string, taskPlan?: CrmLeadTaskDisposition[]) {
    const receipt = CrmLeadReceiptSchema.parse({ operationId, leadId: lead.id, revision: lead.revision, action });
    await unit.append({ lead, action, actorId: principal.subjectId, at: lead.updatedAt, ...(reason ? { reason } : {}),
      ...(taskPlan?.length ? { taskPlan } : {}) });
    await unit.save({ actorId: principal.subjectId, fingerprint, receipt }); return receipt;
  }
  private instant(value: string) {
    const parsed = new Date(value); if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value)
      throw new CrmError("state_conflict", "线索时间不是实际有效日期"); return value;
  }
  create(principal: CorePrincipal, input: unknown) {
    const command = CreateCrmLeadSchema.parse(input), fingerprint = requestFingerprint([principal.tenantId, principal.subjectId, "lead.create", command]);
    return this.run(principal, "create", async unit => {
      const previous = await this.previous(unit, principal, command.operationId, fingerprint); if (previous) return previous;
      if (!await unit.sourceActive(command.sourceId)) throw new CrmError("state_conflict", "请选择当前有效线索来源");
      if (command.nextContactAt) this.instant(command.nextContactAt);
      const { operationId, ...fields } = command, now = this.clock().toISOString();
      const lead = CrmLeadSchema.parse({ ...fields, id: this.id(), tenantId: principal.tenantId, ownerId: principal.subjectId,
        state: "new", archived: false, invalidReason: null, conversionId: null, engagement: null, revision: 1,
        createdBy: principal.subjectId, updatedBy: principal.subjectId, createdAt: now, updatedAt: now });
      await unit.insert(lead); return this.save(unit, principal, lead, operationId, fingerprint, "created");
    });
  }
  private change<C extends { operationId: string; expectedRevision: number; taskPlan?: CrmLeadTaskDisposition[] }>(principal: CorePrincipal, id: string,
    operation: CrmLeadOperation, action: CrmLeadReceipt["action"], command: C,
    resolve: (unit: CrmLeadUnit, access: CrmLeadAccess, current: CrmLead, now: string) => Promise<{ lead: CrmLead; reason?: string }>,
    contactPath?: CrmLeadRequest["contactPath"]) {
    CrmIdSchema.parse(id); const fingerprint = requestFingerprint([principal.tenantId, principal.subjectId, `lead.${action}`, id, command]);
    return this.run(principal, operation, async (unit, access) => {
      const previous = await this.previous(unit, principal, command.operationId, fingerprint); if (previous) return previous;
      const current = await this.current(unit, id);
      if (current.archived || current.state === "converted") throw new CrmError("state_conflict", "归档或已转化线索不接受普通销售操作");
      if (current.revision !== command.expectedRevision || current.revision >= Number.MAX_SAFE_INTEGER)
        throw new CrmError("revision_conflict", "线索资料或归属已变化，请重新读取");
      const now = this.clock().toISOString(), result = await resolve(unit, access, current, now);
      if (["invalidate", "assign", "return-pool", "restore"].includes(operation))
        await this.applyTaskPlan(unit, principal, current, result.lead, command.operationId, command.taskPlan ?? [], now);
      const lead = CrmLeadSchema.parse({ ...result.lead, revision: current.revision + 1, updatedBy: access.userId, updatedAt: now });
      await unit.update(lead, current); return this.save(unit, principal, lead, command.operationId, fingerprint, action, result.reason, command.taskPlan);
    }, "business", contactPath, Boolean(command.taskPlan?.length));
  }
  private async applyTaskPlan(unit: CrmLeadUnit, principal: CorePrincipal, current: CrmLead, next: CrmLead,
    operationId: string, plan: CrmLeadTaskDisposition[], now: string) {
    if (!await unit.hasPendingTasks?.(current.id)) {
      if (plan.length) throw new CrmError("revision_conflict", "所选线索待办已处置，请重新读取");
      return;
    }
    if (!plan.length) throw new CrmError("state_conflict", "请为全部未完待办明确选择保留、转派、完成或取消");
    if (current.ownerId !== principal.subjectId || !unit.tasks)
      throw new CrmError("not_found", "当前待办方案须由原线索负责人按本人范围处理");
    const receiver = plan.some(entry => entry.action === "transfer") ? next.ownerId : undefined;
    if (receiver === null) throw new CrmError("state_conflict", "未分配线索不能接收未完待办");
    const tasks = unit.tasks(current.id, receiver), count = await tasks.pendingCount();
    const rows = await tasks.list(CrmLeadTaskQuerySchema.parse({ state: "pending" }), CRM_MAX_PENDING_LEAD_TASKS + 1);
    if (count > CRM_MAX_PENDING_LEAD_TASKS || rows.length !== count || plan.length !== count || new Set(plan.map(entry => entry.taskId)).size !== count)
      throw new CrmError("revision_conflict", "待办集合已变化，请完整重核方案");
    for (const entry of plan) {
      const original = rows.find(row => row.id === entry.taskId);
      if (!original || original.revision !== entry.expectedRevision || original.revision >= Number.MAX_SAFE_INTEGER)
        throw new CrmError("revision_conflict", "待办或当前修订已变化");
      let task: CrmLeadTask;
      if (entry.action === "transfer") {
        if (!next.ownerId || next.ownerId === current.ownerId || !tasks.reassign)
          throw new CrmError("state_conflict", "转派待办须选择不同且已获权的新负责人");
        task = await tasks.reassign(original.id, original.revision, next.ownerId, now);
      } else {
        if (entry.action === "retain" && (!next.ownerId || next.ownerId !== current.ownerId))
          throw new CrmError("state_conflict", "保留待办必须仍由当前负责人合法处理");
        task = { ...original, revision: original.revision + 1, updatedAt: now,
          ...(entry.action === "retain" ? {} : { state: entry.action === "complete" ? "completed" : "cancelled",
            resolution: { by: principal.subjectId, at: now, note: entry.reason } }) };
        await tasks.update(task, original.revision);
      }
      const digest = requestFingerprint([principal.tenantId, principal.subjectId, operationId, "lead-task-plan", original.id]);
      const childId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
      await recordCrmLeadTask(tasks, principal, childId, requestFingerprint([operationId, current.id, next.ownerId, entry, original]), {
        task, action: entry.action === "transfer" ? "reassigned" : entry.action === "retain" ? "retained"
          : entry.action === "complete" ? "completed" : "cancelled",
        actorId: principal.subjectId, at: now, reason: entry.reason, leadOperationId: operationId });
    }
  }
  update(principal: CorePrincipal, id: string, input: unknown) {
    const command = UpdateCrmLeadSchema.parse(input);
    return this.change(principal, id, "update", "updated", command, async (unit, _access, current) => {
      if (current.state === "invalid") throw new CrmError("state_conflict", "无效线索须先恢复再修改");
      if (command.sourceId !== current.sourceId && !await unit.sourceActive(command.sourceId)) throw new CrmError("state_conflict", "新来源当前不可用");
      if (command.nextContactAt) this.instant(command.nextContactAt);
      const { operationId, expectedRevision, ...fields } = command; return { lead: { ...current, ...fields } };
    });
  }
  follow(principal: CorePrincipal, id: string, input: unknown) {
    const command = FollowCrmLeadSchema.parse(input);
    if (command.engagement && command.contactPath) throw new CrmError("state_conflict", "请选择实际接洽或当前可用联系路径作为跟进依据");
    return this.change(principal, id, "follow", "following", command, async (unit, _access, current, now) => {
      if (current.state !== "new" || !current.ownerId) throw new CrmError("state_conflict", "仅已分配的新建线索可开始跟进");
      if (command.contactPath) {
        const qualified = await unit.qualifyContactPath?.(id, command.contactPath.pointId, command.contactPath.channel);
        if (!qualified) throw new CrmError("state_conflict", "所选联系方式当前没有可用销售跟进依据");
        return { lead: { ...current, state: "following", contactPath: { ...command.contactPath, ...qualified, verifiedAt: now } } };
      }
      let engagement = current.engagement;
      if (command.engagement) {
        if (this.instant(command.engagement.occurredAt) > now) throw new CrmError("state_conflict", "不能把未来接洽写成已发生事实");
        engagement = { ...command.engagement, recordedBy: principal.subjectId, recordedAt: now };
      }
      if (!engagement) throw new CrmError("state_conflict", "尚无可用联系路径，请先记录实际已发生的接洽依据");
      const lead: CrmLead = { ...current, state: "following", engagement }; delete lead.contactPath; return { lead };
    }, command.contactPath);
  }
  invalidate(principal: CorePrincipal, id: string, input: unknown) {
    const command = InvalidateCrmLeadSchema.parse(input);
    return this.change(principal, id, "invalidate", "invalidated", command, async (_unit, _access, current) => {
      if (current.state !== "new" && current.state !== "following") throw new CrmError("state_conflict", "当前线索不能重复标无效");
      return { lead: { ...current, state: "invalid", invalidReason: command.reason, nextContactAt: null }, reason: command.reason };
    });
  }
  assign(principal: CorePrincipal, id: string, input: unknown) {
    const command = AssignCrmLeadSchema.parse(input);
    return this.change(principal, id, "assign", "assigned", command, async (unit, _access, current) => {
      if (current.state === "invalid" || command.ownerId === current.ownerId) throw new CrmError("state_conflict", "请恢复无效线索或选择不同接收人");
      await unit.member(command.ownerId, command.taskPlan.some(entry => entry.action === "transfer"));
      return { lead: { ...current, ownerId: command.ownerId }, reason: command.reason };
    });
  }
  returnPool(principal: CorePrincipal, id: string, input: unknown) {
    const command = ReturnCrmLeadToPoolSchema.parse(input);
    return this.change(principal, id, "return-pool", "returned", command, async (_unit, _access, current) => {
      if (!current.ownerId || current.state === "invalid") throw new CrmError("state_conflict", "仅有效已分配线索可退回公海");
      return { lead: { ...current, ownerId: null, state: "new", nextContactAt: null }, reason: command.reason };
    });
  }
  restore(principal: CorePrincipal, id: string, input: unknown) {
    const command = RestoreCrmLeadSchema.parse(input);
    return this.change(principal, id, "restore", "restored", command, async (unit, access, current) => {
      if (current.state !== "invalid") throw new CrmError("state_conflict", "仅无效线索可沿原编号恢复");
      if (command.ownerId === null && !access.returnPool) throw new CrmError("denied", "恢复到公海需要独立退回公海权限");
      if (command.ownerId) await unit.member(command.ownerId, command.taskPlan.some(entry => entry.action === "transfer"));
      return { lead: { ...current, state: "new", invalidReason: null, ownerId: command.ownerId }, reason: command.reason };
    });
  }
  claim(principal: CorePrincipal, id: string, input: unknown) {
    const command = ClaimCrmLeadSchema.parse(input);
    return this.change(principal, id, "claim", "claimed", command, async (unit, access, current) => {
      if (current.state !== "new" || current.ownerId) throw new CrmError("state_conflict", "线索已被领取或不满足公海条件");
      await unit.member(access.userId); return { lead: { ...current, ownerId: access.userId } };
    });
  }
  receipt(principal: CorePrincipal, operationId: string) {
    CrmIdSchema.parse(operationId);
    return this.run(principal, "read", async unit => {
      const original = await unit.original(operationId);
      return original?.actorId === principal.subjectId ? { status: "recorded" as const, receipt: original.receipt } : { status: "unavailable" as const };
    }, "original_receipt");
  }
}
