/** 联系人使用租户内原客户锁，关系、原结果与审计一起提交。 */
import type { CoreHostSqlClient, CoreHostSqlTransaction } from "@rental-os/core-host/mysql";
import { CrmError, CrmIdSchema, CrmMemberIdSchema } from "./contracts";
import { CrmPartySchema, type CrmParty } from "./customer-contracts";
import { MysqlCrmCustomerRepository } from "./customer-mysql";
import type { CrmCustomerAccess, CrmCustomerExecutionRequest } from "./customer-ports";
import { CrmContactReceiptSchema, CrmContactSchema, type CrmContact, type CrmContactQuery } from "./contact-contracts";
import type { CrmContactExecution, CrmContactRecord, CrmContactRepository, CrmStoredContactReceipt } from "./contact-service";

const json = (value: unknown): unknown => typeof value === "string" ? JSON.parse(value) : value;
type RelationRow = { id: string; personId: string; active: boolean | number | bigint; revision: number | bigint; value: unknown };

export class MysqlCrmContactRepository<Tx extends CoreHostSqlTransaction> implements CrmContactRepository {
  private readonly customers: MysqlCrmCustomerRepository<Tx>;

  constructor(private readonly tx: Tx, private readonly tenantId: string,
    private readonly audit: (receipt: CrmStoredContactReceipt) => Promise<void>) {
    this.customers = new MysqlCrmCustomerRepository(tx, tenantId, async () => { throw new Error("contact_cannot_write_customer"); });
  }

  customer(id: string, ownerId: string) {
    return this.customers.customer(id, ownerId);
  }

  async contact(customerId: string, contactId: string) {
    const rows = await this.tx.$queryRaw<RelationRow[]>`SELECT id, person_id AS personId, active, revision, value
      FROM crm_contact_relations WHERE tenant_id=${this.tenantId} AND customer_id=${customerId} AND id=${contactId}`;
    if (!rows[0]) return;
    return { relation: this.relation(customerId, rows[0]), personId: CrmIdSchema.parse(rows[0].personId) };
  }

  async list(customerId: string, query: CrmContactQuery) {
    const active = query.status === "all" ? null : query.status === "active", search = query.search ?? "";
    const rows = await this.tx.$queryRaw<RelationRow[]>`SELECT id, person_id AS personId, active, revision, value
      FROM crm_contact_relations WHERE tenant_id=${this.tenantId} AND customer_id=${customerId}
      AND (${active} IS NULL OR active=${active})
      AND (${search}='' OR LOCATE(${search},JSON_UNQUOTE(JSON_EXTRACT(value,'$.displayName')))>0)
      ORDER BY id LIMIT ${query.limit} OFFSET ${query.offset}`;
    const counts = await this.tx.$queryRaw<Array<{ count: number | bigint }>>`SELECT COUNT(*) AS count
      FROM crm_contact_relations WHERE tenant_id=${this.tenantId} AND customer_id=${customerId}
      AND (${active} IS NULL OR active=${active})
      AND (${search}='' OR LOCATE(${search},JSON_UNQUOTE(JSON_EXTRACT(value,'$.displayName')))>0)`;
    if (counts.length !== 1) throw new CrmError("state_conflict", "联系人列表观察不完整");
    return { rows: rows.map(row => this.relation(customerId, row)), total: Number(counts[0].count) };
  }

  async hasActiveContact(customerId: string, personId: string) {
    const rows = await this.tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM crm_contact_relations
      WHERE tenant_id=${this.tenantId} AND customer_id=${customerId} AND person_id=${personId} AND active=TRUE LIMIT 1`;
    return rows.length !== 0;
  }

  async create(record: CrmContactRecord, person: CrmParty | undefined) {
    const { relation, personId } = record;
    if (person) {
      const value = CrmPartySchema.parse(person);
      if (value.tenantId !== this.tenantId || value.id !== personId || value.kind !== "person")
        throw new CrmError("denied", "自然人主体与联系人关系不匹配");
      await this.tx.$executeRaw`INSERT INTO crm_parties (tenant_id,id,kind,value)
        VALUES (${this.tenantId},${value.id},${value.kind},${JSON.stringify(value)})`;
    }
    const inserted = await this.tx.$executeRaw`INSERT INTO crm_contact_relations
      (tenant_id,customer_id,id,person_id,active,revision,value)
      SELECT tenant_id,${relation.customerId},${relation.id},id,TRUE,${relation.revision},${JSON.stringify(relation)}
      FROM crm_parties WHERE tenant_id=${this.tenantId} AND id=${personId} AND kind='person'`;
    if (inserted !== 1) throw new CrmError("not_found", "当前关系无法核定自然人主体");
  }

  async update(relation: CrmContact, expectedRevision: number) {
    const changed = await this.tx.$executeRaw`UPDATE crm_contact_relations
      SET active=${!relation.endedAt},revision=${relation.revision},value=${JSON.stringify(relation)}
      WHERE tenant_id=${this.tenantId} AND customer_id=${relation.customerId} AND id=${relation.id}
        AND revision=${expectedRevision} AND active=TRUE`;
    if (changed !== 1) throw new CrmError("revision_conflict", "联系人关系已变化");
  }

  async receipt(operationId: string) {
    const rows = await this.tx.$queryRaw<Array<{ actorId: string; fingerprint: string; result: unknown }>>`
      SELECT actor_id AS actorId,fingerprint,result FROM crm_contact_operations
      WHERE tenant_id=${this.tenantId} AND operation_id=${operationId}`;
    if (!rows[0]) return;
    const result = CrmContactReceiptSchema.parse(json(rows[0].result));
    if (result.operationId !== operationId) throw new CrmError("state_conflict", "联系人原收据与原操作键不符");
    return { actorId: CrmMemberIdSchema.parse(rows[0].actorId), fingerprint: rows[0].fingerprint, result };
  }

  async saveReceipt(receipt: CrmStoredContactReceipt) {
    const { actorId, fingerprint, result } = receipt;
    await this.tx.$executeRaw`INSERT INTO crm_contact_operations
      (tenant_id,operation_id,customer_id,contact_id,actor_id,fingerprint,result)
      VALUES (${this.tenantId},${result.operationId},${result.customerId},${result.contactId},${actorId},${fingerprint},${JSON.stringify(result)})`;
    await this.audit(receipt);
  }

  private relation(customerId: string, row: RelationRow) {
    const value = CrmContactSchema.parse(json(row.value));
    const expectedActive = value.endedAt ? [false, 0, 0n] : [true, 1, 1n];
    if (value.customerId !== customerId || value.id !== row.id || value.revision !== Number(row.revision)
      || !expectedActive.includes(row.active)) throw new CrmError("state_conflict", "联系人关系与当前记录不符");
    return value;
  }
}

export function createMysqlCrmContactExecution<Tx extends CoreHostSqlTransaction>(database: CoreHostSqlClient<Tx>, authority: {
  authorize(tx: Tx, request: CrmCustomerExecutionRequest): Promise<CrmCustomerAccess & { revalidate(): Promise<void> }>;
  audit(tx: Tx, tenantId: string, receipt: CrmStoredContactReceipt): Promise<void>;
}): CrmContactExecution {
  return { run(request, work) { return database.$transaction(async tx => {
    const access = await authority.authorize(tx, request);
    const repository = new MysqlCrmContactRepository(tx, access.tenantId, receipt => authority.audit(tx, access.tenantId, receipt));
    const result = await work(repository, access);
    await access.revalidate();
    return result;
  }, { isolationLevel: "ReadCommitted" }); } };
}
