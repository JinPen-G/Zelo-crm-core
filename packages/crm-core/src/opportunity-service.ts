/** 商机保存采用的流程版本，当前客户授权下执行具有可恢复原结果的命令。 */
import { randomUUID } from "node:crypto";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { CrmError, CrmIdSchema, type CrmPipeline, type CrmStageRequirementSchema } from "./contracts";
import type { z } from "zod";
import {
  CreateCrmOpportunitySchema, UpdateCrmOpportunitySchema, MoveCrmOpportunitySchema, CrmOpportunityStageEventSchema,
  CloseCrmOpportunitySchema, ReopenCrmOpportunitySchema, CrmOpportunityCloseRecordSchema,
  CrmOpportunityMigrationPreviewSchema, PreviewCrmOpportunityMigrationSchema, MigrateCrmOpportunitySchema,
  type CrmOpportunityMigrationSelection,
  CrmOpportunityListQuerySchema, CrmOpportunityTimelineQuerySchema, CrmOpportunityRecordSchema, CrmOpportunityReceiptSchema,
  type CrmOpportunityRecord, type CrmOpportunityAccessFields, type CrmOpportunityReceipt, type CrmOpportunityStageEvent,
  type CrmOpportunityCloseRecord, type CrmOpportunityStakeholder,
  ChangeCrmOpportunityStakeholderSchema, CrmOpportunityStakeholdersSchema,
  CrmOpportunityBoardQuerySchema, CrmOpportunityBoardSchema
} from "./opportunity-contracts";
import { CreateCrmOpportunityTaskSchema, ChangeCrmOpportunityTaskSchema, CrmOpportunityTaskSchema, CrmOpportunityTaskListQuerySchema,
  CRM_MAX_PENDING_OPPORTUNITY_TASKS, type CrmOpportunityTask, type CrmOpportunityTaskPlanItem } from "./opportunity-task-contracts";
import { resolveCrmTaskReminderTime } from "./task-reminder-schedule";
import type { CrmCustomer } from "./customer-contracts";
import type { CrmContact } from "./contact-contracts";
import type { CrmContactPoint } from "./contact-point-contracts";
import type { CrmCustomerExecutionRequest } from "./customer-ports";

export type CrmOpportunityFieldAccess = CrmOpportunityAccessFields;
export type CrmStoredOpportunityReceipt = { receipt: CrmOpportunityReceipt; fingerprint: string; actorId: string;
  auditTask?: Pick<CrmOpportunityTask, "id" | "revision"> };
export interface CrmOpportunityTasksUnit {
  list(opportunityId: string, after: string | undefined, limit: number): Promise<CrmOpportunityTask[]>;
  pending(opportunityId: string): Promise<CrmOpportunityTask[]>;
  read(opportunityId: string, id: string): Promise<CrmOpportunityTask | undefined>;
  insert(value: CrmOpportunityTask): Promise<void>;
  resolve(value: CrmOpportunityTask, expectedRevision: number): Promise<void>;
  saveDecision(opportunityId: string, closeId: string, plan: CrmOpportunityTaskPlanItem, revision: number, actorId: string): Promise<void>;
}
export interface CrmOpportunityUnit {
  canCreate?: boolean;
  relationshipScope?: "customer" | "opportunity";
  tasks?: CrmOpportunityTasksUnit;
  fields: CrmOpportunityFieldAccess;
  configuration(): Promise<{ pipeline: CrmPipeline; defaultCurrency: import("./contracts").CrmSettings["defaultCurrency"]; timeZone: string }>;
  pipeline(version: number): Promise<CrmPipeline>;
  read(id: string): Promise<CrmOpportunityRecord | undefined>;
  list(after: string | undefined, limit: number): Promise<CrmOpportunityRecord[]>;
  timeline(id: string, before: number | undefined, limit: number): Promise<CrmOpportunityStageEvent[]>;
  insert(value: CrmOpportunityRecord): Promise<void>;
  update(value: CrmOpportunityRecord, expectedRevision: number, oldPipelineVersion?: number): Promise<void>;
  append(id: string, event: CrmOpportunityStageEvent): Promise<void>;
  saveClose(value: CrmOpportunityCloseRecord): Promise<void>;
  retainCloseFiles?(principal: CorePrincipal, id: string, closeId: string, fileIds: string[]): Promise<void>;
  readClose(opportunityId: string, closeId: string): Promise<CrmOpportunityCloseRecord | undefined>;
  closeHistory(opportunityId: string, before: number | undefined, limit: number): Promise<CrmOpportunityCloseRecord[]>;
  stakeholders(id: string): Promise<CrmOpportunityStakeholder[]>;
  stakeholderReferences(entries: CrmOpportunityStakeholder[]): Promise<{
    customer: CrmCustomer; contacts: Map<string, CrmContact>; points: Map<string, CrmContactPoint>;
  }>;
  saveStakeholder(id: string, value: CrmOpportunityStakeholder): Promise<void>;
  removeStakeholder(id: string, contactId: string | null): Promise<void>;
  saveMigrationPreview(id: string, fingerprint: string): Promise<void>;
  consumeMigrationPreview(id: string, fingerprint: string): Promise<boolean>;
  original(operationId: string): Promise<CrmStoredOpportunityReceipt | undefined>;
  saveOriginal(original: CrmStoredOpportunityReceipt): Promise<void>;
}
export interface CrmOpportunityBoardUnit {
  fields: CrmOpportunityFieldAccess;
  currentVersion(): Promise<number>;
  pipeline(version: number): Promise<CrmPipeline | undefined>;
  versions(before: number | undefined, limit: number): Promise<number[]>;
  openRows(version: number, after: string | undefined, limit: number): Promise<Array<{
    customerName: string; opportunity: CrmOpportunityRecord;
  }>>;
}
export interface CrmOpportunityExecution {
  board?<T>(request: CrmCustomerExecutionRequest, work: (unit: CrmOpportunityBoardUnit) => Promise<T>): Promise<T>;
  run<T>(request: CrmCustomerExecutionRequest, customerId: string, work: (unit: CrmOpportunityUnit) => Promise<T>): Promise<T>;
}

