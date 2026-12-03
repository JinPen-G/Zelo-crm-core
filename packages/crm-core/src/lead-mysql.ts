/** 线索行锁、修订、原收据与审计同事务。列表/总数同谓词，公海不返回完整线索与联系资料。 */
import { empty, sqltag as sql } from "@prisma/client/runtime/library";
import type { CoreHostSqlClient } from "@rental-os/core-host/mysql";
import type { PlatformCoreAccess, PlatformCoreBusinessAudit, PlatformCoreTransaction, PlatformCoreUsers } from "@rental-os/platform-core-host";
import type { AutomationIdentityReader } from "@rental-os/platform-server/automation";
import { hasEffectivePermission } from "@rental-os/platform-server/permission-match";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { CRM_CORE_ID, CrmError, CrmMemberIdSchema } from "./contracts";
import { MysqlCrmRepository } from "./mysql";
import { CrmLeadPoolEntrySchema, CrmLeadReceiptSchema, CrmLeadSchema, CrmLeadVersionSchema,
  type CrmLead, type CrmLeadQuery, type CrmLeadPoolQuery } from "./lead-contracts";
import { lockCrmServiceMember } from "./collaboration-services";
import { createMysqlCrmLeadContactPointUnit } from "./lead-contact-point-mysql";
import type { CrmLeadAccess, CrmLeadExecution, CrmLeadRequest, CrmLeadUnit } from "./lead-ports";
import type { CrmLeadConversionParticipant } from "./lead-conversion-service";
import { createMysqlCrmLeadTaskUnit } from "./lead-task-mysql";

const json = (value: unknown) => typeof value === "string" ? JSON.parse(value) : value;
type Row = { id: string; ownerId: string | null; state: string; archived: boolean | number | bigint;
  revision: number | bigint; name: string; kind: string; sourceId: string; demand: string;
  createdAt: Date; updatedAt: Date; value: unknown };
const columns = sql`id,owner_id AS ownerId,state,archived,revision,name,kind,source_id AS sourceId,demand,
  created_at AS createdAt,updated_at AS updatedAt,value`;
function decode(row: Row, tenantId: string) {
  const lead = CrmLeadSchema.parse(json(row.value));
  if (lead.tenantId !== tenantId || lead.id !== row.id || lead.ownerId !== row.ownerId || lead.state !== row.state
    || lead.archived !== Boolean(row.archived) || lead.revision !== Number(row.revision) || lead.name !== row.name
    || lead.kind !== row.kind || lead.sourceId !== row.sourceId || lead.demand !== row.demand
    || lead.createdAt !== row.createdAt.toISOString() || lead.updatedAt !== row.updatedAt.toISOString()
    || (lead.state === "invalid") !== Boolean(lead.invalidReason) || (lead.state === "converted") !== Boolean(lead.conversionId)
    || lead.state === "following" && (!lead.ownerId || !lead.engagement && !lead.contactPath))
    throw new CrmError("state_conflict", "线索持久化状态或主关联不一致");
  return lead;
}

/** 与线索写入保持相同配置→线索锁顺序；活动和附件只读取当前本人主关联。 */
export async function lockCrmLeadParent<Tx extends PlatformCoreTransaction>(tx: Tx, tenantId: string, userId: string,
  leadId: string, mutation: boolean, includeArchived = true) {
  await new MysqlCrmRepository(tx, tenantId, async () => { throw Error("Lead parent read cannot write settings"); }).lockSettings();
  const [row] = await tx.$queryRaw<Row[]>(sql`SELECT ${columns} FROM crm_leads
    WHERE tenant_id=${tenantId} AND id=${leadId} AND owner_id=${userId} FOR UPDATE`);
  const lead = row ? decode(row, tenantId) : undefined;
  if (!lead || lead.archived && (mutation || !includeArchived) || mutation && !["new", "following"].includes(lead.state))
    throw new CrmError("not_found", "当前线索主关联不可访问或不接受新的销售记录");
  return lead;
}

