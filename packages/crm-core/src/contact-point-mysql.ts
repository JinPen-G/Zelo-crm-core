/** 联系点与偏好事件存于独立 CRM 表，按当前关系读写并同事务审计。 */
import { createHash } from "node:crypto";
import type { CoreHostSqlClient, CoreHostSqlTransaction } from "@rental-os/core-host/mysql";
import { CrmError, CrmMemberIdSchema } from "./contracts";
import { MysqlCrmContactRepository } from "./contact-mysql";
import { CrmContactPointReceiptSchema, CrmContactPointSchema, type CrmContactPoint, type CrmContactPointQuery,
  type CrmContactPreference } from "./contact-point-contracts";
import { normalizeCrmContactPoint, sameContactPointRelation, type CrmContactPointExecution, type CrmContactPointRelation,
  type CrmContactPointRequest, type CrmContactPointStore, type CrmStoredContactPoint, type CrmStoredContactPointReceipt } from "./contact-point-service";
import type { CrmCustomerAccess } from "./customer-ports";

type PointRow = { id: string; contactId: string | null; normalized: string; revision: bigint | number;
  active: boolean | number | bigint; value: unknown };
const json = (value: unknown): unknown => typeof value === "string" ? JSON.parse(value) : value;
const relationKey = ({ contactId }: CrmContactPointRelation) => contactId ? `contact:${contactId}` : "customer";
// 邮箱同意仍绑定原值；拒绝以大小写折叠覆盖可能指向同一收件箱的地址。
const destinationKey = (kind: CrmContactPoint["kind"], normalized: string) =>
  createHash("sha256").update(JSON.stringify([kind, normalized.toLowerCase()])).digest("hex");

class MysqlCrmContactPointStore<Tx extends CoreHostSqlTransaction> implements CrmContactPointStore {
  private readonly contacts: MysqlCrmContactRepository<Tx>;
  constructor(private readonly tx: Tx, private readonly tenantId: string,
    private readonly audit: (value: CrmStoredContactPointReceipt) => Promise<void>) {
    this.contacts = new MysqlCrmContactRepository(tx, tenantId, async () => { throw new Error("contact_point_cannot_write_contact"); });
  }

  customer(customerId: string, ownerId: string) { return this.contacts.customer(customerId, ownerId); }
  async contact(customerId: string, contactId: string) { return (await this.contacts.contact(customerId, contactId))?.relation; }

  async list(relation: CrmContactPointRelation, query: CrmContactPointQuery) {
    const key = relationKey(relation);
    const rows = await this.tx.$queryRaw<PointRow[]>`
      SELECT id,contact_id AS contactId,normalized,revision,active,value FROM crm_contact_points
      WHERE tenant_id=${this.tenantId} AND customer_id=${relation.customerId} AND relation_key=${key}
        AND (${query.includeRetired} OR active=TRUE) ORDER BY id LIMIT ${query.limit} OFFSET ${query.offset}`;
    const count = await this.tx.$queryRaw<Array<{ total: bigint | number }>>`
      SELECT COUNT(*) AS total FROM crm_contact_points
      WHERE tenant_id=${this.tenantId} AND customer_id=${relation.customerId} AND relation_key=${key}
        AND (${query.includeRetired} OR active=TRUE)`;
    if (count.length !== 1) throw new CrmError("state_conflict", "联系点列表观察不完整");
    return { rows: rows.map(row => this.decode(relation, row).point), total: Number(count[0].total) };
  }

  async point(relation: CrmContactPointRelation, pointId: string) {
    const rows = await this.tx.$queryRaw<PointRow[]>`
      SELECT id,contact_id AS contactId,normalized,revision,active,value FROM crm_contact_points
      WHERE tenant_id=${this.tenantId} AND customer_id=${relation.customerId} AND relation_key=${relationKey(relation)} AND id=${pointId}`;
    return rows[0] && this.decode(relation, rows[0]);
  }