function projected(value: CrmOpportunityRecord, fields: CrmOpportunityAccessFields) {
  const { expectedAmount, probability, ...card } = value;
  return { ...card, ...(fields.readAmount ? { expectedAmount } : {}), ...(fields.readProbability ? { probability } : {}) };
}
function projectedPipeline(pipeline: CrmPipeline, fields: CrmOpportunityAccessFields) {
  return { ...pipeline, stages: pipeline.stages.map(({ probability, ...stage }) =>
    fields.readProbability ? { ...stage, probability } : stage) };
}
function checkDate(date: string | null | undefined) {
  if (date == null) return;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (date.startsWith("0000") || !Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date)
    throw new CrmError("state_conflict", "商机日期无效");
}
function tenantDate(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const part = (key: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === key)?.value;
  return `${part("year")?.padStart(4, "0")}-${part("month")}-${part("day")}`;
}
function projectedClose(value: CrmOpportunityCloseRecord, fields: CrmOpportunityAccessFields) {
  if (fields.readAmount) return value;
  if (value.outcome === "won") {
    const { expectedAmount: _estimate, amount: _amount, zeroReason: _zero, ...rest } = value;
    return rest;
  }
  const { expectedAmount: _estimate, ...rest } = value;
  return rest;
}
function isMissing(requirement: z.infer<typeof CrmStageRequirementSchema>,
  value: Pick<CrmOpportunityRecord, "expectedAmount" | "expectedCloseDate">) {
  return requirement === "expected_amount" ? value.expectedAmount === null : value.expectedCloseDate === null;
}
function enteredStage(pipeline: CrmPipeline, id: string, value: Pick<CrmOpportunityRecord, "expectedAmount" | "expectedCloseDate">) {
  const index = pipeline.stages.findIndex(stage => stage.id === id), stage = pipeline.stages[index];
  if (!stage) throw new CrmError("not_found", "商机所用版本中没有该销售阶段");
  if (stage.requirements?.some(requirement => isMissing(requirement, value)))
    throw new CrmError("state_conflict", "商机未满足当前阶段进入条件");
  return { stage, index };
}

function stakeholderView(stakeholder: CrmOpportunityStakeholder,
  { customer, contacts, points }: Awaited<ReturnType<CrmOpportunityUnit["stakeholderReferences"]>>) {
  const contact = stakeholder.contactId === null ? undefined : contacts.get(stakeholder.contactId);
  const active = stakeholder.contactId === null ? customer.kind === "person" : Boolean(contact && !contact.endedAt);
  return { ...stakeholder, active, displayName: stakeholder.contactId === null && active ? customer.name : contact?.displayName,
    points: stakeholder.pointIds.map(id => {
      const point = points.get(id);
      return active && point && !point.retiredAt && (point.contactId ?? null) === stakeholder.contactId
        ? { id, active: true as const, kind: point.kind, value: point.value } : { id, active: false as const };
    }) };
}

function requireTasks(unit: CrmOpportunityUnit) {
  if (!unit.tasks) throw new CrmError("not_initialized", "当前宿主尚未装配商机待办");
  return unit.tasks;
}
function resolveTask(task: CrmOpportunityTask, decision: "completed" | "cancelled", note: string,
  actorId: string, now: string, closeId?: string): CrmOpportunityTask {
  if (task.state !== "pending" || task.revision >= Number.MAX_SAFE_INTEGER)
    throw new CrmError("revision_conflict", "该待办已变化，请重新读取");
  return { ...task, state: decision, revision: task.revision + 1, updatedAt: now, resolution: { by: actorId, at: now, note, closeId } };
}
function planCurrentTasks(tasks: CrmOpportunityTask[], plan: CrmOpportunityTaskPlanItem[]) {
  const choices = new Map(plan.map(choice => [choice.taskId, choice]));
  if (plan.length !== tasks.length || choices.size !== tasks.length)
    throw new CrmError("revision_conflict", "关单前须逐项处置当前未完待办");
  return tasks.map(task => {
    const choice = choices.get(task.id);
    if (!choice || choice.expectedRevision !== task.revision) throw new CrmError("revision_conflict", "未完待办已变化，请重新预览");
    return { task, choice };
  });
}

