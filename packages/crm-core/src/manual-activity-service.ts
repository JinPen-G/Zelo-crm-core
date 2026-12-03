/** 手工活动仅记录发生事实。原修订、原收据和作用对象由调用事务核对。 */
import { randomUUID } from "node:crypto";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { CrmError, CrmIdSchema } from "./contracts";
import { ChangeCrmManualActivitySchema, CreateCrmManualActivitySchema, CrmManualActivitySchema, CrmManualActivityScopeSchema,
  CrmManualActivityQuerySchema, CrmManualActivityHistoryQuerySchema, type CrmManualActivity, type CrmManualActivityQuery,
  type CrmManualActivityScope, type CrmManualActivityReceipt, type CrmManualActivityVersion } from "./manual-activity-contracts";

export type CrmManualActivityRequest = { principal: CorePrincipal; scope: CrmManualActivityScope;
  action: "read" | "create" | "update"; purpose: "business" | "original_receipt"; includeArchived?: boolean };
export type CrmOriginalActivity = { actorId: string; fingerprint: string; receipt: CrmManualActivityReceipt };
export interface CrmManualActivityUnit {
  list(query: CrmManualActivityQuery, limit: number): Promise<CrmManualActivity[]>;
  read(id: string): Promise<CrmManualActivity | undefined>;
  history(id: string, before: number | undefined, limit: number): Promise<CrmManualActivityVersion[]>;
  insert(value: CrmManualActivity): Promise<void>;
  update(value: CrmManualActivity, expectedRevision: number): Promise<void>;
  append(value: CrmManualActivityVersion): Promise<void>;
  original(operationId: string): Promise<CrmOriginalActivity | undefined>;
  save(value: CrmOriginalActivity): Promise<void>;
}
export interface CrmManualActivityExecution {
  run<T>(request: CrmManualActivityRequest, work: (unit: CrmManualActivityUnit) => Promise<T>): Promise<T>;
}
const sameScope = (left: CrmManualActivityScope, right: CrmManualActivityScope) =>
  left.objectId === right.objectId && left.objectType === right.objectType;

export class CrmManualActivityService {
  constructor(private readonly execution: CrmManualActivityExecution,
    private readonly clock: () => Date = () => new Date(), private readonly id: () => string = randomUUID) {}

  list(principal: CorePrincipal, target: unknown, input: unknown) {
    const query = CrmManualActivityQuerySchema.parse(input);
    return this.run(principal, target, "read", async unit => {
      const found = await unit.list(query, query.limit + 1), rows = found.slice(0, query.limit), last = rows.at(-1);
      return { rows, next: found.length > query.limit && last ? { occurredAt: last.occurredAt, id: last.id } : undefined };
    }, "business", query.includeArchived);
  }

  history(principal: CorePrincipal, target: unknown, id: string, input: unknown) {
    const { before, limit } = CrmManualActivityHistoryQuerySchema.parse(input);
    return this.run(principal, target, "read", async unit => {
      await this.current(unit, id);
      const found = await unit.history(id, before, limit + 1), entries = found.slice(0, limit);
      return { entries, next: found.length > limit ? entries.at(-1)?.activity.revision : undefined };
    }, "business", true);
  }

  create(principal: CorePrincipal, target: unknown, input: unknown) {
    const command = CreateCrmManualActivitySchema.parse(input);
    return this.run(principal, target, "create", async (unit, scope) => {
      const { operationId, ...fields } = command, fingerprint = this.fingerprint(principal, scope, "created", command);
      const previous = await this.previous(unit, principal, scope, operationId, fingerprint);
      if (previous) return previous;
      const now = this.clock().toISOString(), time = new Date(fields.occurredAt);
      if (!Number.isFinite(time.valueOf()) || time.toISOString() !== fields.occurredAt || fields.occurredAt > now)
        throw new CrmError("state_conflict", "活动发生时间须为有效的已发生时间");
      const activity = CrmManualActivitySchema.parse({ ...fields, scope, id: this.id(), createdBy: principal.subjectId,
        recordedAt: now, revision: 1, revoked: false });
      await unit.insert(activity);
      return this.record(unit, principal, operationId, fingerprint, { activity, action: "created", actorId: principal.subjectId, at: now });
    });
  }

