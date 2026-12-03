/** 联系点参加原线索事务和行锁，不开启嵌套事务；原收据只核当前成员与原记录人。 */
import { empty, sqltag as sql } from "@prisma/client/runtime/library";
import type { PlatformCoreBusinessAudit, PlatformCoreTransaction } from "@rental-os/platform-core-host";
import { CRM_CORE_ID, CrmError, CrmMemberIdSchema } from "./contracts";
import type { CrmLead } from "./lead-contracts";
import type { CrmLeadAccess, CrmLeadExecution } from "./lead-ports";
import { CrmContactPreferenceSchema } from "./contact-point-contracts";
import { normalizeCrmContactPoint } from "./contact-point-service";
import { crmContactDestinationKey, readCrmContactDestinationHold } from "./contact-destination-mysql";
import { CrmLeadContactPointReceiptSchema, CrmLeadContactPointSchema } from "./lead-contact-point-contracts";
import type { CrmLeadContactPointExecution, CrmLeadContactPointUnit, CrmStoredLeadContactPoint } from "./lead-contact-point-service";

const json = (value: unknown) => typeof value === "string" ? JSON.parse(value) : value;
type Row = { id: string; kind: string; normalized: string; destinationKey: string; active: number | bigint | boolean;
  revision: number | bigint; value: unknown };
