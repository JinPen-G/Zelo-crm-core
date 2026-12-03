/** 商机当前状态、阶段轨迹和原操作同事务，读取绑定同一客户与负责人。 */
import { empty, join, sqltag as sql } from "@prisma/client/runtime/library";
import type { CoreHostSqlClient } from "@rental-os/core-host/mysql";
import type { PlatformCoreBusinessAudit, PlatformCoreTransaction } from "@rental-os/platform-core-host";
import { CRM_CORE_ID, CrmError, CrmIdSchema, CrmRevisionSchema } from "./contracts";
import type { CrmCustomerAccess, CrmCustomerExecutionRequest } from "./customer-ports";
import { CrmCustomerNameSchema, type CrmCustomer } from "./customer-contracts";
import { CrmContactSchema } from "./contact-contracts";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { readCrmFrozenAttachment, type CrmFileAssetReader } from "./attachment-runtime";
import { CrmContactPointSchema } from "./contact-point-contracts";
import { MysqlCrmOpportunityTasks } from "./opportunity-task-mysql";
import { crmOpportunityCustomerPredicate, lockCrmOpportunityCustomer, readCrmOpportunityCustomerProjection,
  type CrmOpportunityCustomerProjection } from "./opportunity-customer-access";
import { createMysqlCrmRepository } from "./mysql";
import { CrmOpportunityRecordSchema, CrmOpportunityStageEventSchema, CrmOpportunityReceiptSchema, CrmOpportunityCloseRecordSchema,
  CrmOpportunityStakeholderSchema, type CrmOpportunityStakeholder,
  type CrmOpportunityRecord, type CrmOpportunityStageEvent, type CrmOpportunityCloseRecord } from "./opportunity-contracts";
import type { CrmOpportunityExecution, CrmOpportunityFieldAccess, CrmOpportunityUnit, CrmStoredOpportunityReceipt } from "./opportunity-service";

type ValueRow = { id: string; revision: number | bigint; pipelineVersion: number | bigint; value: unknown };
const json = (value: unknown) => typeof value === "string" ? JSON.parse(value) : value;
function decodeOpportunity(row: ValueRow, ownerId: string, customerId: string) {
  const value = CrmOpportunityRecordSchema.parse(json(row.value));
  if (value.customerId !== customerId || value.ownerId !== ownerId)
    throw new CrmError("denied", "商机与当前客户或负责人不符");
  if ((value.status === "open") !== (value.currentCloseId === undefined)
    || value.id !== row.id || value.revision !== Number(row.revision) || value.pipelineVersion !== Number(row.pipelineVersion))
    throw new CrmError("state_conflict", "商机当前状态不一致");
  return value;
}
const stakeholderKey = (contactId: string | null) => contactId === null ? "customer" : `contact:${contactId}`;

class MysqlOpportunityUnit implements CrmOpportunityUnit {
  private projection?: CrmOpportunityCustomerProjection;
  constructor(private readonly tx: PlatformCoreTransaction, private readonly tenantId: string, private readonly customer: CrmCustomer,
    private readonly ownerId: string, readonly fields: CrmOpportunityFieldAccess,
    private readonly audit: (receipt: CrmStoredOpportunityReceipt) => Promise<void>) {}

  private get customerId() { return this.customer.id; }
  get canCreate() { return this.customer.ownerId === this.ownerId; }
  get relationshipScope(): "customer" | "opportunity" { return this.canCreate ? "customer" : "opportunity"; }

