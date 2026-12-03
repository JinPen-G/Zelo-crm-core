/** 扫描产生候选键。写入前重新锁原接收人、主关联及待办，不从扫描结果获得执行资格。 */
import { randomUUID } from "node:crypto";
import { empty, sqltag as sql } from "@prisma/client/runtime/library";
import type { CoreHostSqlClient, CoreHostSqlTransaction } from "@rental-os/core-host/mysql";
import type { PlatformCoreTransaction } from "@rental-os/platform-core-host";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { CrmError, CrmTimeZoneSchema } from "./contracts";
import { MysqlCrmRepository } from "./mysql";
import { CrmIdSchema, CrmMemberIdSchema, CrmRevisionSchema } from "./contract-values";
import { CrmCustomerTaskSchema } from "./customer-task-contracts";
import { MysqlCrmCustomerRepository } from "./customer-mysql";
import { lockCrmOpportunityParent } from "./opportunity-mysql";
import { crmOpportunityCustomerPredicate } from "./opportunity-customer-access";
import { MysqlCrmOpportunityTasks } from "./opportunity-task-mysql";
import { lockCrmLeadParent } from "./lead-mysql";
import { MysqlCrmLeadTasks } from "./lead-task-mysql";
import { resolveCrmTaskReminderTime } from "./task-reminder-schedule";
import { CrmTaskReminderQuerySchema, CrmTaskReminderSchema, CrmTaskReminderPageSchema, CrmTaskScheduleContextSchema,
  type CrmTaskReminder } from "./task-reminder-contracts";

export type CrmReminderTaskKind = "customer" | "opportunity" | "lead";
export type CrmReminderTaskKey = { tenantId: string; parentId: string; taskId: string };
type Kind = CrmReminderTaskKind;
type Key = CrmReminderTaskKey;
type Candidate = Key & { recipientId: string; revision: number };
type ScanRow = Omit<Candidate, "revision"> & { revision: bigint | number };
type WriteLease = { opportunityProjections?: boolean; revalidate(): Promise<void> };