export class CrmOpportunityService {
  constructor(private readonly execution: CrmOpportunityExecution, private readonly clock: () => Date = () => new Date(),
    private readonly id: () => string = randomUUID) {}

  board(principal: CorePrincipal, input: unknown) {
    const query = CrmOpportunityBoardQuerySchema.parse(input);
    if (principal.audience !== "operator") throw new CrmError("denied", "销售看板只接受租户后台身份");
    if (!this.execution.board) throw new CrmError("not_initialized", "当前宿主尚未装配销售看板");
    return this.execution.board({ principal, action: "read", mutation: false, purpose: "business", opportunityLifecycle: "board" }, async unit => {
      const currentVersion = await unit.currentVersion(), version = query.pipelineVersion ?? currentVersion;
      const found = await unit.openRows(version, query.after, query.limit + 1);
      // 旧版本须至少有一笔获权开放商机，翻到页末仍核对该版本可见。
      if (version !== currentVersion && !found.length
        && (!query.after || !(await unit.openRows(version, undefined, 1)).length))
        throw new CrmError("not_found", "当前版本没有可查看的开放商机");
      const pipeline = await unit.pipeline(version);
      if (!pipeline) throw new CrmError("state_conflict", "商机使用的销售流程不可用");
      const stages = new Set(pipeline.stages.map(stage => stage.id));
      if (found.some(({ opportunity }) => opportunity.ownerId !== principal.subjectId || opportunity.pipelineVersion !== version
        || opportunity.status !== "open" || !stages.has(opportunity.stageId)))
        throw new CrmError("state_conflict", "开放商机引用的阶段不可用");
      const rows = found.slice(0, query.limit).map(row => ({ ...row, opportunity: projected(row.opportunity, unit.fields) }));
      const versions = await unit.versions(query.versionsBefore, 31), page = versions.slice(0, 30);
      return CrmOpportunityBoardSchema.parse({ pipeline: projectedPipeline(pipeline, unit.fields), currentVersion,
        versions: page, nextVersionPage: versions.length > 30 ? page.at(-1) : undefined,
        next: found.length > query.limit ? rows.at(-1)?.opportunity.id : undefined, canRedirect: unit.fields.redirectStage, rows });
    });
  }