  private settingsStore() {
    return createMysqlCrmRepository(this.tx, this.tenantId, async () => { throw Error("Opportunity cannot write settings"); });
  }
  async configuration() {
    const settings = await this.settingsStore().settings();
    if (!settings) throw new CrmError("not_initialized", "CRM 尚未完成首次设置");
    return { pipeline: await this.pipeline(settings.pipelineVersion), defaultCurrency: settings.defaultCurrency, timeZone: settings.timeZone };
  }
  async pipeline(version: number) {
    const value = await this.settingsStore().pipeline(version);
    if (!value) throw new CrmError("not_initialized", "商机使用的销售流程版本不可用");
    return value;
  }
  private validate(value: CrmOpportunityRecord) {
    if (value.customerId !== this.customerId || value.ownerId !== this.ownerId)
      throw new CrmError("denied", "商机与当前客户或负责人不符");
    if ((value.status === "open") !== (value.currentCloseId === undefined))
      throw new CrmError("state_conflict", "商机状态与当前关闭结果不一致");
  }
  private decode(row: ValueRow) {
    return decodeOpportunity(row, this.ownerId, this.customerId);
  }
  async read(id: string) {
    const rows = await this.tx.$queryRaw<ValueRow[]>`
      SELECT id,revision,pipeline_version AS pipelineVersion,value FROM crm_opportunities
      WHERE tenant_id=${this.tenantId} AND customer_id=${this.customerId} AND owner_id=${this.ownerId}
      AND id=${id} FOR UPDATE`;
    if (!rows[0]) return;
    this.projection = await readCrmOpportunityCustomerProjection(this.tx, this.tenantId, this.ownerId, this.customer, id);
    return this.decode(rows[0]);
  }
  async list(after: string | undefined, limit: number) {
    const rows = await this.tx.$queryRaw<ValueRow[]>(sql`
      SELECT o.id,o.revision,o.pipeline_version AS pipelineVersion,o.value FROM crm_opportunities o
      JOIN crm_customers c ON c.tenant_id=o.tenant_id AND c.id=o.customer_id
      WHERE o.tenant_id=${this.tenantId} AND o.customer_id=${this.customerId} AND o.owner_id=${this.ownerId}
      AND ${crmOpportunityCustomerPredicate(this.ownerId, this.customer.ownerId !== this.ownerId)}
      ${after !== undefined ? sql`AND o.id>${after}` : empty} ORDER BY o.id LIMIT ${limit}`);
    return rows.map(row => this.decode(row));
  }
  async timeline(id: string, before: number | undefined, limit: number) {
    const rows = await this.tx.$queryRaw<Array<{ revision: number | bigint; value: unknown }>>(sql`
      SELECT revision,value FROM crm_opportunity_stage_events WHERE tenant_id=${this.tenantId} AND opportunity_id=${id}
      ${before !== undefined ? sql`AND revision<${before}` : empty} ORDER BY revision DESC LIMIT ${limit}`);
    return rows.map(row => {
      const event = CrmOpportunityStageEventSchema.parse(json(row.value));
      if (event.revision !== Number(row.revision)) throw new CrmError("state_conflict", "商机阶段历史修订不一致");
      return event;
    });
  }
  async insert(record: CrmOpportunityRecord) {
    if (this.customer.ownerId !== this.ownerId) throw new CrmError("denied", "商机投影不允许为他人客户新建商机");
    const value = CrmOpportunityRecordSchema.parse(record);
    this.validate(value);
    const written = await this.tx.$executeRaw`INSERT INTO crm_opportunities (tenant_id,id,customer_id,owner_id,pipeline_version,revision,value)
      VALUES (${this.tenantId},${value.id},${value.customerId},${value.ownerId},${value.pipelineVersion},${value.revision},${JSON.stringify(value)})`;
    if (written !== 1) throw new CrmError("state_conflict", "未能保存商机");
  }
  async update(record: CrmOpportunityRecord, expectedRevision: number, oldPipelineVersion = record.pipelineVersion) {
    const value = CrmOpportunityRecordSchema.parse(record);
    this.validate(value);
    if (value.revision !== expectedRevision + 1) throw new CrmError("revision_conflict", "商机修订无效");
    const changed = await this.tx.$executeRaw`UPDATE crm_opportunities SET revision=${value.revision},pipeline_version=${value.pipelineVersion},value=${JSON.stringify(value)}
      WHERE tenant_id=${this.tenantId} AND customer_id=${value.customerId} AND owner_id=${value.ownerId} AND id=${value.id}
      AND pipeline_version=${oldPipelineVersion} AND revision=${expectedRevision}`;
    if (changed !== 1) throw new CrmError("revision_conflict", "商机当前状态或修订已变化");
  }
  async append(id: string, event: CrmOpportunityStageEvent) {
    const value = CrmOpportunityStageEventSchema.parse(event);
    const inserted = await this.tx.$executeRaw`INSERT INTO crm_opportunity_stage_events (tenant_id,opportunity_id,revision,value)
      VALUES (${this.tenantId},${id},${value.revision},${JSON.stringify(value)})`;
    if (inserted !== 1) throw new CrmError("state_conflict", "未能保存商机阶段历史");
  }
  async saveClose(input: CrmOpportunityCloseRecord) {
    const value = CrmOpportunityCloseRecordSchema.parse(input);
    if (value.customerId !== this.customerId || value.ownerId !== this.ownerId || value.actorId !== this.ownerId)
      throw new CrmError("denied", "关闭快照与当前商机归属不一致");
    const inserted = await this.tx.$executeRaw`INSERT INTO crm_opportunity_close_results (tenant_id,opportunity_id,id,revision,value)
      VALUES (${this.tenantId},${value.opportunityId},${value.id},${value.revision},${JSON.stringify(value)})`;
    if (inserted !== 1) throw new CrmError("state_conflict", "未能保存商机关闭快照");
  }
  private closeValue(opportunityId: string, row: { id: string; revision: number | bigint; value: unknown }) {
    const value = CrmOpportunityCloseRecordSchema.parse(json(row.value));
    if (value.id !== row.id || value.revision !== Number(row.revision) || value.opportunityId !== opportunityId || value.customerId !== this.customerId)
      throw new CrmError("state_conflict", "商机关闭快照与原记录不一致");
    return value;
  }
  async readClose(opportunityId: string, closeId: string) {
    const rows = await this.tx.$queryRaw<Array<{ id: string; revision: number | bigint; value: unknown }>>`
      SELECT id,revision,value FROM crm_opportunity_close_results
      WHERE tenant_id=${this.tenantId} AND opportunity_id=${opportunityId} AND id=${closeId}`;
    return rows[0] ? this.closeValue(opportunityId, rows[0]) : undefined;
  }
  async closeHistory(opportunityId: string, before: number | undefined, limit: number) {
    const rows = await this.tx.$queryRaw<Array<{ id: string; revision: number | bigint; value: unknown }>>(sql`
      SELECT id,revision,value FROM crm_opportunity_close_results WHERE tenant_id=${this.tenantId} AND opportunity_id=${opportunityId}
      ${before !== undefined ? sql`AND revision<${before}` : empty} ORDER BY revision DESC LIMIT ${limit}`);
    return rows.map(row => this.closeValue(opportunityId, row));
  }
  async stakeholders(id: string) {
    this.projection = await readCrmOpportunityCustomerProjection(this.tx, this.tenantId, this.ownerId, this.customer, id);
    const rows = await this.tx.$queryRaw<Array<{ relationKey: string; value: unknown }>>`
      SELECT relation_key AS relationKey,value FROM crm_opportunity_stakeholders
      WHERE tenant_id=${this.tenantId} AND opportunity_id=${id} ORDER BY relation_key LIMIT 51`;
    if (rows.length > 50) throw new CrmError("state_conflict", "采购参与人数据超出可读取范围");
    return rows.map(row => {
      const entry = CrmOpportunityStakeholderSchema.parse(json(row.value));
      if (row.relationKey !== stakeholderKey(entry.contactId)) throw new CrmError("state_conflict", "商机参与人关系不一致");
      return entry;
    }).filter(entry => !this.projection || (entry.contactId === null ? this.projection.personal : this.projection.contacts.some(row => row.id === entry.contactId)))
      .map(entry => this.projection ? { ...entry, pointIds: entry.pointIds.filter(id => this.projection!.points.some(row => row.id === id && row.contactId === entry.contactId)) } : entry);
  }
  async stakeholderReferences(entries: CrmOpportunityStakeholder[]) {
    const contactIds = [...new Set(entries.flatMap(entry => entry.contactId === null ? [] : [entry.contactId]))];
    const pointIds = [...new Set(entries.flatMap(entry => entry.pointIds))];
    if (this.projection && (entries.some(entry => entry.contactId === null && !this.projection!.personal)
      || contactIds.some(id => !this.projection!.contacts.some(row => row.id === id))
      || pointIds.some(id => !this.projection!.points.some(row => row.id === id))))
      throw new CrmError("denied", "此商机仅可使用已授权的业务联系人和指定联系点");
    // 原客户行已锁住，联系人变更和联系点停用沿同一把客户锁。
    const contacts = contactIds.length ? await this.tx.$queryRaw<Array<{ id: string; active: boolean | number | bigint; value: unknown }>>(sql`
      SELECT id,active,value FROM crm_contact_relations WHERE tenant_id=${this.tenantId} AND customer_id=${this.customerId}
      AND id IN (${join(contactIds)})`) : [];
    const points = pointIds.length ? await this.tx.$queryRaw<Array<{ id: string; contactId: string | null; active: boolean | number | bigint; value: unknown }>>(sql`
      SELECT id,contact_id AS contactId,active,value FROM crm_contact_points WHERE tenant_id=${this.tenantId} AND customer_id=${this.customerId}
      AND id IN (${join(pointIds)})`) : [];
    return { customer: this.customer, contacts: new Map(contacts.flatMap(row => {
      const value = CrmContactSchema.parse(json(row.value));
      if (value.id !== row.id || value.customerId !== this.customerId || Boolean(row.active) !== !value.endedAt)
        throw new CrmError("state_conflict", "联系人关系不一致");
      return this.projection && !this.projection.contacts.some(entry => entry.id === row.id && entry.revision === value.revision) ? [] : [[row.id, value] as const];
    })), points: new Map(points.flatMap(row => {
      const value = CrmContactPointSchema.parse(json(row.value));
      if (value.id !== row.id || value.customerId !== this.customerId || (value.contactId ?? null) !== row.contactId
        || Boolean(row.active) !== !value.retiredAt) throw new CrmError("state_conflict", "联系点关系不一致");
      return this.projection && !this.projection.points.some(entry => entry.id === row.id && entry.revision === value.revision) ? [] : [[row.id, value] as const];
    })) };
  }
  async saveStakeholder(id: string, input: CrmOpportunityStakeholder) {
    const value = CrmOpportunityStakeholderSchema.parse(input), encoded = JSON.stringify(value);
    await this.tx.$executeRaw`INSERT INTO crm_opportunity_stakeholders (tenant_id,opportunity_id,relation_key,value)
      VALUES (${this.tenantId},${id},${stakeholderKey(value.contactId)},${encoded}) ON DUPLICATE KEY UPDATE value=${encoded}`;
  }
  async removeStakeholder(id: string, contactId: string | null) {
    const changed = await this.tx.$executeRaw`DELETE FROM crm_opportunity_stakeholders
      WHERE tenant_id=${this.tenantId} AND opportunity_id=${id} AND relation_key=${stakeholderKey(contactId)}`;
    if (changed !== 1) throw new CrmError("not_found", "当前商机没有该参与人");
  }
  async saveMigrationPreview(id: string, fingerprint: string) {
    // 商机行已锁定；重复预览在相同内容下允许写入相同值。
    await this.tx.$executeRaw`UPDATE crm_opportunities SET migration_preview_fingerprint=${fingerprint}
      WHERE tenant_id=${this.tenantId} AND customer_id=${this.customerId} AND owner_id=${this.ownerId} AND id=${id}`;
  }
  async consumeMigrationPreview(id: string, fingerprint: string) {
    return await this.tx.$executeRaw`UPDATE crm_opportunities SET migration_preview_fingerprint=NULL
      WHERE tenant_id=${this.tenantId} AND customer_id=${this.customerId} AND owner_id=${this.ownerId} AND id=${id}
      AND migration_preview_fingerprint=${fingerprint}` === 1;
  }
  async original(operationId: string) {
    const rows = await this.tx.$queryRaw<Array<{ opportunityId: string; actorId: string; fingerprint: string; result: unknown }>>`
      SELECT opportunity_id AS opportunityId,actor_id AS actorId,fingerprint,result FROM crm_opportunity_operations
      WHERE tenant_id=${this.tenantId} AND operation_id=${operationId}`;
    if (!rows[0]) return;
    const { opportunityId, actorId, fingerprint, result } = rows[0], receipt = CrmOpportunityReceiptSchema.parse(json(result));
    if (receipt.operationId !== operationId || receipt.opportunityId !== opportunityId)
      throw new CrmError("state_conflict", "商机原操作结果不一致");
    return { actorId, fingerprint, receipt };
  }
  async saveOriginal(original: CrmStoredOpportunityReceipt) {
    const { actorId, fingerprint } = original, receipt = CrmOpportunityReceiptSchema.parse(original.receipt);
    if (receipt.customerId !== this.customerId || actorId !== this.ownerId) throw new CrmError("denied", "商机原操作归属不一致");
    const written = await this.tx.$executeRaw`INSERT INTO crm_opportunity_operations (tenant_id,operation_id,opportunity_id,actor_id,fingerprint,result)
      VALUES (${this.tenantId},${receipt.operationId},${receipt.opportunityId},${actorId},${fingerprint},${JSON.stringify(receipt)})`;
    if (written !== 1) throw new CrmError("state_conflict", "未能保存商机原操作");
    await this.audit({ actorId, fingerprint, receipt, auditTask: original.auditTask });
  }
}

