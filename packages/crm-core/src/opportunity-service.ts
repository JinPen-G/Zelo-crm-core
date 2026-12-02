/** 商机保存采用的流程版本，当前客户授权下执行具有可恢复原结果的命令。 */
import { randomUUID } from "node:crypto";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { CrmError, CrmIdSchema, type CrmPipeline } from "./contracts";
import {
  CreateCrmOpportunitySchema, UpdateCrmOpportunitySchema, MoveCrmOpportunitySchema, CrmOpportunityStageEventSchema,
  CrmOpportunityListQuerySchema, CrmOpportunityTimelineQuerySchema, CrmOpportunityRecordSchema,
  type CrmOpportunityRecord, type CrmOpportunityAccessFields, type CrmOpportunityReceipt, type CrmOpportunityStageEvent
} from "./opportunity-contracts";
import type { CrmCustomerExecutionRequest } from "./customer-ports";

export type CrmOpportunityFieldAccess = CrmOpportunityAccessFields;
export type CrmStoredOpportunityReceipt = { receipt: CrmOpportunityReceipt; fingerprint: string; actorId: string };
export interface CrmOpportunityUnit {
  fields: CrmOpportunityFieldAccess;
  configuration(): Promise<{ pipeline: CrmPipeline; defaultCurrency: import("./contracts").CrmSettings["defaultCurrency"] }>;
  pipeline(version: number): Promise<CrmPipeline>;
  read(id: string): Promise<CrmOpportunityRecord | undefined>;
  list(after: string | undefined, limit: number): Promise<CrmOpportunityRecord[]>;
  timeline(id: string, before: number | undefined, limit: number): Promise<CrmOpportunityStageEvent[]>;
  insert(value: CrmOpportunityRecord): Promise<void>;
  update(value: CrmOpportunityRecord, expectedRevision: number): Promise<void>;
  append(id: string, event: CrmOpportunityStageEvent): Promise<void>;
  original(operationId: string): Promise<CrmStoredOpportunityReceipt | undefined>;
  saveOriginal(original: CrmStoredOpportunityReceipt): Promise<void>;
}
export interface CrmOpportunityExecution {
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
    throw new CrmError("state_conflict", "预计成交日期无效");
}
function enteredStage(pipeline: CrmPipeline, id: string, value: Pick<CrmOpportunityRecord, "expectedAmount" | "expectedCloseDate">) {
  const index = pipeline.stages.findIndex(stage => stage.id === id), stage = pipeline.stages[index];
  if (!stage) throw new CrmError("not_found", "商机所用版本中没有该销售阶段");
  if (stage.requirements?.some(requirement => requirement === "expected_amount" ? value.expectedAmount === null : value.expectedCloseDate === null))
    throw new CrmError("state_conflict", "商机未满足当前阶段进入条件");
  return { stage, index };
}

export class CrmOpportunityService {
  constructor(private readonly execution: CrmOpportunityExecution, private readonly clock: () => Date = () => new Date(),
    private readonly id: () => string = randomUUID) {}

  options(principal: CorePrincipal, customerId: string) {
    return this.run(principal, customerId, "read", async unit => {
      const { pipeline, defaultCurrency } = await unit.configuration();
      return { pipeline: projectedPipeline(pipeline, unit.fields), defaultCurrency, fields: unit.fields };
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
      return { opportunity: projected(value, unit.fields), pipeline: projectedPipeline(pipeline, unit.fields), fields: unit.fields };
    });
  }
  timeline(principal: CorePrincipal, customerId: string, id: string, input: unknown) {
    const { before, limit } = CrmOpportunityTimelineQuerySchema.parse(input);
    return this.run(principal, customerId, "read", async unit => {
      await this.current(unit, id);
      const events = await unit.timeline(id, before, limit + 1), entries = events.slice(0, limit);
      return { entries, next: events.length > limit ? entries.at(-1)?.revision : undefined };
    });
  }
  create(principal: CorePrincipal, customerId: string, input: unknown) {
    const command = CreateCrmOpportunitySchema.parse(input);
    return this.run(principal, customerId, "create", async unit => {
      const previous = await this.previous(unit, principal, customerId, command.operationId, "created", command);
      if (previous) return previous;
      this.checkWrites(unit, command.expectedAmount, undefined);
      checkDate(command.expectedCloseDate);
      const { pipeline } = await unit.configuration();
      if (pipeline.version !== command.expectedPipelineVersion) throw new CrmError("revision_conflict", "销售流程已发布新版本，请刷新后建档");
      const fields = { expectedAmount: command.expectedAmount ?? null, expectedCloseDate: command.expectedCloseDate ?? null };
      const { stage } = enteredStage(pipeline, pipeline.stages[0].id, fields);
      const now = this.clock().toISOString();
      const value = CrmOpportunityRecordSchema.parse({ ...fields, id: this.id(), customerId, ownerId: principal.subjectId,
        title: command.title, pipelineVersion: pipeline.version, stageId: stage.id, stageEnteredAt: now,
        probability: { source: "stage", value: stage.probability }, revision: 1, createdAt: now, updatedAt: now });
      await unit.insert(value);
      await unit.append(value.id, { revision: 1, actorId: value.ownerId, at: now, pipelineVersion: pipeline.version, stageId: stage.id });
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
        pipelineVersion: current.pipelineVersion, previousStageId: current.stageId, stageId: stage.id, reason: command.reason }));
      return this.record(unit, principal, command.operationId, moved, "moved", payload);
    });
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

  private run<T>(principal: CorePrincipal, customerId: string, action: CrmCustomerExecutionRequest["action"],
    work: (unit: CrmOpportunityUnit) => Promise<T>, purpose: CrmCustomerExecutionRequest["purpose"] = "business") {
    CrmIdSchema.parse(customerId);
    if (principal.audience !== "operator") throw new CrmError("denied", "商机只接受租户后台身份");
    return this.execution.run({ principal, action, mutation: action !== "read", purpose }, customerId, work);
  }
  private async current(unit: CrmOpportunityUnit, id: string, revision?: number) {
    const value = await unit.read(CrmIdSchema.parse(id));
    if (!value) throw new CrmError("not_found", "商机不存在或不在当前可访问范围");
    if (revision !== undefined && (value.revision !== revision || revision >= Number.MAX_SAFE_INTEGER))
      throw new CrmError("revision_conflict", "商机已变化，请重新读取");
    return value;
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
    action: CrmOpportunityReceipt["action"], payload: unknown) {
    const receipt = { opportunityId: value.id, customerId: value.customerId, operationId, action, revision: value.revision };
    await unit.saveOriginal({ receipt, actorId: principal.subjectId, fingerprint: this.fingerprint(principal, value.customerId, action, payload) });
    return receipt;
  }
}