export function createMysqlCrmTaskReminderGeneration<Tx extends PlatformCoreTransaction>(input: {
  database: Pick<CoreHostSqlTransaction, "$queryRaw"> & CoreHostSqlClient<Tx>;
  authorize(tx: Tx, actor: { tenantId: string; userId: string }, kind: Kind): Promise<WriteLease | undefined>;
}) {
  return {
    async candidates(kind: Kind, asOf: Date, after?: Key): Promise<Candidate[]> {
      // 只搬运候选编号。所有待办均由原修订判定排期失效，正文在事务内按当前接收人读取。
      const shape = kind === "customer"
        ? { table: sql`crm_customer_tasks`, parent: sql`t.customer_id`, recipient: sql`t.assignee_id` }
        : kind === "lead" ? { table: sql`crm_lead_tasks`, parent: sql`t.lead_id`, recipient: sql`t.assignee_id` }
        : { table: sql`crm_opportunity_tasks`, parent: sql`t.opportunity_id`,
          recipient: sql`JSON_UNQUOTE(JSON_EXTRACT(t.value,'$.assigneeId'))` };
      const scheduleRevision = kind === "lead" ? sql`CAST(JSON_UNQUOTE(JSON_EXTRACT(t.value,'$.scheduleRevision')) AS UNSIGNED)` : sql`t.revision`;
      // 先按秒筛入候选，生成事务再以 UTC 毫秒检查，兼容旧商机的整秒截止时间。
      const rows = await input.database.$queryRaw<ScanRow[]>(sql`
        SELECT t.tenant_id AS tenantId,${shape.parent} AS parentId,t.id AS taskId,
          ${shape.recipient} AS recipientId,t.revision FROM ${shape.table} t
        WHERE t.state='pending' AND LEFT(COALESCE(JSON_UNQUOTE(JSON_EXTRACT(t.value,'$.remindAt')),
          JSON_UNQUOTE(JSON_EXTRACT(t.value,'$.dueAt'))),19)<=${asOf.toISOString().slice(0, 19)}
        AND NOT EXISTS (SELECT 1 FROM crm_task_reminders r WHERE r.tenant_id=t.tenant_id AND r.task_kind=${kind}
          AND r.parent_id=${shape.parent} AND r.task_id=t.id AND r.schedule_revision=${scheduleRevision} AND r.recipient_id=${shape.recipient})
        ${after ? sql`AND (t.tenant_id>${after.tenantId} OR (t.tenant_id=${after.tenantId} AND
          (${shape.parent}>${after.parentId} OR (${shape.parent}=${after.parentId} AND t.id>${after.taskId}))))` : empty}
        ORDER BY t.tenant_id,${shape.parent},t.id LIMIT 25`);
      return rows.map(row => ({ tenantId: CrmIdSchema.parse(row.tenantId), parentId: CrmIdSchema.parse(row.parentId),
        taskId: CrmIdSchema.parse(row.taskId), recipientId: CrmMemberIdSchema.parse(row.recipientId),
        revision: CrmRevisionSchema.parse(Number(row.revision)) }));
    },
    generate(kind: Kind, candidate: Candidate, asOf: Date): Promise<boolean> {
      return input.database.$transaction(async tx => {
        const { tenantId, parentId, taskId, recipientId, revision } = candidate;
        const lease = await input.authorize(tx, { tenantId, userId: recipientId }, kind);
        if (!lease) return false;
        const task = await currentTask(tx, kind, candidate, lease.opportunityProjections === true);
        if (!task || task.state !== "pending" || task.revision !== revision) return false;
        const scheduledAt = new Date(resolveCrmTaskReminderTime(task.dueAt, task.remindAt));
        // 转化只保留原待办时，业务修订变化不产生新的排期或重复提醒。
        const scheduleRevision = "scheduleRevision" in task ? task.scheduleRevision : revision;
        if (scheduledAt > asOf) return false;
        const original = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM crm_task_reminders WHERE tenant_id=${tenantId} AND task_kind=${kind}
            AND parent_id=${parentId} AND task_id=${taskId} AND schedule_revision=${scheduleRevision} AND recipient_id=${recipientId}
          FOR UPDATE`;
        if (original.length) return false;
        const inserted = await tx.$executeRaw`
          INSERT INTO crm_task_reminders (tenant_id,id,task_kind,parent_id,task_id,schedule_revision,recipient_id,scheduled_at,generated_at,generated_by)
          VALUES (${tenantId},${randomUUID()},${kind},${parentId},${taskId},${scheduleRevision},${recipientId},${scheduledAt},${asOf},'crm-reminder-worker')`;
        if (inserted !== 1) throw new CrmError("state_conflict", "待办提醒未持久化");
        await lease.revalidate();
        return true;
      }, { isolationLevel: "ReadCommitted" });
    }
  };
}

async function currentTask<Tx extends PlatformCoreTransaction>(tx: Tx, kind: Kind, key: Candidate, projectionAvailable: boolean) {
  const { tenantId, recipientId, parentId, taskId } = key;
  if (kind === "lead") {
    try {
      const lead = await lockCrmLeadParent(tx, tenantId, recipientId, parentId, false, false);
      const task = await new MysqlCrmLeadTasks(tx, tenantId, parentId, recipientId, async () => lead,
        async () => { throw Error("Reminder cannot write lead task"); }).read(taskId);
      if (lead.state === "converted" && (task?.conversion?.action !== "retained" || task.conversion.id !== lead.conversionId)) return;
      return task;
    } catch (error) {
      if (error instanceof CrmError && (error.code === "not_found" || error.code === "denied")) return;
      throw error;
    }
  }
  if (kind === "opportunity") {
    try {
      const customer = await lockCrmOpportunityParent(tx, tenantId, recipientId, parentId, true, projectionAvailable);
      return await new MysqlCrmOpportunityTasks(tx, tenantId, customer.id, recipientId).read(parentId, taskId);
    } catch (error) {
      if (error instanceof CrmError && (error.code === "not_found" || error.code === "denied")) return;
      throw error;
    }
  }
  const customer = await new MysqlCrmCustomerRepository(tx, tenantId, async () => { throw Error("Reminder cannot write customer"); })
    .customer(parentId, recipientId);
  if (!customer || customer.id !== parentId || customer.archived) return;
  const rows = await tx.$queryRaw<Array<{ value: unknown; revision: bigint | number; state: string; dueAt: Date }>>`
    SELECT value,revision,state,due_at AS dueAt FROM crm_customer_tasks WHERE tenant_id=${tenantId}
      AND id=${taskId} AND customer_id=${parentId} AND assignee_id=${recipientId} FOR UPDATE`;
  const row = rows[0];
  if (!row) return;
  const task = CrmCustomerTaskSchema.parse(typeof row.value === "string" ? JSON.parse(row.value) : row.value);
  if (task.id !== taskId || task.customerId !== parentId || task.assigneeId !== recipientId
    || task.revision !== Number(row.revision) || task.state !== row.state || task.dueAt !== row.dueAt.toISOString()
    || (task.state === "pending") === Boolean(task.resolution))
    throw new CrmError("state_conflict", "待办提醒的原任务状态不一致");
  return task;
}

type InboxRow = { id: string; kind: Kind; customerId: string | null; parentId: string; taskId: string; title: string;
  state: "pending" | "processed"; scheduledAt: Date; generatedAt: Date; readAt: Date | null };
type InboxLease = WriteLease & { tenantId: string; userId: string; customer?: boolean; lead?: boolean; opportunity: boolean; opportunityProjections?: boolean };

export function createMysqlCrmTaskReminderInbox<Tx extends CoreHostSqlTransaction>(input: {
  database: CoreHostSqlClient<Tx>; workerConfigured: boolean;
  authorize(tx: Tx, principal: CorePrincipal): Promise<InboxLease>;
}) {
  const run = <T>(principal: CorePrincipal, work: (tx: Tx, lease: InboxLease) => Promise<T>) => {
    if (principal.audience !== "operator") throw new CrmError("denied", "提醒只接受租户后台身份");
    return input.database.$transaction(async tx => {
      const lease = await input.authorize(tx, principal);
      if (lease.tenantId !== principal.tenantId || lease.userId !== principal.subjectId)
        throw new CrmError("denied", "提醒当前主体不一致");
      await new MysqlCrmRepository(tx, lease.tenantId, async () => { throw Error("Reminder inbox cannot write settings"); }).lockSettings();
      const result = await work(tx, lease);
      await lease.revalidate();
      return result;
    }, { isolationLevel: "ReadCommitted" });
  };
  const query = async (tx: Tx, lease: InboxLease, options: { before?: { generatedAt: string; id: string }; id?: string; limit: number }) => {
    const { before, id, limit } = options;
    const state = sql`COALESCE(ct.state,ot.state)`, revision = sql`COALESCE(ct.revision,ot.revision)`;
    const customerRows = sql`
      SELECT r.id,r.task_kind AS kind,c.id AS customerId,r.parent_id AS parentId,r.task_id AS taskId,
        JSON_UNQUOTE(JSON_EXTRACT(COALESCE(ct.value,ot.value),'$.title')) AS title,
        r.scheduled_at AS scheduledAt,r.generated_at AS generatedAt,r.read_at AS readAt,
        CASE WHEN ${state}='pending' THEN 'pending' ELSE 'processed' END AS state
      FROM crm_task_reminders r
      LEFT JOIN crm_customer_tasks ct ON r.task_kind='customer' AND r.tenant_id=ct.tenant_id AND r.task_id=ct.id
        AND r.parent_id=ct.customer_id AND r.recipient_id=ct.assignee_id
      LEFT JOIN crm_opportunity_tasks ot ON ${lease.opportunity} AND r.task_kind='opportunity'
        AND r.tenant_id=ot.tenant_id AND r.task_id=ot.id AND r.parent_id=ot.opportunity_id
        AND r.recipient_id=JSON_UNQUOTE(JSON_EXTRACT(ot.value,'$.assigneeId'))
      LEFT JOIN crm_opportunities o ON o.tenant_id=ot.tenant_id AND o.id=ot.opportunity_id AND o.owner_id=r.recipient_id
      JOIN crm_customers c ON c.tenant_id=r.tenant_id AND c.id=COALESCE(ct.customer_id,o.customer_id)
      WHERE ${lease.customer !== false} AND r.tenant_id=${lease.tenantId} AND r.recipient_id=${lease.userId} AND c.archived=FALSE
        AND ((r.task_kind='customer' AND c.owner_id=${lease.userId}) OR (r.task_kind='opportunity'
          AND ${crmOpportunityCustomerPredicate(lease.userId, lease.opportunityProjections === true)}))
        AND ((${state}='pending' AND ${revision}=r.schedule_revision)
          OR (${state} IN ('completed','cancelled') AND ${revision}=r.schedule_revision+1))
      `;
    const leadRows = sql`SELECT r.id,r.task_kind AS kind,NULL AS customerId,r.parent_id AS parentId,r.task_id AS taskId,
      JSON_UNQUOTE(JSON_EXTRACT(t.value,'$.title')) AS title,r.scheduled_at AS scheduledAt,r.generated_at AS generatedAt,r.read_at AS readAt,
      CASE WHEN t.state='pending' THEN 'pending' ELSE 'processed' END AS state
      FROM crm_task_reminders r JOIN crm_lead_tasks t ON r.task_kind='lead' AND t.tenant_id=r.tenant_id AND t.id=r.task_id
        AND t.lead_id=r.parent_id AND t.assignee_id=r.recipient_id
      JOIN crm_leads l ON l.tenant_id=t.tenant_id AND l.id=t.lead_id AND l.owner_id=r.recipient_id
      WHERE r.tenant_id=${lease.tenantId} AND r.recipient_id=${lease.userId} AND l.archived=FALSE
        AND (l.state<>'converted' OR (JSON_UNQUOTE(JSON_EXTRACT(t.value,'$.conversion.action'))='retained'
          AND JSON_UNQUOTE(JSON_EXTRACT(t.value,'$.conversion.id'))=JSON_UNQUOTE(JSON_EXTRACT(l.value,'$.conversionId'))))
        AND t.state IN ('pending','completed','cancelled')
        AND CAST(JSON_UNQUOTE(JSON_EXTRACT(t.value,'$.scheduleRevision')) AS UNSIGNED)=r.schedule_revision`;
    const suffix = sql`${id ? sql`AND r.id=${id}` : empty}
      ${before ? sql`AND (r.generated_at<${new Date(before.generatedAt)} OR
        (r.generated_at=${new Date(before.generatedAt)} AND r.id<${before.id}))` : empty}
      ORDER BY r.generated_at DESC,r.id DESC LIMIT ${limit}`;
    // 每个领域先按当前对象谓词和游标取得足够候选，再合并全局前 limit 项；隐藏领域不参与分页。
    const rows: InboxRow[] = [];
    if (lease.customer !== false) rows.push(...await tx.$queryRaw<InboxRow[]>(sql`${customerRows} ${suffix}`));
    if (lease.lead) rows.push(...await tx.$queryRaw<InboxRow[]>(sql`${leadRows} ${suffix}`));
    rows.sort((left, right) => right.generatedAt.valueOf() - left.generatedAt.valueOf()
      || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0));
    return rows.slice(0, limit).map(({ customerId, ...row }) => CrmTaskReminderSchema.parse({ ...row,
      ...(row.kind === "lead" ? {} : { customerId }), scheduledAt: row.scheduledAt.toISOString(),
      generatedAt: row.generatedAt.toISOString(), readAt: row.readAt?.toISOString() }));
  };
  return {
    scheduleContext(principal: CorePrincipal) {
      return run(principal, async (tx, lease) => {
        const [row] = await tx.$queryRaw<Array<{ timeZone: string }>>`
          SELECT time_zone AS timeZone FROM crm_settings WHERE tenant_id=${lease.tenantId}`;
        return CrmTaskScheduleContextSchema.parse({
          timeZone: CrmTimeZoneSchema.parse(row?.timeZone), workerConfigured: input.workerConfigured
        });
      });
    },
    list(principal: CorePrincipal, body: unknown) {
      const { limit, before } = CrmTaskReminderQuerySchema.parse(body);
      return run(principal, async (tx, lease) => {
        const found = await query(tx, lease, { limit: limit + 1, before }), rows = found.slice(0, limit), last = rows.at(-1);
        return CrmTaskReminderPageSchema.parse({ rows, workerConfigured: input.workerConfigured,
          next: found.length > limit && last ? { generatedAt: last.generatedAt, id: last.id } : undefined });
      });
    },
    markRead(principal: CorePrincipal, reminderId: string) {
      const id = CrmIdSchema.parse(reminderId);
      return run(principal, async (tx, lease) => {
        const [entry] = await query(tx, lease, { id, limit: 1 });
        if (!entry) throw new CrmError("not_found", "提醒不在当前待办范围");
        // 即使应答丢失，后续读取也保留首次已读时间。
        if (!entry.readAt) await tx.$executeRaw`UPDATE crm_task_reminders SET read_at=UTC_TIMESTAMP(3)
          WHERE tenant_id=${lease.tenantId} AND recipient_id=${lease.userId} AND id=${id} AND read_at IS NULL`;
        const [current] = await query(tx, lease, { id, limit: 1 });
        if (!current?.readAt) throw new CrmError("not_found", "当前提醒不可读");
        return current;
      });
    }
  };
}
