/** 客户自有持久化：当前授权、本人范围、Party/Customer、原操作和审计使用同一事务。 */
import type { CoreHostSqlClient, CoreHostSqlTransaction } from "@rental-os/core-host/mysql";
import { sqltag as sql } from "@prisma/client/runtime/library";
import { z } from "zod";
import { CrmError, CrmIdSchema, CrmSourceSchema } from "./contracts";
import { CrmCustomerSchema, CrmPartySchema, CrmCustomerReceiptSchema,
  type CrmCustomer, type CrmParty, type CrmCustomerQuery } from "./customer-contracts";
import type { CrmCustomerAccess, CrmCustomerExecution, CrmCustomerExecutionRequest,
  CrmCustomerProfileRead, CrmCustomerRepository, CrmStoredCustomerReceipt } from "./customer-ports";

function profilePredicate(userId: string, mode?: CrmCustomerProfileRead) {
  if (mode === "tenant") return sql`TRUE`;
  if (mode !== "shared") return sql`c.owner_id=${userId}`;
  // 公共主体租约持有租户父锁，CRM 授权写入和客户更新也经过同一父锁。
  return sql`(c.owner_id=${userId} OR (c.archived=FALSE AND EXISTS (
    SELECT 1 FROM crm_customer_shares share
    INNER JOIN platform_member_core_assignments m ON m.tenant_id=share.tenant_id AND m.user_id=share.member_id
      AND m.core_id='crm' AND m.state='assigned' AND m.revision=share.assignment_revision
    WHERE share.tenant_id=c.tenant_id AND share.customer_id=c.id AND share.owner_id=c.owner_id
      AND share.member_id=${userId} AND share.enabled=TRUE
  )))`;
}