export function createMysqlCrmLeadContactPointUnit<Tx extends PlatformCoreTransaction>(tx: Tx, access: CrmLeadAccess, leadId: string,
  lead: () => Promise<CrmLead>, audit: PlatformCoreBusinessAudit<Tx>): CrmLeadContactPointUnit {
  const tenantId = access.tenantId;
  const decode = (row: Row): CrmStoredLeadContactPoint => {
    const point = CrmLeadContactPointSchema.parse(json(row.value));
    if (point.id !== row.id || point.leadId !== leadId || point.kind !== row.kind || point.revision !== Number(row.revision)
      || ![0, 1].includes(Number(row.active)) || Boolean(point.retiredAt) === Boolean(row.active) || normalizeCrmContactPoint(point.kind, point.value) !== row.normalized
      || crmContactDestinationKey(point.kind, row.normalized) !== row.destinationKey)
      throw new CrmError("state_conflict", "线索联系方式与原关系记录不一致");
    return { point, normalized: row.normalized };
  };
  const columns = sql`id,kind,normalized,destination_key AS destinationKey,active,revision,value`;
  return {
    lead,
    async list(query) {
      const filter = sql`FROM crm_lead_contact_points WHERE tenant_id=${tenantId} AND lead_id=${leadId}
        ${query.includeRetired ? empty : sql`AND active=TRUE`}`;
      const rows = await tx.$queryRaw<Row[]>(sql`SELECT ${columns} ${filter} ORDER BY id LIMIT ${query.limit} OFFSET ${query.offset}`);
      const [count] = await tx.$queryRaw<Array<{ total: number | bigint }>>(sql`SELECT COUNT(*) AS total ${filter}`);
      if (!count || !Number.isSafeInteger(Number(count.total))) throw new CrmError("state_conflict", "线索联系方式计数不完整");
      return { rows: rows.map(row => decode(row).point), total: Number(count.total) };
    },
    async read(id) {
      const [row] = await tx.$queryRaw<Row[]>(sql`SELECT ${columns} FROM crm_lead_contact_points
        WHERE tenant_id=${tenantId} AND lead_id=${leadId} AND id=${id} FOR UPDATE`); return row ? decode(row) : undefined;
    },
    async exists(kind, normalized) {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM crm_lead_contact_points WHERE tenant_id=${tenantId}
        AND lead_id=${leadId} AND kind=${kind} AND normalized=${normalized} LIMIT 1`; return rows.length > 0;
    },
    hasHold: (stored, channel, purpose) => readCrmContactDestinationHold(tx, {
      tenantId, leadId, kind: stored.point.kind, normalized: stored.normalized, channel, purpose, includeLeads: true }),
    async insert({ point, normalized }) {
      const count = await tx.$executeRaw`INSERT INTO crm_lead_contact_points
        (tenant_id,id,lead_id,kind,normalized,destination_key,active,revision,value)
        VALUES (${tenantId},${point.id},${leadId},${point.kind},${normalized},${crmContactDestinationKey(point.kind, normalized)},TRUE,${point.revision},${JSON.stringify(point)})`;
      if (count !== 1) throw new CrmError("state_conflict", "线索联系方式未保存");
    },
    async update({ point }, expectedRevision, evidence) {
      const count = await tx.$executeRaw`UPDATE crm_lead_contact_points SET active=${!point.retiredAt},revision=${point.revision},value=${JSON.stringify(point)}
        WHERE tenant_id=${tenantId} AND lead_id=${leadId} AND id=${point.id} AND revision=${expectedRevision}`;
      if (count !== 1) throw new CrmError("revision_conflict", "线索联系方式已变化");
      if (evidence) {
        const written = await tx.$executeRaw`INSERT INTO crm_lead_contact_preference_events
          (tenant_id,point_id,revision,channel,purpose,decision,evidence_scope,value)
          VALUES (${tenantId},${point.id},${evidence.revision},${evidence.channel},${evidence.purpose},${evidence.decision},${evidence.scope},${JSON.stringify(evidence)})`;
        if (written !== 1) throw new CrmError("state_conflict", "线索联系依据历史未保存");
      }
    },
    async history(id, before, limit) {
      const rows = await tx.$queryRaw<Array<{ revision: number | bigint; value: unknown }>>(sql`SELECT revision,value FROM crm_lead_contact_preference_events
        WHERE tenant_id=${tenantId} AND point_id=${id} ${before ? sql`AND revision<${before}` : empty} ORDER BY revision DESC LIMIT ${limit}`);
      return rows.map(row => { const evidence = CrmContactPreferenceSchema.parse(json(row.value));
        if (evidence.revision !== Number(row.revision)) throw new CrmError("state_conflict", "线索联系依据修订不一致"); return evidence; });
    },
    async original(operationId) {
      const [row] = await tx.$queryRaw<Array<{ actorId: string; leadId: string; pointId: string; fingerprint: string; result: unknown }>>`
        SELECT actor_id AS actorId,lead_id AS leadId,point_id AS pointId,fingerprint,result FROM crm_lead_contact_point_operations
        WHERE tenant_id=${tenantId} AND operation_id=${operationId}`;
      if (!row) return; const receipt = CrmLeadContactPointReceiptSchema.parse(json(row.result));
      if (receipt.operationId !== operationId || receipt.leadId !== row.leadId || receipt.pointId !== row.pointId)
        throw new CrmError("state_conflict", "线索联系方式原收据关联不一致");
      return { actorId: CrmMemberIdSchema.parse(row.actorId), fingerprint: row.fingerprint, receipt };
    },
    async save({ actorId, fingerprint, receipt }) {
      const count = await tx.$executeRaw`INSERT INTO crm_lead_contact_point_operations (tenant_id,operation_id,lead_id,point_id,actor_id,fingerprint,result)
        VALUES (${tenantId},${receipt.operationId},${leadId},${receipt.pointId},${actorId},${fingerprint},${JSON.stringify(receipt)})`;
      if (count !== 1) throw new CrmError("state_conflict", "线索联系方式原结果未保存");
      await audit.recordCoreBusinessReceipt(tx, { tenantId, coreId: CRM_CORE_ID, userId: actorId, targetType: "crm-lead-contact-point",
        targetId: receipt.pointId, operationId: receipt.operationId, revision: receipt.revision, fingerprint, state: receipt.action });
    }
  };
}
export function createCrmLeadContactPointExecution(leads: CrmLeadExecution): CrmLeadContactPointExecution {
  return { run: (request, work) => leads.run({ principal: request.principal, purpose: request.purpose,
    action: request.action === "read" ? "read" : "update", contactPoint: { action: request.action, wideDenial: request.wideDenial } }, async unit => {
    if (!unit.contactPoints) throw new CrmError("denied", "当前线索执行器未装配联系方式"); return work(unit.contactPoints(request.leadId));
  }) };
}