export async function lockCrmOpportunityParent<Tx extends PlatformCoreTransaction>(
  tx: Tx, tenantId: string, ownerId: string, opportunityId: string, mutation: boolean, projectionAvailable = false
) {
  const parents = await tx.$queryRaw<Array<{ customerId: string }>>`SELECT customer_id AS customerId
    FROM crm_opportunities WHERE tenant_id=${tenantId} AND owner_id=${ownerId} AND id=${opportunityId}`;
  if (!parents[0]) throw new CrmError("not_found", "商机不可访问");
  const customerId = CrmIdSchema.parse(parents[0].customerId);
  // 客户和商机的锁顺序与关闭命令一致，避免与冻结依据或转交相互越权。
  const customer = await lockCrmOpportunityCustomer(tx, tenantId, ownerId, customerId, projectionAvailable);
  if (!customer || customer.id !== customerId || (mutation && customer.archived))
    throw new CrmError("not_found", "客户不可访问或当前状态不允许此操作");
  const rows = await tx.$queryRaw<ValueRow[]>`SELECT id,revision,pipeline_version AS pipelineVersion,value FROM crm_opportunities
    WHERE tenant_id=${tenantId} AND customer_id=${customerId} AND owner_id=${ownerId} AND id=${opportunityId} FOR UPDATE`;
  if (!rows[0] || decodeOpportunity(rows[0], ownerId, customerId).id !== opportunityId)
    throw new CrmError("not_found", "商机不可访问");
  await readCrmOpportunityCustomerProjection(tx, tenantId, ownerId, customer, opportunityId);
  return customer;
}