const json = (value: unknown): unknown => typeof value === "string" ? JSON.parse(value) : value;
export interface CrmCustomerMysqlAuthority<Tx extends CoreHostSqlTransaction> {
  authorize(tx: Tx, request: CrmCustomerExecutionRequest): Promise<CrmCustomerAccess & { revalidate(): Promise<void> }>;
  audit(tx: Tx, receipt: CrmStoredCustomerReceipt): Promise<void>;
}
export class MysqlCrmCustomerRepository<Tx extends CoreHostSqlTransaction> implements CrmCustomerRepository {
  constructor(readonly tx: Tx, readonly tenantId: string, private readonly audit: (receipt: CrmStoredCustomerReceipt) => Promise<void>) {
    CrmIdSchema.parse(tenantId);
  }
  async list(query: CrmCustomerQuery, ownerId: string, profileRead?: CrmCustomerProfileRead) {
    const search = query.search ?? "", kind = query.kind ?? null, lifecycle = query.lifecycle ?? null;
    const authorized = profilePredicate(ownerId, profileRead);
    const criteria = sql`FROM crm_customers c WHERE c.tenant_id=${this.tenantId} AND ${authorized} AND c.archived=FALSE
        AND (${kind} IS NULL OR kind=${kind}) AND (${lifecycle} IS NULL OR lifecycle=${lifecycle})
        AND (${search}='' OR LOCATE(${search},name)>0)`;
    const rows = await this.tx.$queryRaw<Array<{ value: unknown; ownerId: string }>>(sql`SELECT value,owner_id AS ownerId
      ${criteria} ORDER BY id LIMIT ${query.limit} OFFSET ${query.offset}`);
    const counts = await this.tx.$queryRaw<Array<{ count: bigint | number }>>(sql`SELECT COUNT(*) AS count ${criteria}`);
    return { rows: rows.map(row => this.customerValue(row.value, profileRead ? row.ownerId : ownerId)), total: Number(counts[0].count) };
  }
  async visibleCustomer(id: string, userId: string, profileRead: CrmCustomerProfileRead) {
    const rows = await this.tx.$queryRaw<Array<{ value: unknown; ownerId: string }>>(sql`SELECT value,owner_id AS ownerId FROM crm_customers c
      WHERE c.tenant_id=${this.tenantId} AND c.id=${id} AND ${profilePredicate(userId, profileRead)} FOR UPDATE`);
    return rows[0] ? this.customerValue(rows[0].value, rows[0].ownerId) : undefined;
  }
  async customer(id: string, ownerId: string): Promise<CrmCustomer | undefined> {
    const rows = await this.tx.$queryRaw<Array<{ value: unknown }>>`SELECT value FROM crm_customers
      WHERE tenant_id=${this.tenantId} AND id=${id} AND owner_id=${ownerId} FOR UPDATE`;
    return rows[0] ? this.customerValue(rows[0].value, ownerId) : undefined;
  }
  async sourceChoices() {
    const rows = await this.tx.$queryRaw<Array<{ sources: unknown }>>`SELECT sources FROM crm_settings WHERE tenant_id=${this.tenantId}`;
    if (!rows[0]) throw new CrmError("not_initialized", "CRM 尚未完成配置");
    return z.array(CrmSourceSchema).min(1).max(100).parse(json(rows[0].sources)).filter(source => source.active)
      .map(({ id, name }) => ({ id, name }));
  }
  async sourceActive(id: string) { return (await this.sourceChoices()).some(source => source.id === id); }
  async create(party: CrmParty, customer: CrmCustomer) {
    const identity = CrmPartySchema.parse(party), value = this.customerValue(customer, customer.ownerId);
    if (identity.tenantId !== this.tenantId || identity.id !== value.partyId || identity.kind !== value.kind)
      throw new CrmError("denied", "客户与主体不属于同一租户及类型");
    await this.tx.$executeRaw`INSERT INTO crm_parties (tenant_id,id,kind,value)
      VALUES (${this.tenantId},${identity.id},${identity.kind},${JSON.stringify(identity)})`;
    await this.tx.$executeRaw`INSERT INTO crm_customers (tenant_id,id,party_id,owner_id,kind,name,lifecycle,archived,revision,value)
      VALUES (${this.tenantId},${value.id},${value.partyId},${value.ownerId},${value.kind},${value.name},${value.lifecycle},
        ${value.archived},${value.revision},${JSON.stringify(value)})`;
  }
  async update(customer: CrmCustomer, expectedRevision: number) {
    const value = this.customerValue(customer, customer.ownerId);
    const changed = await this.tx.$executeRaw`UPDATE crm_customers SET name=${value.name},lifecycle=${value.lifecycle},
      revision=${value.revision},value=${JSON.stringify(value)} WHERE tenant_id=${this.tenantId} AND id=${value.id}
        AND owner_id=${value.ownerId} AND revision=${expectedRevision} AND archived=FALSE`;
    if (changed !== 1) throw new CrmError("revision_conflict", "客户归属或资料已经变化");
  }
  async receipt(operationId: string): Promise<CrmStoredCustomerReceipt | undefined> {
    const rows = await this.tx.$queryRaw<Array<{ actorId: string; fingerprint: string; result: unknown }>>`
      SELECT actor_id AS actorId,fingerprint,result FROM crm_customer_operations
      WHERE tenant_id=${this.tenantId} AND operation_id=${operationId}`;
    if (!rows[0]) return;
    return { ...CrmCustomerReceiptSchema.parse(json(rows[0].result)), tenantId: this.tenantId,
      actorId: rows[0].actorId, fingerprint: rows[0].fingerprint };
  }
  async saveReceipt(receipt: CrmStoredCustomerReceipt) {
    if (receipt.tenantId !== this.tenantId) throw new CrmError("denied", "客户原操作不属于当前租户");
    const result = CrmCustomerReceiptSchema.parse({ operationId: receipt.operationId, action: receipt.action,
      customerId: receipt.customerId, revision: receipt.revision });
    await this.tx.$executeRaw`INSERT INTO crm_customer_operations (tenant_id,operation_id,actor_id,fingerprint,result)
      VALUES (${this.tenantId},${receipt.operationId},${receipt.actorId},${receipt.fingerprint},${JSON.stringify(result)})`;
    await this.audit(receipt);
  }
  private customerValue(input: unknown, ownerId: string): CrmCustomer {
    const value = CrmCustomerSchema.parse(json(input));
    if (value.tenantId !== this.tenantId || value.ownerId !== ownerId) throw new CrmError("denied", "客户当前归属不匹配");
    return value;
  }
}
export function createMysqlCrmCustomerExecution<Tx extends CoreHostSqlTransaction>(database: CoreHostSqlClient<Tx>,
  authority: CrmCustomerMysqlAuthority<Tx>): CrmCustomerExecution {
  return { run(request, work) { return database.$transaction(async tx => {
    const access = await authority.authorize(tx, request);
    if (access.tenantId !== request.principal.tenantId || access.userId !== request.principal.subjectId)
      throw new CrmError("denied", "客户事务主体不一致");
    const result = await work(new MysqlCrmCustomerRepository(tx, access.tenantId, receipt => authority.audit(tx, receipt)), access);
    await access.revalidate();
    return result;
  }, { isolationLevel: "ReadCommitted" }); } };
}