  options(principal: CorePrincipal, customerId: string) {
    return this.run(principal, customerId, "read", async unit => {
      const { pipeline, defaultCurrency, timeZone } = await unit.configuration();
      return { pipeline: projectedPipeline(pipeline, unit.fields), defaultCurrency, fields: unit.fields, today: tenantDate(this.clock(), timeZone), canCreate: unit.canCreate !== false };
    });
  }
  list(principal: CorePrincipal, customerId: string, input: unknown) {
    const { after, limit } = CrmOpportunityListQuerySchema.parse(input);
    return this.run(principal, customerId, "read", async unit => {
      const found = await unit.list(after, limit + 1), rows = found.slice(0, limit).map(value => projected(value, unit.fields));
      return { rows, next: found.length > limit ? rows.at(-1)?.id : undefined };
    });
  }
  detail(principal: CorePrincipal, customerId: string, id: string) {
    return this.run(principal, customerId, "read", async unit => {
      const value = await this.current(unit, id);
      const pipeline = await unit.pipeline(value.pipelineVersion);
      const { pipeline: active, timeZone } = await unit.configuration();
      return { opportunity: projected(value, unit.fields), pipeline: projectedPipeline(pipeline, unit.fields),
        currentPipeline: projectedPipeline(active, unit.fields), fields: unit.fields, today: tenantDate(this.clock(), timeZone) };
    });
  }
  timeline(principal: CorePrincipal, customerId: string, id: string, input: unknown) {
    const { before, limit } = CrmOpportunityTimelineQuerySchema.parse(input);
    return this.run(principal, customerId, "read", async unit => {
      await this.current(unit, id);
      const events = await unit.timeline(id, before, limit + 1), entries = [];
      const versions = new Map<number, CrmPipeline>();
      for (const event of events.slice(0, limit)) {
        if (event.stageName) { entries.push(event); continue; }
        const pipeline = versions.get(event.pipelineVersion) ?? await unit.pipeline(event.pipelineVersion);
        versions.set(event.pipelineVersion, pipeline);
        entries.push({ ...event, stageName: pipeline.stages.find(stage => stage.id === event.stageId)?.name });
      }
      return { entries, next: events.length > limit ? entries.at(-1)?.revision : undefined };
    });
  }
  create(principal: CorePrincipal, customerId: string, input: unknown) {
    const command = CreateCrmOpportunitySchema.parse(input);
    return this.run(principal, customerId, "create", async unit => {
      const previous = await this.previous(unit, principal, customerId, command.operationId, "created", command);
      if (previous) return previous;
      const { pipeline, timeZone } = await unit.configuration();
      const { fields, stage } = qualifyCrmOpportunityCreation(command, pipeline, unit.fields);
      const createdAt = this.clock(), now = createdAt.toISOString();
      const value = CrmOpportunityRecordSchema.parse({ ...fields, id: this.id(), customerId, ownerId: principal.subjectId,
        title: command.title, pipelineVersion: pipeline.version, stageId: stage.id, stageEnteredAt: now,
        probability: { source: "stage", value: stage.probability }, revision: 1, createdAt: now, updatedAt: now,
        createdLocalDate: tenantDate(createdAt, timeZone) });
      await unit.insert(value);
      await unit.append(value.id, { revision: 1, actorId: value.ownerId, at: now, pipelineVersion: pipeline.version, stageId: stage.id, stageName: stage.name });
      return this.record(unit, principal, command.operationId, value, "created", command);
    });
  }
  update(principal: CorePrincipal, customerId: string, id: string, input: unknown) {
    const command = UpdateCrmOpportunitySchema.parse(input);
    return this.run(principal, customerId, "update", async unit => {
      CrmIdSchema.parse(id);
      const payload = [id, command];
      const previous = await this.previous(unit, principal, customerId, command.operationId, "updated", payload);
      if (previous) return previous;
      this.checkWrites(unit, command.expectedAmount, command.probabilityOverride);
      checkDate(command.expectedCloseDate);
      const current = await this.current(unit, id, command.expectedRevision);
      this.requireOpen(current);
      const fields = {
        expectedAmount: command.expectedAmount === undefined ? current.expectedAmount : command.expectedAmount,
        expectedCloseDate: command.expectedCloseDate === undefined ? current.expectedCloseDate : command.expectedCloseDate
      };
      const { stage } = enteredStage(await unit.pipeline(current.pipelineVersion), current.stageId, fields);
      const probability: CrmOpportunityRecord["probability"] = command.probabilityOverride === undefined ? current.probability
        : command.probabilityOverride === null ? { source: "stage", value: stage.probability } : { ...command.probabilityOverride, source: "manual" };
      const value = { ...current, ...fields, probability, title: command.title, revision: current.revision + 1, updatedAt: this.clock().toISOString() };
      await unit.update(value, current.revision);
      return this.record(unit, principal, command.operationId, value, "updated", payload);
    });
  }
  move(principal: CorePrincipal, customerId: string, id: string, input: unknown) {
    const command = MoveCrmOpportunitySchema.parse(input);
    return this.run(principal, customerId, "update", async unit => {
      CrmIdSchema.parse(id);
      const payload = [id, command];
      const previous = await this.previous(unit, principal, customerId, command.operationId, "moved", payload);
      if (previous) return previous;
      this.checkWrites(unit, undefined, command.probabilityOverride);
      const current = await this.current(unit, id, command.expectedRevision), pipeline = await unit.pipeline(current.pipelineVersion);
      this.requireOpen(current);
      const currentIndex = pipeline.stages.findIndex(stage => stage.id === current.stageId);
      const { stage, index } = enteredStage(pipeline, command.stageId, current);
      if (index === currentIndex) throw new CrmError("state_conflict", "目标阶段与当前阶段相同");
      if (currentIndex < 0 || (index !== currentIndex + 1 && !unit.fields.redirectStage))
        throw new CrmError("denied", "回退或跳转阶段需要专门权限");
      const now = this.clock().toISOString();
      const probability: CrmOpportunityRecord["probability"] = command.probabilityOverride
        ? { ...command.probabilityOverride, source: "manual" } : { source: "stage", value: stage.probability };
      const moved = { ...current, probability, stageId: stage.id, stageEnteredAt: now, updatedAt: now, revision: current.revision + 1 };
      await unit.update(moved, current.revision);
      await unit.append(id, CrmOpportunityStageEventSchema.parse({ revision: moved.revision, actorId: principal.subjectId, at: now,
        pipelineVersion: current.pipelineVersion, previousStageId: current.stageId, stageId: stage.id, stageName: stage.name, reason: command.reason }));
      return this.record(unit, principal, command.operationId, moved, "moved", payload);
    });
  }
  stakeholders(principal: CorePrincipal, customerId: string, id: string) {
    return this.run(principal, customerId, "read", async unit => {
      const current = await this.current(unit, id);
      const entries = await unit.stakeholders(id), refs = await unit.stakeholderReferences(entries);
      return CrmOpportunityStakeholdersSchema.parse({ opportunityId: id, revision: current.revision,
        customerKind: refs.customer.kind, customerName: refs.customer.name, relationshipScope: unit.relationshipScope ?? "customer",
        entries: entries.map(entry => stakeholderView(entry, refs)) });
    }, "business", "stakeholders");
  }