  async exists(relation: CrmContactPointRelation, kind: CrmContactPoint["kind"], normalized: string) {
    const rows = await this.tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM crm_contact_points WHERE tenant_id=${this.tenantId} AND customer_id=${relation.customerId}
      AND relation_key=${relationKey(relation)} AND kind=${kind} AND normalized=${normalized} LIMIT 1`;
    return rows.length !== 0;
  }

  async hasDestinationHold({ point, normalized }: CrmStoredContactPoint,
    channel: CrmContactPreference["channel"], purpose: CrmContactPreference["purpose"]) {
    const rows = await this.tx.$queryRaw<Array<{ blocked: number }>>`
      SELECT 1 AS blocked FROM crm_contact_points p
      INNER JOIN crm_contact_preference_events e ON e.tenant_id=p.tenant_id AND e.point_id=p.id
      WHERE p.tenant_id=${this.tenantId} AND p.destination_key=${destinationKey(point.kind, normalized)}
        AND e.channel=${channel} AND e.purpose=${purpose} AND e.decision='denied'
        AND (e.evidence_scope IN ('destination','unresolved')
          OR (p.customer_id=${point.customerId} AND p.relation_key=${relationKey(point)})) LIMIT 1`;
    return rows.length !== 0;
  }

  async insert({ point, normalized }: CrmStoredContactPoint) {
    const inserted = await this.tx.$executeRaw`INSERT INTO crm_contact_points
      (tenant_id,id,customer_id,contact_id,relation_key,kind,normalized,destination_key,active,revision,value)
      VALUES (${this.tenantId},${point.id},${point.customerId},${point.contactId ?? null},${relationKey(point)},${point.kind},
        ${normalized},${destinationKey(point.kind, normalized)},TRUE,${point.revision},${JSON.stringify(point)})`;
    if (inserted !== 1) throw new CrmError("state_conflict", "联系方式未写入");
  }

  async update({ point }: CrmStoredContactPoint, expectedRevision: number, evidence?: CrmContactPreference) {
    const changed = await this.tx.$executeRaw`UPDATE crm_contact_points
      SET active=${!point.retiredAt},revision=${point.revision},value=${JSON.stringify(point)}
      WHERE tenant_id=${this.tenantId} AND customer_id=${point.customerId} AND relation_key=${relationKey(point)}
        AND id=${point.id} AND revision=${expectedRevision}`;
    if (changed !== 1) throw new CrmError("revision_conflict", "联系方式已变化");
    if (!evidence) return;
    const inserted = await this.tx.$executeRaw`INSERT INTO crm_contact_preference_events
      (tenant_id,point_id,revision,channel,purpose,decision,evidence_scope,value)
      VALUES (${this.tenantId},${point.id},${evidence.revision},${evidence.channel},${evidence.purpose},${evidence.decision},
        ${evidence.scope},${JSON.stringify(evidence)})`;
    if (inserted !== 1) throw new CrmError("state_conflict", "联系偏好历史未写入");
  }

  async receipt(operationId: string) {
    const rows = await this.tx.$queryRaw<Array<{ pointId: string; actorId: string; fingerprint: string; result: unknown }>>`
      SELECT point_id AS pointId,actor_id AS actorId,fingerprint,result FROM crm_contact_point_operations
      WHERE tenant_id=${this.tenantId} AND operation_id=${operationId}`;
    if (!rows[0]) return;
    const result = CrmContactPointReceiptSchema.parse(json(rows[0].result));
    if (result.operationId !== operationId || result.pointId !== rows[0].pointId)
      throw new CrmError("state_conflict", "联系方式原收据与原操作键不符");
    return { result, actorId: CrmMemberIdSchema.parse(rows[0].actorId), fingerprint: rows[0].fingerprint };
  }

  async saveReceipt(value: CrmStoredContactPointReceipt) {
    const { actorId, fingerprint, result } = value;
    const inserted = await this.tx.$executeRaw`INSERT INTO crm_contact_point_operations
      (tenant_id,operation_id,point_id,actor_id,fingerprint,result)
      VALUES (${this.tenantId},${result.operationId},${result.pointId},${actorId},${fingerprint},${JSON.stringify(result)})`;
    if (inserted !== 1) throw new CrmError("state_conflict", "联系方式原收据未写入");
    await this.audit(value);
  }

  private decode(relation: CrmContactPointRelation, row: PointRow): CrmStoredContactPoint {
    const point = CrmContactPointSchema.parse(json(row.value));
    const active = point.retiredAt ? [false, 0, 0n] : [true, 1, 1n];
    if (!sameContactPointRelation(point, relation) || (point.contactId ?? null) !== row.contactId || point.id !== row.id
      || point.revision !== Number(row.revision) || !active.includes(row.active) || normalizeCrmContactPoint(point.kind, point.value) !== row.normalized)
      throw new CrmError("state_conflict", "联系方式与当前关系记录不符");
    return { point, normalized: row.normalized };
  }
}

export function createMysqlCrmContactPointExecution<Tx extends CoreHostSqlTransaction>(database: CoreHostSqlClient<Tx>, authority: {
  authorize(tx: Tx, request: CrmContactPointRequest): Promise<CrmCustomerAccess & { revalidate(): Promise<void> }>;
  audit(tx: Tx, tenantId: string, value: CrmStoredContactPointReceipt): Promise<void>;
}): CrmContactPointExecution {
  return { run(request, work) { return database.$transaction(async tx => {
    const access = await authority.authorize(tx, request);
    const store = new MysqlCrmContactPointStore(tx, access.tenantId, value => authority.audit(tx, access.tenantId, value));
    const result = await work(store, access);
    await access.revalidate();
    return result;
  }, { isolationLevel: "ReadCommitted" }); } };
}