export function createMysqlCrmOpportunityExecution<Tx extends PlatformCoreTransaction>(input: {
  database: CoreHostSqlClient<Tx>; audit: PlatformCoreBusinessAudit<Tx>;
  attachmentAssets?: (tx: Tx) => CrmFileAssetReader;
  authorize(tx: Tx, request: CrmCustomerExecutionRequest): Promise<CrmCustomerAccess & { revalidate(): Promise<void> }>;
}): CrmOpportunityExecution {
  const authorize = async (tx: Tx, request: CrmCustomerExecutionRequest) => {
    const lease = await input.authorize(tx, request);
    if (lease.tenantId !== request.principal.tenantId || lease.userId !== request.principal.subjectId || !lease.opportunityFields)
      throw new CrmError("denied", "商机事务主体或字段范围不一致");
    return { lease, fields: lease.opportunityFields };
  };
  return { board: (request, work) => input.database.$transaction(async tx => {
    const { lease, fields } = await authorize(tx, request);
    const store = createMysqlCrmRepository(tx, lease.tenantId, async () => { throw Error("Board cannot write settings"); });
    const ownOpen = sql`FROM crm_opportunities o INNER JOIN crm_customers c
      ON c.tenant_id=o.tenant_id AND c.id=o.customer_id
      WHERE o.tenant_id=${lease.tenantId} AND o.owner_id=${lease.userId} AND c.archived=FALSE
      AND ${crmOpportunityCustomerPredicate(lease.userId, lease.opportunityProjections === true)}
      AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(o.value,'$.status')),'open')='open'`;
    const result = await work({
      fields, pipeline: version => store.pipeline(version),
      currentVersion: async () => {
        const settings = await store.settings();
        if (!settings) throw new CrmError("not_initialized", "CRM 尚未完成首次设置");
        return settings.pipelineVersion;
      },
      versions: async (before, limit) => {
        const rows = await tx.$queryRaw<Array<{ version: number | bigint }>>(sql`SELECT DISTINCT o.pipeline_version AS version
          ${ownOpen} ${before === undefined ? empty : sql`AND o.pipeline_version<${before}`}
          ORDER BY o.pipeline_version DESC LIMIT ${limit}`);
        return rows.map(row => CrmRevisionSchema.parse(Number(row.version)));
      },
      openRows: async (version, after, limit) => {
        const rows = await tx.$queryRaw<Array<ValueRow & { customerId: string; customerName: string }>>(sql`
          SELECT o.id,o.revision,o.pipeline_version AS pipelineVersion,o.value,o.customer_id AS customerId,c.name AS customerName
          ${ownOpen} AND o.pipeline_version=${version} ${after === undefined ? empty : sql`AND o.id>${after}`} ORDER BY o.id LIMIT ${limit} FOR SHARE`);
        return rows.map(row => {
          const opportunity = decodeOpportunity(row, lease.userId, row.customerId);
          if (opportunity.status !== "open") throw new CrmError("state_conflict", "看板商机状态不一致");
          return { customerName: CrmCustomerNameSchema.parse(row.customerName), opportunity };
        });
      }
    });
    await lease.revalidate();
    return result;
  }, { isolationLevel: "ReadCommitted" }),
  run: (request, customerId, work) => input.database.$transaction(async tx => {
    const { lease, fields } = await authorize(tx, request);
    // 与发布事务使用同一配置行锁，提交期间当前流程版本不能变化。
    if (request.opportunityLifecycle === "migrate") {
      await createMysqlCrmRepository(tx, lease.tenantId, async () => { throw Error("Opportunity cannot write settings"); }).lockSettings();
    }
    const customer = await lockCrmOpportunityCustomer(tx, lease.tenantId, lease.userId, customerId, lease.opportunityProjections === true);
    if (!customer || customer.id !== customerId)
      throw new CrmError("not_found", "客户不在当前可操作的商机范围");
    if (customer.archived && (request.mutation || request.opportunityLifecycle === "migration-preview")) throw new CrmError("state_conflict", "已归档客户不能修改商机");
    if (customer.ownerId !== lease.userId && request.action === "create" && request.opportunityLifecycle !== "task-create")
      throw new CrmError("denied", "此范围只允许维护保留的商机，不能新建客户商机");
    const unit = new MysqlOpportunityUnit(tx, lease.tenantId, customer, lease.userId, fields,
      ({ actorId, receipt, fingerprint, auditTask }) => input.audit.recordCoreBusinessReceipt(tx, {
        tenantId: lease.tenantId, userId: actorId, coreId: CRM_CORE_ID, targetType: auditTask ? "crm-task" : "crm-opportunity", targetId: auditTask?.id ?? receipt.opportunityId,
        operationId: receipt.operationId, revision: auditTask?.revision ?? receipt.revision, fingerprint, state: receipt.action
      }));
    const attachmentAssets = input.attachmentAssets;
    const retainCloseFiles = attachmentAssets && request.opportunityLifecycle === "close-with-files"
      ? async (principal: CorePrincipal, opportunityId: string, closeId: string, fileIds: string[]) => {
        const assets = attachmentAssets(tx);
        for (const fileId of [...fileIds].sort()) {
          const { row } = await readCrmFrozenAttachment(tx, assets, principal, { objectType: "opportunity", objectId: opportunityId }, fileId);
          const changed = await tx.$executeRaw`INSERT INTO crm_opportunity_close_files (tenant_id,opportunity_id,close_id,file_asset_id,content_hash)
            VALUES (${lease.tenantId},${opportunityId},${closeId},${fileId},${row.contentHash})`;
          if (changed !== 1) throw new CrmError("state_conflict", "成交附件依据未保存");
        }
      }
      : undefined;
    const tasks = new MysqlCrmOpportunityTasks(tx, lease.tenantId, customerId, lease.userId);
    const result = await work(Object.assign(unit, { retainCloseFiles, tasks }));
    await lease.revalidate();
    return result;
  }, { isolationLevel: "ReadCommitted" }) };
}