  changeStakeholder(principal: CorePrincipal, customerId: string, id: string, input: unknown) {
    const command = ChangeCrmOpportunityStakeholderSchema.parse(input);
    return this.run(principal, customerId, "update", async unit => {
      CrmIdSchema.parse(id);
      const payload = [id, command], action = command.action === "save" ? "stakeholder_saved" : "stakeholder_removed";
      const previous = await this.previous(unit, principal, customerId, command.operationId, action, payload);
      if (previous) return previous;
      const current = await this.current(unit, id, command.expectedRevision);
      this.requireOpen(current);
      if (command.action === "save") {
        const value = command.stakeholder;
        if (new Set(value.pointIds).size !== value.pointIds.length)
          throw new CrmError("state_conflict", "同一参与人的联系点不能重复");
        const projection = stakeholderView(value, await unit.stakeholderReferences([value]));
        if (!projection.active || projection.points.some(point => !point.active))
          throw new CrmError("state_conflict", "请选择同一客户下有效的联系人和联系点");
        const entries = await unit.stakeholders(id);
        if (entries.length >= 50 && !entries.some(entry => entry.contactId === value.contactId))
          throw new CrmError("state_conflict", "该商机的采购参与人已达到 50 位");
        await unit.saveStakeholder(id, value);
      } else {
        await unit.removeStakeholder(id, command.contactId);
      }
      const value = { ...current, revision: current.revision + 1, updatedAt: this.clock().toISOString() };
      await unit.update(value, current.revision);
      return this.record(unit, principal, command.operationId, value, action, payload);
    }, "business", "stakeholder-edit");
  }

  previewMigration(principal: CorePrincipal, customerId: string, id: string, input: unknown) {
    const selection = PreviewCrmOpportunityMigrationSchema.parse(input);
    return this.run(principal, customerId, "read", async unit => {
      const { preview } = await this.resolveMigration(unit, principal, id, selection);
      await unit.saveMigrationPreview(id, preview.previewFingerprint);
      return preview;
    }, "business", "migration-preview");
  }
  migrate(principal: CorePrincipal, customerId: string, id: string, input: unknown) {
    const command = MigrateCrmOpportunitySchema.parse(input);
    return this.run(principal, customerId, "update", async unit => {
      CrmIdSchema.parse(id);
      const payload = [id, command];
      const previous = await this.previous(unit, principal, customerId, command.operationId, "migrated", payload);
      if (previous) return previous;
      const { current, stage, preview } = await this.resolveMigration(unit, principal, id, command.selection);
      if (preview.previewFingerprint !== command.previewFingerprint)
        throw new CrmError("revision_conflict", "迁移预览已变化，请重新预览");
      if (preview.conditions.some(condition => condition.status === "restricted"))
        throw new CrmError("denied", "当前账号无法核对目标阶段的进入条件");
      if (preview.conditions.some(condition => condition.status === "missing"))
        throw new CrmError("state_conflict", "请补齐目标阶段必填资料后重新预览");
      if (!await unit.consumeMigrationPreview(id, preview.previewFingerprint))
        throw new CrmError("revision_conflict", "请先预览本次迁移映射");
      const now = this.clock().toISOString();
      const changed: CrmOpportunityRecord = { ...current, pipelineVersion: preview.selection.targetVersion, stageId: stage.id,
        stageEnteredAt: now, updatedAt: now, revision: current.revision + 1, probability: { source: "stage", value: stage.probability } };
      await unit.update(changed, current.revision, current.pipelineVersion);
      await unit.append(id, { revision: changed.revision, actorId: principal.subjectId, at: now,
        pipelineVersion: changed.pipelineVersion, previousPipelineVersion: current.pipelineVersion,
        stageId: stage.id, previousStageId: current.stageId, stageName: stage.name, reason: command.reason });
      return this.record(unit, principal, command.operationId, changed, "migrated", payload);
    }, "business", "migrate");
  }