  change(principal: CorePrincipal, target: unknown, id: string, input: unknown) {
    const command = ChangeCrmManualActivitySchema.parse(input);
    return this.run(principal, target, "update", async (unit, scope) => {
      const action = command.action === "correct" ? "corrected" : "revoked";
      const fingerprint = this.fingerprint(principal, scope, action, [CrmIdSchema.parse(id), command]);
      const previous = await this.previous(unit, principal, scope, command.operationId, fingerprint);
      if (previous) return previous;
      const current = await this.current(unit, id);
      if (current.revision !== command.expectedRevision || current.revision >= Number.MAX_SAFE_INTEGER || current.revoked)
        throw new CrmError("revision_conflict", "活动已变化或撤销，请重新读取");
      const activity = { ...current, revision: current.revision + 1,
        ...(command.action === "correct" ? { summary: command.summary } : { revoked: true }) };
      await unit.update(activity, current.revision);
      return this.record(unit, principal, command.operationId, fingerprint, {
        activity, action, actorId: principal.subjectId, at: this.clock().toISOString(), reason: command.reason
      });
    });
  }

  receipt(principal: CorePrincipal, target: unknown, operationId: string) {
    return this.run(principal, target, "read", async (unit, scope) => {
      const original = await unit.original(CrmIdSchema.parse(operationId));
      if (!original || original.actorId !== principal.subjectId || !sameScope(scope, original.receipt.scope)
        || !await unit.read(original.receipt.id)) return { status: "unavailable" as const };
      return { status: "recorded" as const, receipt: original.receipt };
    }, "original_receipt", true);
  }

  private run<T>(principal: CorePrincipal, target: unknown, action: CrmManualActivityRequest["action"],
    work: (unit: CrmManualActivityUnit, scope: CrmManualActivityScope) => Promise<T>,
    purpose: CrmManualActivityRequest["purpose"] = "business", includeArchived = false) {
    if (principal.audience !== "operator") throw new CrmError("denied", "活动只接受租户后台身份");
    const scope = CrmManualActivityScopeSchema.parse(target);
    return this.execution.run({ principal, scope, action, purpose, includeArchived }, unit => work(unit, scope));
  }

  private async current(unit: CrmManualActivityUnit, id: string) {
    const value = await unit.read(CrmIdSchema.parse(id));
    if (!value) throw new CrmError("not_found", "活动不在当前主关联范围");
    return value;
  }

  private fingerprint(principal: CorePrincipal, scope: CrmManualActivityScope, action: CrmManualActivityReceipt["action"], payload: unknown) {
    return requestFingerprint([principal.tenantId, principal.subjectId, scope, action, payload]);
  }

  private async previous(unit: CrmManualActivityUnit, principal: CorePrincipal, scope: CrmManualActivityScope,
    operationId: string, fingerprint: string) {
    const original = await unit.original(operationId);
    if (!original) return;
    if (original.actorId !== principal.subjectId || !sameScope(scope, original.receipt.scope) || original.fingerprint !== fingerprint)
      throw new CrmError("operation_conflict", "原操作键已有不同活动请求");
    await this.current(unit, original.receipt.id);
    return original.receipt;
  }

  private async record(unit: CrmManualActivityUnit, principal: CorePrincipal, operationId: string, fingerprint: string, version: CrmManualActivityVersion) {
    await unit.append(version);
    const { activity, action } = version;
    const receipt = { operationId, id: activity.id, scope: activity.scope, action, revision: activity.revision };
    await unit.save({ actorId: principal.subjectId, fingerprint, receipt });
    return receipt;
  }
}
