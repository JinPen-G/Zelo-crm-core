/** 转化先冻结预览，提交时重核原对象。跨聚合参加者复用原用例，所有业务与收据同事务回滚。 */
import { randomUUID } from "node:crypto";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { CrmError, CrmIdSchema } from "./contracts";
import { CrmLeadSchema, type CrmLead } from "./lead-contracts";
import { CommitCrmLeadConversionSchema, CrmLeadConversionPreviewSchema, CrmLeadConversionSelectionSchema,
  CrmLeadConversionResultSchema, type CrmLeadConversionPreview, type CrmLeadConversionSelection, type CrmLeadConversionResult } from "./lead-conversion-contracts";
import type { CrmLeadExecution, CrmLeadUnit } from "./lead-ports";
import { CrmCustomerQuerySchema, type CrmCustomerQuery, type CrmCustomerPage } from "./customer-contracts";

export interface CrmPreparedLeadConversion {
  fingerprint: string;
  projection: Omit<CrmLeadConversionPreview, "id" | "leadId" | "leadRevision" | "expiresAt">;
}
export interface CrmStoredLeadConversionPreview {
  id: string; leadId: string; actorId: string; selection: CrmLeadConversionSelection;
  fingerprint: string; expiresAt: string; consumed: boolean;
}
export interface CrmLeadConversionParticipant {
  customers(query: CrmCustomerQuery): Promise<CrmCustomerPage>;
  options(): Promise<import("zod").z.infer<typeof import("./lead-conversion-contracts").CrmLeadConversionOptionsSchema>>;
  prepare(lead: CrmLead, selection: CrmLeadConversionSelection): Promise<CrmPreparedLeadConversion>;
  execute(lead: CrmLead, selection: CrmLeadConversionSelection, operationId: string, conversionId: string): Promise<Omit<CrmLeadConversionResult, "revision">>;
  savePreview(preview: CrmStoredLeadConversionPreview): Promise<void>;
  preview(id: string): Promise<CrmStoredLeadConversionPreview | undefined>;
  consume(preview: CrmStoredLeadConversionPreview): Promise<boolean>;
  original(operationId: string): Promise<{ actorId: string; result: CrmLeadConversionResult } | undefined>;
  mapping(leadId: string): Promise<CrmLeadConversionResult | undefined>;
  saveResult(result: CrmLeadConversionResult, selection: CrmLeadConversionSelection): Promise<void>;
  revalidate(): Promise<void>;
}
export class CrmLeadConversionService {
  constructor(private readonly execution: CrmLeadExecution, private readonly clock: () => Date = () => new Date(),
    private readonly id: () => string = randomUUID) {}
  private run<T>(principal: CorePrincipal, action: "read" | "convert", purpose: "business" | "original_receipt",
    work: (unit: CrmLeadUnit, conversion: CrmLeadConversionParticipant) => Promise<T>) {
    if (principal.audience !== "operator") throw new CrmError("denied", "线索转化需要当前后台身份");
    return this.execution.run({ principal, action, purpose, conversion: true }, unit => {
      if (!unit.conversion) throw new CrmError("denied", "当前宿主尚未装配线索转化参加者");
      return work(unit, unit.conversion);
    });
  }
  private async lead(unit: CrmLeadUnit, id: string, convert = false) {
    const lead = await unit.read(CrmIdSchema.parse(id));
    if (!lead) throw new CrmError("not_found", "线索不在当前范围");
    if (convert && (lead.archived || !["new", "following"].includes(lead.state) || !lead.ownerId))
      throw new CrmError("state_conflict", "仅有效且已有负责人的未转化线索可以转化");
    return lead;
  }
  options(principal: CorePrincipal, leadId: string) {
    return this.run(principal, "convert", "business", async (unit, conversion) => { await this.lead(unit, leadId, true); return conversion.options(); });
  }
  customers(principal: CorePrincipal, leadId: string, input: unknown) {
    const query = CrmCustomerQuerySchema.parse(input);
    return this.run(principal, "convert", "business", async (unit, conversion) => {
      const lead = await this.lead(unit, leadId, true);
      if (lead.ownerId !== principal.subjectId) throw new CrmError("not_found", "线索不在本人范围");
      if (lead.kind !== "unknown" && query.kind && query.kind !== lead.kind) throw new CrmError("state_conflict", "客户候选主体类型不一致");
      return conversion.customers({ ...query, ...(lead.kind === "unknown" ? {} : { kind: lead.kind }) });
    });
  }
  preview(principal: CorePrincipal, leadId: string, input: unknown) {
    const selection = CrmLeadConversionSelectionSchema.parse(input);
    return this.run(principal, "convert", "business", async (unit, conversion) => {
      const lead = await this.lead(unit, leadId, true);
      if (lead.ownerId !== principal.subjectId || lead.revision !== selection.expectedRevision)
        throw new CrmError(lead.ownerId !== principal.subjectId ? "not_found" : "revision_conflict", "请重新读取本人线索及修订");
      if (lead.kind !== "unknown" && lead.kind !== selection.kind) throw new CrmError("state_conflict", "转化目标与已核定线索主体类型不一致");
      const prepared = await conversion.prepare(lead, selection), id = this.id(), expiresAt = new Date(this.clock().getTime() + 5 * 60_000).toISOString();
      await conversion.savePreview({ id, leadId, actorId: principal.subjectId, selection, fingerprint: prepared.fingerprint, expiresAt, consumed: false });
      return CrmLeadConversionPreviewSchema.parse({ ...prepared.projection, id, leadId, leadRevision: lead.revision, expiresAt });
    });
  }
  commit(principal: CorePrincipal, leadId: string, input: unknown) {
    CrmIdSchema.parse(leadId); const command = CommitCrmLeadConversionSchema.parse(input);
    const fingerprint = requestFingerprint([principal.tenantId, principal.subjectId, "lead.converted", leadId, command]);
    return this.run(principal, "convert", "business", async (unit, conversion) => {
      const previous = await unit.original(command.operationId);
      if (previous) {
        if (previous.actorId !== principal.subjectId || previous.fingerprint !== fingerprint || previous.receipt.leadId !== leadId || previous.receipt.action !== "converted")
          throw new CrmError("operation_conflict", "原操作键已用于其他线索意图");
        const original = await conversion.original(command.operationId);
        if (!original || original.actorId !== principal.subjectId) throw new CrmError("state_conflict", "转化原收据缺少同事务映射");
        return original.result;
      }
      const preview = await conversion.preview(command.previewId), lead = await this.lead(unit, leadId, true);
      if (!preview || preview.actorId !== principal.subjectId || preview.leadId !== leadId || preview.consumed || preview.expiresAt <= this.clock().toISOString())
        throw new CrmError("state_conflict", "转化预览已失效，请重新核定");
      if (lead.ownerId !== principal.subjectId || lead.revision !== preview.selection.expectedRevision || lead.revision >= Number.MAX_SAFE_INTEGER)
        throw new CrmError("revision_conflict", "线索归属或修订已变化");
      if (lead.kind !== "unknown" && lead.kind !== preview.selection.kind) throw new CrmError("state_conflict", "线索主体类型已变化");
      if ((await conversion.prepare(lead, preview.selection)).fingerprint !== preview.fingerprint)
        throw new CrmError("revision_conflict", "目标、联系依据、销售流程或当前资格已变化，请重新预览");
      if (!await conversion.consume(preview)) throw new CrmError("revision_conflict", "转化预览已被消费");
      const created = await conversion.execute(lead, preview.selection, command.operationId, this.id()), now = this.clock().toISOString();
      const result = CrmLeadConversionResultSchema.parse({ ...created, revision: lead.revision + 1 });
      const converted = CrmLeadSchema.parse({ ...lead, kind: preview.selection.kind, state: "converted", conversionId: result.conversionId,
        revision: result.revision, updatedBy: principal.subjectId, updatedAt: now });
      await unit.update(converted, lead);
      await conversion.saveResult(result, preview.selection);
      await unit.append({ lead: converted, actorId: principal.subjectId, at: now, action: "converted" });
      await unit.save({ actorId: principal.subjectId, fingerprint, receipt: { operationId: command.operationId, leadId, revision: result.revision, action: "converted" } });
      return result;
    });
  }
  mapping(principal: CorePrincipal, leadId: string) {
    return this.run(principal, "read", "business", async (unit, conversion) => {
      const lead = await this.lead(unit, leadId), result = await conversion.mapping(leadId);
      if (lead.state !== "converted" || !result) return { status: "unavailable" as const };
      if (result.conversionId !== lead.conversionId) throw new CrmError("state_conflict", "转化主关联与原结果不一致");
      return { status: "recorded" as const, result };
    });
  }
  receipt(principal: CorePrincipal, leadId: string, operationId: string) {
    CrmIdSchema.parse(leadId); CrmIdSchema.parse(operationId);
    return this.run(principal, "read", "original_receipt", async (_unit, conversion) => {
      const old = await conversion.original(operationId);
      return old?.actorId === principal.subjectId && old.result.leadId === leadId
        ? { status: "recorded" as const, result: old.result } : { status: "unavailable" as const };
    });
  }
}