  tasks(principal: CorePrincipal, customerId: string, id: string, input: unknown) {
    const { after, limit } = CrmOpportunityTaskListQuerySchema.parse(input);
    return this.run(principal, customerId, "read", async unit => {
      await this.current(unit, id);
      const found = await requireTasks(unit).list(id, after, limit + 1), rows = found.slice(0, limit);
      return { rows, next: found.length > limit ? rows.at(-1)?.id : undefined };
    }, "business", "tasks");
  }
  pendingTasks(principal: CorePrincipal, customerId: string, id: string) {
    return this.run(principal, customerId, "read", async unit => {
      const value = await this.current(unit, id);
      this.requireOpen(value);
      return { expectedRevision: value.revision, rows: await requireTasks(unit).pending(id) };
    }, "business", "tasks");
  }
  createTask(principal: CorePrincipal, customerId: string, id: string, input: unknown) {
    const command = CreateCrmOpportunityTaskSchema.parse(input);
    return this.run(principal, customerId, "create", async unit => {
      CrmIdSchema.parse(id);
      const payload = [id, command], prior = await this.previous(unit, principal, customerId, command.operationId, "task_created", payload);
      if (prior) return prior;
      const value = await this.current(unit, id), tasks = requireTasks(unit);
      if ((await tasks.pending(id)).length >= CRM_MAX_PENDING_OPPORTUNITY_TASKS)
        throw new CrmError("state_conflict", "当前商机的未完待办已达到上限");
      const now = this.clock().toISOString();
      if (command.remindAt !== undefined) resolveCrmTaskReminderTime(command.dueAt, command.remindAt);
      const task = CrmOpportunityTaskSchema.parse({ id: this.id(), customerId, opportunityId: id, assigneeId: principal.subjectId,
        title: command.title, dueAt: command.dueAt, ...(command.remindAt === undefined ? {} : { remindAt: command.remindAt }),
        state: "pending", revision: 1, createdAt: now, updatedAt: now });
      await tasks.insert(task);
      return this.record(unit, principal, command.operationId, value, "task_created", payload, task);
    }, "business", "task-create");
  }
  changeTask(principal: CorePrincipal, customerId: string, id: string, taskId: string, input: unknown) {
    const command = ChangeCrmOpportunityTaskSchema.parse(input);
    return this.run(principal, customerId, "update", async unit => {
      CrmIdSchema.parse(id); CrmIdSchema.parse(taskId);
      const payload = [id, taskId, command], prior = await this.previous(unit, principal, customerId, command.operationId, "task_resolved", payload);
      if (prior) return prior;
      const value = await this.current(unit, id), tasks = requireTasks(unit), task = await tasks.read(id, taskId);
      if (!task) throw new CrmError("not_found", "待办不在当前商机范围");
      if (task.revision !== command.expectedRevision) throw new CrmError("revision_conflict", "该待办已变化，请重新读取");
      const changed = resolveTask(task, command.decision, command.note, principal.subjectId, this.clock().toISOString());
      await tasks.resolve(changed, command.expectedRevision);
      return this.record(unit, principal, command.operationId, value, "task_resolved", payload, changed);
    }, "business", "task-process");
  }