export function createMysqlCrmLeadExecution<Tx extends PlatformCoreTransaction>(input: {
  database: CoreHostSqlClient<Tx>; users: PlatformCoreUsers<Tx> & AutomationIdentityReader<Tx>;
  access: PlatformCoreAccess<Tx>; audit: PlatformCoreBusinessAudit<Tx>;
  authorize(tx: Tx, request: CrmLeadRequest): Promise<CrmLeadAccess & { revalidate(): Promise<void> }>;
  conversion?(tx: Tx, request: CrmLeadRequest, access: CrmLeadAccess): CrmLeadConversionParticipant;
}): CrmLeadExecution {
  return { run: (request, work) => input.database.$transaction(async tx => {
    const access = await input.authorize(tx, request), { tenantId, userId } = access;
    if (tenantId !== request.principal.tenantId || userId !== request.principal.subjectId) throw new CrmError("denied", "线索事务主体不一致");
    // 同租户线索写入共用配置行锁，使列表与总数、来源判断与提交处于同一观察边界。
    const configuration = new MysqlCrmRepository(tx, tenantId, async () => { throw Error("Lead execution cannot write settings"); });
    await configuration.lockSettings();
    const members = new Map<string, { fingerprint: string; receiveTasks: boolean }>();
    const member = async (id: string, receiveTasks = false) => {
      const user = await lockCrmServiceMember(tx, input.users, { tenantId, userId: CrmMemberIdSchema.parse(id) });
      if (!["own", "all"].includes(user.dataScope) || ["read", "update", "follow"].some(action => !hasEffectivePermission(user.permissions, `crm:lead:${action}`)))
        throw new CrmError("denied", "接收人缺少线索读取、维护或跟进权限");
      if (receiveTasks && !["read", "process"].every(action => hasEffectivePermission(user.permissions, `crm:task:${action}`)))
        throw new CrmError("denied", "接收人缺少线索待办读取或处理权限");
      await input.access.requireMember(tx, user, CRM_CORE_ID);
      const [assignment] = await tx.$queryRaw<Array<{ revision: number | bigint }>>`SELECT revision FROM platform_member_core_assignments
        WHERE tenant_id=${tenantId} AND core_id=${CRM_CORE_ID} AND user_id=${id} AND state='assigned' FOR UPDATE`;
      if (!assignment) throw new CrmError("denied", "接收人已失去 CRM 成员分配");
      return requestFingerprint([id, user.isActive, user.mustChangePassword, user.dataScope, [...user.permissions].sort(), String(assignment.revision)]);
    };
    const unit: CrmLeadUnit = {
      conversion: request.conversion ? input.conversion?.(tx, request, access) : undefined,
      tasks(leadId, receiverId) {
        if (!(request.task || request.taskDisposition) || !access.leadTasksAvailable
          || receiverId && (!request.taskDisposition || !members.get(receiverId)?.receiveTasks))
          throw new CrmError("denied", "当前事务未授权线索待办或接收资格");
        return createMysqlCrmLeadTaskUnit(tx, access, leadId, async () => {
          const lead = await unit.read(leadId);
          if (!lead || lead.ownerId !== userId) throw new CrmError("not_found", "待办不在本人线索范围");
          return lead;
        }, input.audit, receiverId);
      },
      hasPendingTasks: access.leadTasksAvailable ? async leadId => {
        const [row] = await tx.$queryRaw<Array<{ count: number | bigint }>>`SELECT COUNT(*) AS count FROM crm_lead_tasks
          WHERE tenant_id=${tenantId} AND lead_id=${leadId} AND state='pending'`;
        if (!row || !Number.isSafeInteger(Number(row.count)) || Number(row.count) < 0) throw new CrmError("state_conflict", "线索待办计数不完整");
        return Number(row.count) > 0;
      } : undefined,
      contactPoints(leadId) {
        if (!request.contactPoint) throw new CrmError("denied", "当前线索事务不允许联系方式操作");
        return createMysqlCrmLeadContactPointUnit(tx, access, leadId, async () => {
          const lead = await unit.read(leadId);
          if (!lead || lead.ownerId !== userId) throw new CrmError("not_found", "线索联系方式不在当前本人范围");
          return lead;
        }, input.audit);
      },
      async qualifyContactPath(leadId, pointId, channel) {
        if (request.action !== "follow" || !request.contactPath || request.contactPath.pointId !== pointId || request.contactPath.channel !== channel)
          throw new CrmError("denied", "当前事务未授权此联系路径核定");
        const points = createMysqlCrmLeadContactPointUnit(tx, access, leadId, async () => {
          const lead = await unit.read(leadId); if (!lead || lead.ownerId !== userId) throw new CrmError("not_found", "联系路径不在本人线索范围"); return lead;
        }, input.audit);
        const lead = await points.lead(); if (lead.archived || !["new", "following"].includes(lead.state)) return;
        const current = await points.read(pointId); if (!current || current.point.retiredAt
          || (current.point.kind === "email") !== (channel === "email")
          || !current.point.preferences.some(p => p.channel === channel && p.purpose === "sales_follow_up" && p.decision === "allowed")
          || await points.hasHold(current, channel, "sales_follow_up")) return;
        return { pointRevision: current.point.revision };
      },
      async options() {
        const settings = await configuration.settings();
        if (!settings) throw new CrmError("not_initialized", "CRM 尚未完成配置");
        return { timeZone: settings.timeZone, sources: settings.sources.filter(source => source.active).map(({ id, name }) => ({ id, name })) };
      },
      async sourceActive(id) { return (await this.options()).sources.some(source => source.id === id); },
      async list(query: CrmLeadQuery) {
        if (query.scope === "tenant" && !access.readTenant) throw new CrmError("denied", "租户线索范围未获授权");
        const criteria = sql`FROM crm_leads WHERE tenant_id=${tenantId}
          ${query.scope === "own" ? sql`AND owner_id=${userId}` : query.ownerId ? sql`AND owner_id=${query.ownerId}` : empty}
          ${query.includeArchived ? empty : sql`AND archived=FALSE`}
          ${query.state ? sql`AND state=${query.state}` : empty} ${query.sourceId ? sql`AND source_id=${query.sourceId}` : empty}
          ${query.search ? sql`AND LOCATE(${query.search},name)>0` : empty}`;
        const rows = await tx.$queryRaw<Row[]>(sql`SELECT ${columns} ${criteria} ORDER BY id LIMIT ${query.limit} OFFSET ${query.offset}`);
        const [count] = await tx.$queryRaw<Array<{ total: number | bigint }>>(sql`SELECT COUNT(*) AS total ${criteria}`);
        if (!count || !Number.isSafeInteger(Number(count.total))) throw new CrmError("state_conflict", "线索计数读取不完整");
        return { rows: rows.map(row => decode(row, tenantId)), total: Number(count.total) };
      },
      async pool(query: CrmLeadPoolQuery) {
        if (!access.readPool) throw new CrmError("denied", "公海摘要读取未获授权");
        const criteria = sql`FROM crm_leads WHERE tenant_id=${tenantId} AND owner_id IS NULL AND state='new' AND archived=FALSE
          ${query.sourceId ? sql`AND source_id=${query.sourceId}` : empty} ${query.search ? sql`AND LOCATE(${query.search},name)>0` : empty}`;
        const rows = await tx.$queryRaw<Array<{ id: string; name: string; kind: string; sourceId: string; summary: string; revision: number | bigint; createdAt: Date }>>(
          sql`SELECT id,name,kind,source_id AS sourceId,LEFT(demand,240) AS summary,revision,created_at AS createdAt
            ${criteria} ORDER BY id LIMIT ${query.limit} OFFSET ${query.offset}`);
        const [count] = await tx.$queryRaw<Array<{ total: number | bigint }>>(sql`SELECT COUNT(*) AS total ${criteria}`);
        if (!count || !Number.isSafeInteger(Number(count.total))) throw new CrmError("state_conflict", "公海计数读取不完整");
        return { rows: rows.map(row => CrmLeadPoolEntrySchema.parse({ ...row, revision: Number(row.revision), createdAt: row.createdAt.toISOString() })), total: Number(count.total) };
      },
      async read(id) {
        const manage = ["assign", "return-pool", "restore"].includes(request.action);
        const scope = request.action === "claim" ? sql`owner_id IS NULL AND state='new' AND archived=FALSE`
          : request.action === "read" && access.readTenant || manage && access.assignTenant ? sql`TRUE` : sql`owner_id=${userId}`;
        const [row] = await tx.$queryRaw<Row[]>(sql`SELECT ${columns} FROM crm_leads WHERE tenant_id=${tenantId} AND id=${id} AND ${scope} FOR UPDATE`);
        return row ? decode(row, tenantId) : undefined;
      },
      async insert(input) {
        const value = CrmLeadSchema.parse(input);
        if (value.tenantId !== tenantId || value.ownerId !== userId || value.state !== "new" || value.revision !== 1 || value.archived)
          throw new CrmError("denied", "线索创建不符合当前本人范围");
        const inserted = await tx.$executeRaw`INSERT INTO crm_leads (tenant_id,id,owner_id,state,archived,revision,name,kind,source_id,demand,created_at,updated_at,value)
          VALUES (${tenantId},${value.id},${value.ownerId},${value.state},${value.archived},${value.revision},${value.name},${value.kind},${value.sourceId},${value.demand},
            ${new Date(value.createdAt)},${new Date(value.updatedAt)},${JSON.stringify(value)})`;
        if (inserted !== 1) throw new CrmError("state_conflict", "线索未保存");
      },
      async update(input, previous) {
        const value = CrmLeadSchema.parse(input);
        if (value.tenantId !== tenantId || value.id !== previous.id || value.revision !== previous.revision + 1
          || value.createdAt !== previous.createdAt || value.createdBy !== previous.createdBy || previous.archived || previous.state === "converted")
          throw new CrmError("state_conflict", "线索变更不符合原对象及修订");
        const changed = await tx.$executeRaw`UPDATE crm_leads SET owner_id=${value.ownerId},state=${value.state},revision=${value.revision},
          name=${value.name},kind=${value.kind},source_id=${value.sourceId},demand=${value.demand},updated_at=${new Date(value.updatedAt)},value=${JSON.stringify(value)}
          WHERE tenant_id=${tenantId} AND id=${value.id} AND owner_id <=> ${previous.ownerId} AND state=${previous.state}
            AND revision=${previous.revision} AND archived=FALSE`;
        if (changed !== 1) throw new CrmError("revision_conflict", "线索已被领取、转交或修改");
      },
      async append(input) {
        const value = CrmLeadVersionSchema.parse(input);
        const written = await tx.$executeRaw`INSERT INTO crm_lead_versions (tenant_id,lead_id,revision,value)
          VALUES (${tenantId},${value.lead.id},${value.lead.revision},${JSON.stringify(value)})`;
        if (written !== 1) throw new CrmError("state_conflict", "线索原版本未保存");
      },
      async history(id, before, limit) {
        const rows = await tx.$queryRaw<Array<{ revision: number | bigint; value: unknown }>>(sql`SELECT revision,value FROM crm_lead_versions
          WHERE tenant_id=${tenantId} AND lead_id=${id} ${before ? sql`AND revision<${before}` : empty} ORDER BY revision DESC LIMIT ${limit}`);
        return rows.map(row => { const version = CrmLeadVersionSchema.parse(json(row.value));
          if (version.lead.id !== id || version.lead.tenantId !== tenantId || version.lead.revision !== Number(row.revision))
            throw new CrmError("state_conflict", "线索历史关联不一致"); return version; });
      },
      async member(id, receiveTasks = false) {
        const required = receiveTasks || members.get(id)?.receiveTasks === true;
        members.set(id, { fingerprint: await member(id, required), receiveTasks: required });
      },
      async candidates(query) {
        let after = query.after ?? "", scanned = 0;
        const found: Array<{ memberId: string; displayName: string }> = [];
        while (scanned < 1000 && found.length <= query.limit) {
          const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT u.id FROM User u
            JOIN platform_member_core_assignments m ON m.tenant_id=u.tenantId AND m.user_id=u.id AND m.core_id=${CRM_CORE_ID} AND m.state='assigned'
            WHERE u.tenantId=${tenantId} AND u.isActive=TRUE AND u.mustChangePassword=FALSE AND u.isSaasAdmin=FALSE
              AND u.id>${after} AND LOCATE(${query.search ?? ""},u.displayName)>0 ORDER BY u.id LIMIT 100`;
          for (const row of rows) {
            scanned++; after = row.id; const user = await input.users.findUserById(row.id, tx);
            if (user && user.id === row.id && user.tenantId === tenantId && user.isActive && !user.isSaasAdmin && !user.mustChangePassword
              && ["own", "all"].includes(user.dataScope) && ["read", "update", "follow"].every(action => hasEffectivePermission(user.permissions, `crm:lead:${action}`)))
              found.push({ memberId: user.id, displayName: user.displayName });
            if (found.length > query.limit) break;
          }
          if (rows.length < 100) break;
        }
        if (scanned >= 1000 && found.length <= query.limit) throw new CrmError("state_conflict", "接收人范围过大，请缩小姓名查询");
        const rows = found.slice(0, query.limit); return { rows, next: found.length > query.limit ? rows.at(-1)?.memberId : undefined };
      },
      async original(operationId) {
        const [row] = await tx.$queryRaw<Array<{ actorId: string; leadId: string; fingerprint: string; result: unknown }>>`
          SELECT actor_id AS actorId,lead_id AS leadId,fingerprint,result FROM crm_lead_operations WHERE tenant_id=${tenantId} AND operation_id=${operationId}`;
        if (!row) return; const receipt = CrmLeadReceiptSchema.parse(json(row.result));
        if (receipt.operationId !== operationId || receipt.leadId !== row.leadId) throw new CrmError("state_conflict", "线索原收据关联不一致");
        return { actorId: CrmMemberIdSchema.parse(row.actorId), fingerprint: row.fingerprint, receipt };
      },
      async save(original) {
        const { actorId, fingerprint, receipt } = original;
        const written = await tx.$executeRaw`INSERT INTO crm_lead_operations (tenant_id,operation_id,lead_id,actor_id,fingerprint,result)
          VALUES (${tenantId},${receipt.operationId},${receipt.leadId},${actorId},${fingerprint},${JSON.stringify(receipt)})`;
        if (written !== 1) throw new CrmError("state_conflict", "线索原收据未保存");
        await input.audit.recordCoreBusinessReceipt(tx, { tenantId, userId: actorId, coreId: CRM_CORE_ID, targetType: "crm-lead",
          targetId: receipt.leadId, operationId: receipt.operationId, revision: receipt.revision, fingerprint, state: receipt.action });
      }
    };
    const result = await work(unit, access);
    for (const [id, value] of members) if (await member(id, value.receiveTasks) !== value.fingerprint)
      throw new CrmError("denied", "线索提交前接收资格已变化");
    await unit.conversion?.revalidate();
    await access.revalidate(); return result;
  }, { isolationLevel: "ReadCommitted", ...(request.conversion ? { timeout: 30_000 } : {}) }) };
}
