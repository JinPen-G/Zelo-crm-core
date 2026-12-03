/** 线索本人权限和联系依据各自核验；原拒绝只追加，不因停用或编辑恢复允许。 */
import { randomUUID } from "node:crypto";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { CrmError, CrmIdSchema } from "./contracts";
import type { CrmLead } from "./lead-contracts";
import { CrmContactBasisQuerySchema, type CrmContactPreference } from "./contact-point-contracts";
import { normalizeCrmContactPoint, nextCrmContactPreference } from "./contact-point-service";
import { ChangeCrmLeadContactPointSchema, CreateCrmLeadContactPointSchema, CrmLeadContactPointHistoryQuerySchema,
  CrmLeadContactPointPageSchema, CrmLeadContactPointQuerySchema, CrmLeadContactPointReceiptSchema, CrmLeadContactPointSchema,
  type CrmLeadContactPoint, type CrmLeadContactPointQuery, type CrmLeadContactPointReceipt } from "./lead-contact-point-contracts";

export type CrmLeadContactPointRequest = { principal: CorePrincipal; leadId: string; action: "read" | "create" | "update";
  purpose: "business" | "original_receipt"; wideDenial: boolean };
export type CrmStoredLeadContactPoint = { point: CrmLeadContactPoint; normalized: string };
export type CrmOriginalLeadContactPoint = { actorId: string; fingerprint: string; receipt: CrmLeadContactPointReceipt };
export interface CrmLeadContactPointUnit {
  lead(): Promise<CrmLead>;
  list(query: CrmLeadContactPointQuery): Promise<{ rows: CrmLeadContactPoint[]; total: number }>;
  read(id: string): Promise<CrmStoredLeadContactPoint | undefined>;
  exists(kind: CrmLeadContactPoint["kind"], normalized: string): Promise<boolean>;
  hasHold(point: CrmStoredLeadContactPoint, channel: CrmContactPreference["channel"], purpose: CrmContactPreference["purpose"]): Promise<boolean>;
  insert(point: CrmStoredLeadContactPoint): Promise<void>;
  update(point: CrmStoredLeadContactPoint, expectedRevision: number, evidence?: CrmContactPreference): Promise<void>;
  history(id: string, before: number | undefined, limit: number): Promise<CrmContactPreference[]>;
  original(operationId: string): Promise<CrmOriginalLeadContactPoint | undefined>;
  save(original: CrmOriginalLeadContactPoint): Promise<void>;
}
export interface CrmLeadContactPointExecution {
  run<T>(request: CrmLeadContactPointRequest, work: (unit: CrmLeadContactPointUnit) => Promise<T>): Promise<T>;
}
export class CrmLeadContactPointService {
  constructor(private readonly execution: CrmLeadContactPointExecution, private readonly clock: () => Date = () => new Date(),
    private readonly id: () => string = randomUUID) {}
  private run<T>(principal: CorePrincipal, leadId: string, action: CrmLeadContactPointRequest["action"],
    work: (unit: CrmLeadContactPointUnit) => Promise<T>, purpose: CrmLeadContactPointRequest["purpose"] = "business", wideDenial = false) {
    if (principal.audience !== "operator") throw new CrmError("denied", "线索联系方式需要当前租户后台身份");
    CrmIdSchema.parse(leadId); return this.execution.run({ principal, leadId, action, purpose, wideDenial }, work);
  }
  private active(lead: CrmLead) {
    if (lead.archived || !["new", "following"].includes(lead.state)) throw new CrmError("state_conflict", "仅有效未转化线索可维护销售联系方式");
  }
  private async current(unit: CrmLeadContactPointUnit, id: string) {
    const point = await unit.read(CrmIdSchema.parse(id)); if (!point) throw new CrmError("not_found", "联系方式不在当前线索内"); return point;
  }
  private async previous(unit: CrmLeadContactPointUnit, principal: CorePrincipal, leadId: string, operationId: string, fingerprint: string) {
    const old = await unit.original(operationId); if (!old) return;
    if (old.actorId !== principal.subjectId || old.receipt.leadId !== leadId || old.fingerprint !== fingerprint)
      throw new CrmError("operation_conflict", "原操作键已用于其他线索联系方式请求"); return old.receipt;
  }
  private async save(unit: CrmLeadContactPointUnit, principal: CorePrincipal, point: CrmLeadContactPoint, operationId: string,
    fingerprint: string, action: CrmLeadContactPointReceipt["action"]) {
    const receipt = CrmLeadContactPointReceiptSchema.parse({ operationId, leadId: point.leadId, pointId: point.id, revision: point.revision, action });
    await unit.save({ actorId: principal.subjectId, fingerprint, receipt }); return receipt;
  }
  list(principal: CorePrincipal, leadId: string, input: unknown) {
    const query = CrmLeadContactPointQuerySchema.parse(input);
    return this.run(principal, leadId, "read", async unit => { await unit.lead(); return CrmLeadContactPointPageSchema.parse(await unit.list(query)); });
  }
  create(principal: CorePrincipal, leadId: string, input: unknown) {
    const command = CreateCrmLeadContactPointSchema.parse(input), fingerprint = requestFingerprint([principal.tenantId, principal.subjectId, leadId, "lead-point.create", command]);
    return this.run(principal, leadId, "create", async unit => {
      const old = await this.previous(unit, principal, leadId, command.operationId, fingerprint); if (old) return old;
      this.active(await unit.lead()); const normalized = normalizeCrmContactPoint(command.kind, command.value);
      if (await unit.exists(command.kind, normalized)) throw new CrmError("state_conflict", "该线索已保存此联系方式，请同时查阅停用记录");
      const point = CrmLeadContactPointSchema.parse({ id: this.id(), leadId, kind: command.kind, value: command.value, source: command.source,
        createdBy: principal.subjectId, createdAt: this.clock().toISOString(), revision: 1, preferences: [] });
      await unit.insert({ point, normalized }); return this.save(unit, principal, point, command.operationId, fingerprint, "created");
    });
  }
  change(principal: CorePrincipal, leadId: string, pointId: string, input: unknown) {
    CrmIdSchema.parse(pointId); const command = ChangeCrmLeadContactPointSchema.parse(input);
    const fingerprint = requestFingerprint([principal.tenantId, principal.subjectId, leadId, pointId, "lead-point.change", command]);
    const wide = command.action === "preference" && command.evidence.decision === "denied" && command.evidence.scope !== "relationship";
    return this.run(principal, leadId, "update", async unit => {
      const old = await this.previous(unit, principal, leadId, command.operationId, fingerprint); if (old) return old;
      const lead = await unit.lead(), current = await this.current(unit, pointId), { point } = current;
      if (lead.state === "converted") throw new CrmError("state_conflict", "已转化线索的联系方式只读，请在目标关系维护");
      if (point.revision !== command.expectedRevision || point.revision >= Number.MAX_SAFE_INTEGER)
        throw new CrmError("revision_conflict", "线索联系方式已变化，请重新读取");
      const now = this.clock().toISOString(), revision = point.revision + 1;
      if (command.action === "retire") {
        this.active(lead); if (point.retiredAt) throw new CrmError("state_conflict", "该联系方式已停用");
        const changed = { ...point, revision, retiredAt: now }; await unit.update({ ...current, point: changed }, point.revision);
        return this.save(unit, principal, changed, command.operationId, fingerprint, "retired");
      }
      if (command.evidence.decision !== "denied") {
        this.active(lead); if (point.retiredAt) throw new CrmError("state_conflict", "停用联系方式只能补录明确拒绝");
      }
      const event = nextCrmContactPreference(point, command.evidence, principal.subjectId, now);
      const changed = CrmLeadContactPointSchema.parse({ ...point, revision,
        preferences: [...point.preferences.filter(p => p.channel !== event.channel || p.purpose !== event.purpose), event] });
      await unit.update({ ...current, point: changed }, point.revision, event);
      return this.save(unit, principal, changed, command.operationId, fingerprint, "preference_recorded");
    }, "business", wide);
  }
  basis(principal: CorePrincipal, leadId: string, pointId: string, input: unknown) {
    CrmIdSchema.parse(pointId); const query = CrmContactBasisQuerySchema.omit({ contactId: true }).parse(input);
    return this.run(principal, leadId, "read", async unit => {
      const lead = await unit.lead(), stored = await this.current(unit, pointId), { point } = stored;
      if ((point.kind === "email") !== (query.channel === "email")) throw new CrmError("state_conflict", "联系渠道与联系方式不一致");
      if (lead.archived || lead.state === "invalid" || lead.state === "converted" || point.retiredAt || await unit.hasHold(stored, query.channel, query.purpose))
        return { decision: "denied" as const };
      const preference = point.preferences.find(p => p.channel === query.channel && p.purpose === query.purpose);
      return { decision: preference?.decision ?? "unknown" as const };
    });
  }
  history(principal: CorePrincipal, leadId: string, pointId: string, input: unknown) {
    const { before, limit } = CrmLeadContactPointHistoryQuerySchema.parse(input);
    return this.run(principal, leadId, "read", async unit => {
      await unit.lead(); await this.current(unit, pointId); const found = await unit.history(pointId, before, limit + 1), entries = found.slice(0, limit);
      return { entries, next: found.length > limit ? entries.at(-1)?.revision : undefined };
    });
  }
  receipt(principal: CorePrincipal, leadId: string, operationId: string) {
    CrmIdSchema.parse(operationId); return this.run(principal, leadId, "read", async unit => {
      const old = await unit.original(operationId);
      return old?.actorId === principal.subjectId && old.receipt.leadId === leadId
        ? { status: "recorded" as const, receipt: old.receipt } : { status: "unavailable" as const };
    }, "original_receipt");
  }
}