  close(principal: CorePrincipal, customerId: string, id: string, input: unknown) {
    const command = CloseCrmOpportunitySchema.parse(input);
    const plan = command.taskPlan ?? [];
    const fileIds = command.outcome === "won" ? command.evidence.fileIds ?? [] : [];
    if (new Set(fileIds).size !== fileIds.length) throw new CrmError("state_conflict", "成交附件不能重复");
    return this.run(principal, customerId, "update", async unit => {
      CrmIdSchema.parse(id);
      const payload = [id, command];
      const prior = await this.previous(unit, principal, customerId, command.operationId, "closed", payload);
      if (prior) return prior;
      const value = await this.current(unit, id, command.expectedRevision);
      this.requireOpen(value);
      const resolutions = planCurrentTasks(unit.tasks ? await unit.tasks.pending(id) : [], plan);
      checkDate(command.date);
      const now = this.clock(), { timeZone } = await unit.configuration();
      const createdDate = value.createdLocalDate ?? tenantDate(new Date(value.createdAt), timeZone);
      if (command.date < createdDate || command.date > tenantDate(now, timeZone))
        throw new CrmError("state_conflict", "关闭日期必须介于商机建档日与当前租户日期之间");
      if (command.outcome === "won") {
        this.checkWrites(unit, command.amount, undefined);
        const zero = /^0(?:\.0{1,2})?$/.test(command.amount.value);
        if (zero !== Boolean(command.zeroReason)) throw new CrmError("state_conflict", "零成交金额须填写原因，正金额无需零额原因");
      }
      const stage = (await unit.pipeline(value.pipelineVersion)).stages.find(item => item.id === value.stageId);
      if (!stage) throw new CrmError("state_conflict", "商机原阶段不可用");
      const revision = value.revision + 1, recordedAt = now.toISOString(), closeId = CrmIdSchema.parse(this.id());
      const base = { id: closeId, revision, opportunityId: id, customerId, date: command.date, recordedAt, timeZone,
        actorId: principal.subjectId, ownerId: value.ownerId, pipelineVersion: value.pipelineVersion, stageId: value.stageId,
        stageName: stage.name, expectedAmount: value.expectedAmount, expectedCloseDate: value.expectedCloseDate };
      const evidence = command.outcome === "won" ? {
        source: command.evidence.source, description: command.evidence.description, verification: command.evidence.verification
      } : undefined;
      const snapshot = CrmOpportunityCloseRecordSchema.parse(command.outcome === "won"
        ? { ...base, outcome: "won", amount: command.amount, zeroReason: command.zeroReason, evidence }
        : { ...base, outcome: "lost", reason: command.reason, competitor: command.competitor, note: command.note });
      const changed: CrmOpportunityRecord = { ...value, revision, updatedAt: recordedAt, status: command.outcome, currentCloseId: closeId };
      await unit.saveClose(snapshot);
      for (const { task, choice } of resolutions) {
        const tasks = requireTasks(unit);
        const next = choice.decision === "retain" ? task
          : resolveTask(task, choice.decision, choice.note, principal.subjectId, recordedAt, closeId);
        if (next !== task) await tasks.resolve(next, task.revision);
        await tasks.saveDecision(id, closeId, choice, next.revision, principal.subjectId);
      }
      if (fileIds.length) {
        if (!unit.retainCloseFiles) throw new CrmError("not_initialized", "当前宿主尚未装配成交附件");
        await unit.retainCloseFiles(principal, id, closeId, fileIds);
      }
      await unit.update(changed, value.revision);
      return this.record(unit, principal, command.operationId, changed, "closed", payload);
    }, "business", fileIds.length ? "close-with-files" : "close", plan.length > 0);
  }
  reopen(principal: CorePrincipal, customerId: string, id: string, input: unknown) {
    const command = ReopenCrmOpportunitySchema.parse(input);
    return this.run(principal, customerId, "update", async unit => {
      CrmIdSchema.parse(id);
      const payload = [id, command];
      const prior = await this.previous(unit, principal, customerId, command.operationId, "reopened", payload);
      if (prior) return prior;
      const value = await this.current(unit, id, command.expectedRevision);
      if (value.status === "open" || value.currentCloseId !== command.closeId)
        throw new CrmError("state_conflict", "商机当前关闭结果已变化");
      const closure = await unit.readClose(id, command.closeId);
      if (!closure || closure.id !== command.closeId || closure.customerId !== customerId
        || closure.opportunityId !== id || closure.revision > value.revision || closure.outcome !== value.status)
        throw new CrmError("state_conflict", "商机原关闭快照不可用");
      this.checkWrites(unit, undefined, command.probabilityOverride);
      const { pipeline } = await unit.configuration();
      if (pipeline.version !== command.expectedPipelineVersion)
        throw new CrmError("revision_conflict", "当前销售流程已变化，请重新选择阶段");
      const { stage } = enteredStage(pipeline, command.stageId, value);
      const now = this.clock().toISOString();
      const probability: CrmOpportunityRecord["probability"] = command.probabilityOverride
        ? { ...command.probabilityOverride, source: "manual" } : { source: "stage", value: stage.probability };
      const changed: CrmOpportunityRecord = { ...value, pipelineVersion: pipeline.version, stageId: stage.id, stageEnteredAt: now,
        updatedAt: now, status: "open", currentCloseId: undefined, probability, revision: value.revision + 1 };
      await unit.update(changed, value.revision, value.pipelineVersion);
      await unit.append(id, { revision: changed.revision, actorId: principal.subjectId, at: now, pipelineVersion: pipeline.version,
        previousPipelineVersion: value.pipelineVersion, previousStageId: value.stageId, stageId: stage.id, stageName: stage.name,
        reason: command.reason, reopenedCloseId: closure.id, reopenBasis: command.basis });
      return this.record(unit, principal, command.operationId, changed, "reopened", payload);
    }, "business", "reopen");
  }
  closeHistory(principal: CorePrincipal, customerId: string, id: string, input: unknown) {
    const { before, limit } = CrmOpportunityTimelineQuerySchema.parse(input);
    return this.run(principal, customerId, "read", async unit => {
      await this.current(unit, id);
      const rows = await unit.closeHistory(id, before, limit + 1), entries = rows.slice(0, limit).map(row => projectedClose(row, unit.fields));
      return { entries, next: rows.length > limit ? entries.at(-1)?.revision : undefined };
    }, "business", "history");
  }
  receipt(principal: CorePrincipal, customerId: string, operationId: string) {
    CrmIdSchema.parse(operationId);
    return this.run(principal, customerId, "read", async unit => {
      const original = await unit.original(operationId);
      if (!original || original.actorId !== principal.subjectId || original.receipt.customerId !== customerId
        || !await unit.read(original.receipt.opportunityId)) return { status: "unavailable" as const };
      return { status: "recorded" as const, receipt: original.receipt };
    }, "original_receipt");
  }

  private async resolveMigration(unit: CrmOpportunityUnit, principal: CorePrincipal, id: string,
    selection: CrmOpportunityMigrationSelection) {
    const current = await this.current(unit, id, selection.expectedRevision);
    this.requireOpen(current);
    if (selection.sourceVersion !== current.pipelineVersion || selection.sourceStageId !== current.stageId)
      throw new CrmError("revision_conflict", "商机采用的原流程或阶段已变化");
    const { pipeline } = await unit.configuration();
    if (selection.targetVersion !== pipeline.version)
      throw new CrmError("revision_conflict", "当前销售流程已变化，请重新选择阶段");
    if (pipeline.version <= current.pipelineVersion)
      throw new CrmError("state_conflict", "商机已使用当前销售流程");
    const original = await unit.pipeline(current.pipelineVersion);
    const sourceStage = original.stages.find(item => item.id === current.stageId);
    const stage = pipeline.stages.find(item => item.id === selection.targetStageId);
    if (!sourceStage || !stage) throw new CrmError("not_found", "原阶段或目标阶段不可用");
    const conditions = (stage.requirements ?? []).map(requirement => ({ requirement,
      status: requirement === "expected_amount" && !unit.fields.readAmount ? "restricted"
        : isMissing(requirement, current) ? "missing" : "met" }));
    const projection = { selection, sourceStage: { id: sourceStage.id, name: sourceStage.name },
      targetStage: { id: stage.id, name: stage.name }, conditions,
      probability: unit.fields.readProbability ? { before: current.probability, after: stage.probability } : undefined };
    const preview = CrmOpportunityMigrationPreviewSchema.parse({ ...projection,
      previewFingerprint: requestFingerprint(["crm-opportunity-migration/v1", principal.tenantId, principal.subjectId, current.customerId, id, projection]) });
    return { current, stage, preview };
  }

  private run<T>(principal: CorePrincipal, customerId: string, action: CrmCustomerExecutionRequest["action"],
    work: (unit: CrmOpportunityUnit) => Promise<T>, purpose: CrmCustomerExecutionRequest["purpose"] = "business",
    opportunityLifecycle?: CrmCustomerExecutionRequest["opportunityLifecycle"], opportunityTaskPlan?: boolean) {
    CrmIdSchema.parse(customerId);
    if (principal.audience !== "operator") throw new CrmError("denied", "商机只接受租户后台身份");
    return this.execution.run({ principal, action, mutation: action !== "read", purpose, opportunityLifecycle, opportunityTaskPlan }, customerId, work);
  }
  private async current(unit: CrmOpportunityUnit, id: string, revision?: number) {
    const value = await unit.read(CrmIdSchema.parse(id));
    if (!value) throw new CrmError("not_found", "商机不存在或不在当前可访问范围");
    if (revision !== undefined && (value.revision !== revision || revision >= Number.MAX_SAFE_INTEGER))
      throw new CrmError("revision_conflict", "商机已变化，请重新读取");
    return value;
  }
  private requireOpen(value: CrmOpportunityRecord) {
    if (value.status !== "open" || value.currentCloseId !== undefined)
      throw new CrmError("state_conflict", "关闭后的商机须先重开才能修改销售资料");
  }
  private checkWrites(unit: CrmOpportunityUnit, amount: unknown, probability: unknown) {
    if ((amount !== undefined && !unit.fields.writeAmount) || (probability !== undefined && !unit.fields.overrideProbability))
      throw new CrmError("denied", "当前账号没有相应商机字段的写入权限");
  }
  private fingerprint(principal: CorePrincipal, customerId: string, action: CrmOpportunityReceipt["action"], payload: unknown) {
    return requestFingerprint([principal.tenantId, principal.subjectId, customerId, action, payload]);
  }
  private async previous(unit: CrmOpportunityUnit, principal: CorePrincipal, customerId: string, operationId: string,
    action: CrmOpportunityReceipt["action"], payload: unknown) {
    const original = await unit.original(operationId);
    if (!original) return;
    if (original.actorId !== principal.subjectId || original.receipt.customerId !== customerId
      || original.fingerprint !== this.fingerprint(principal, customerId, action, payload))
      throw new CrmError("operation_conflict", "操作键已用于其他商机请求");
    await this.current(unit, original.receipt.opportunityId);
    return original.receipt;
  }
  private async record(unit: CrmOpportunityUnit, principal: CorePrincipal, operationId: string, value: CrmOpportunityRecord,
    action: CrmOpportunityReceipt["action"], payload: unknown, task?: Pick<CrmOpportunityTask, "id" | "revision">) {
    const receipt = CrmOpportunityReceiptSchema.parse({ opportunityId: value.id, customerId: value.customerId, operationId, action, revision: value.revision,
      ...(task ? { taskId: task.id, taskRevision: task.revision } : {}) });
    await unit.saveOriginal({ receipt, actorId: principal.subjectId, fingerprint: this.fingerprint(principal, value.customerId, action, payload),
      ...(task ? { auditTask: { id: task.id, revision: task.revision } } : {}) });
    return receipt;
  }
}

/** 转化预览与实际商机建档共用版本、字段权限、日期和首阶段规则。 */
export function qualifyCrmOpportunityCreation(command: z.infer<typeof CreateCrmOpportunitySchema>, pipeline: CrmPipeline,
  access: CrmOpportunityFieldAccess) {
  if (command.expectedAmount !== undefined && !access.writeAmount)
    throw new CrmError("denied", "当前账号没有相应商机字段的写入权限");
  checkDate(command.expectedCloseDate);
  if (pipeline.version !== command.expectedPipelineVersion)
    throw new CrmError("revision_conflict", "销售流程已发布新版本，请刷新后建档");
  const fields = { expectedAmount: command.expectedAmount ?? null, expectedCloseDate: command.expectedCloseDate ?? null };
  const { stage } = enteredStage(pipeline, pipeline.stages[0].id, fields);
  return { fields, stage };
}
