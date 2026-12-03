/** 本人线索锁贯穿待办、版本、原收据与审计；事务由原线索执行器拥有。 */
import { empty, sqltag as sql } from "@prisma/client/runtime/library";
import type { CoreHostSqlTransaction } from "@rental-os/core-host/mysql";
import type { PlatformCoreBusinessAudit, PlatformCoreTransaction } from "@rental-os/platform-core-host";
import { CRM_CORE_ID, CrmError, CrmMemberIdSchema } from "./contracts";
import { CrmLeadTaskSchema, CrmLeadTaskReceiptSchema, CrmLeadTaskVersionSchema,
  type CrmLeadTask, type CrmLeadTaskQuery, type CrmLeadTaskVersion } from "./lead-task-contracts";
import type { CrmLead } from "./lead-contracts";
import type { CrmLeadTaskUnit, CrmOriginalLeadTask } from "./lead-task-service";

type Row = { id: string; assigneeId: string; state: string; revision: number | bigint; dueAt: Date; value: unknown };
const json = (value: unknown) => typeof value === "string" ? JSON.parse(value) : value;
export class MysqlCrmLeadTasks implements CrmLeadTaskUnit {
  constructor(private readonly tx: CoreHostSqlTransaction, private readonly tenantId: string, private readonly leadId: string,
    private readonly userId: string, private readonly parent: () => Promise<CrmLead>,
    private readonly audit: (original: CrmOriginalLeadTask) => Promise<void>, private readonly receiverId?: string) {}
  lead() { return this.parent(); }
  private checked(input: unknown, pendingAssigneeId = this.userId) {
    const task = CrmLeadTaskSchema.parse(json(input));
    if (task.leadId !== this.leadId || task.state === "pending" && task.assigneeId !== pendingAssigneeId)
      throw new CrmError("denied", "待办不属于当前线索及处理人");
    if ((task.state === "pending") === Boolean(task.resolution) || (task.state === "transferred") !== Boolean(task.conversion?.destination)
      || task.state === "transferred" && task.conversion?.action !== "transferred" || task.scheduleRevision > task.revision)
      throw new CrmError("state_conflict", "线索待办状态与原处置依据不一致");
    return task;
  }
  private decode(row: Row) {
    const task = this.checked(row.value);
    if (task.id !== row.id || task.assigneeId !== row.assigneeId || task.state !== row.state
      || task.revision !== Number(row.revision) || task.dueAt !== row.dueAt.toISOString())
      throw new CrmError("state_conflict", "线索待办持久化状态不一致");
    return task;
  }
  async list(query: CrmLeadTaskQuery, limit: number) {
    const cursor = query.after;
    const rows = await this.tx.$queryRaw<Row[]>(sql`SELECT id,assignee_id AS assigneeId,state,revision,due_at AS dueAt,value
      FROM crm_lead_tasks WHERE tenant_id=${this.tenantId} AND lead_id=${this.leadId} AND (state<>'pending' OR assignee_id=${this.userId})
      ${query.state === "all" ? empty : sql`AND state=${query.state}`}
      ${query.dueBefore ? sql`AND due_at<${new Date(query.dueBefore)}` : empty}
      ${cursor ? sql`AND (due_at>${new Date(cursor.dueAt)} OR (due_at=${new Date(cursor.dueAt)} AND id>${cursor.id}))` : empty}
      ORDER BY due_at,id LIMIT ${limit}`);
    return rows.map(row => this.decode(row));
  }
  async pendingCount() {
    const [row] = await this.tx.$queryRaw<Array<{ count: number | bigint }>>`SELECT COUNT(*) AS count FROM crm_lead_tasks
      WHERE tenant_id=${this.tenantId} AND lead_id=${this.leadId} AND state='pending'`;
    if (!row || !Number.isSafeInteger(Number(row.count)) || Number(row.count) < 0) throw new CrmError("state_conflict", "线索待办计数不完整");
    return Number(row.count);
  }
  async read(id: string) {
    const [row] = await this.tx.$queryRaw<Row[]>`SELECT id,assignee_id AS assigneeId,state,revision,due_at AS dueAt,value
      FROM crm_lead_tasks WHERE tenant_id=${this.tenantId} AND lead_id=${this.leadId}
        AND (state<>'pending' OR assignee_id=${this.userId}) AND id=${id} FOR UPDATE`;
    return row ? this.decode(row) : undefined;
  }
  async history(id: string, before: number | undefined, limit: number) {
    const rows = await this.tx.$queryRaw<Array<{ revision: number | bigint; value: unknown }>>(sql`SELECT revision,value
      FROM crm_lead_task_versions WHERE tenant_id=${this.tenantId} AND task_id=${id}
      ${before === undefined ? empty : sql`AND revision<${before}`} ORDER BY revision DESC LIMIT ${limit}`);
    return rows.map(row => {
      const version = CrmLeadTaskVersionSchema.parse(json(row.value));
      if (version.task.id !== id || version.task.leadId !== this.leadId || version.task.revision !== Number(row.revision))
        throw new CrmError("state_conflict", "线索待办历史关联不一致");
      return version;
    });
  }
  async insert(input: CrmLeadTask) {
    const task = this.checked(input);
    if (task.revision !== 1 || task.scheduleRevision !== 1 || task.state !== "pending" || task.conversion)
      throw new CrmError("state_conflict", "仅可新建普通未完线索待办");
    const count = await this.tx.$executeRaw`INSERT INTO crm_lead_tasks (tenant_id,id,lead_id,assignee_id,state,revision,due_at,value)
      VALUES (${this.tenantId},${task.id},${task.leadId},${task.assigneeId},${task.state},${task.revision},${new Date(task.dueAt)},${JSON.stringify(task)})`;
    if (count !== 1) throw new CrmError("state_conflict", "线索待办未保存");
  }
  async update(input: CrmLeadTask, expectedRevision: number) {
    const task = this.checked(input);
    if (task.revision !== expectedRevision + 1) throw new CrmError("revision_conflict", "线索待办修订无效");
    const count = await this.tx.$executeRaw`UPDATE crm_lead_tasks SET state=${task.state},revision=${task.revision},due_at=${new Date(task.dueAt)},value=${JSON.stringify(task)}
      WHERE tenant_id=${this.tenantId} AND lead_id=${this.leadId} AND assignee_id=${this.userId} AND id=${task.id} AND state='pending' AND revision=${expectedRevision}`;
    if (count !== 1) throw new CrmError("revision_conflict", "线索待办在提交前变化");
  }
  async append(input: CrmLeadTaskVersion) {
    const version = CrmLeadTaskVersionSchema.parse(input);
    if (version.action === "reassigned" && (!this.receiverId || version.task.assigneeId !== this.receiverId || !version.leadOperationId))
      throw new CrmError("denied", "转派版本缺少当前接收资格或原线索操作");
    const task = this.checked(version.task, version.action === "reassigned" ? this.receiverId : this.userId);
    const count = await this.tx.$executeRaw`INSERT INTO crm_lead_task_versions (tenant_id,task_id,revision,value)
      VALUES (${this.tenantId},${task.id},${task.revision},${JSON.stringify(version)})`;
    if (count !== 1) throw new CrmError("state_conflict", "线索待办原版本未保存");
  }
  async reassign(id: string, expectedRevision: number, receiverId: string, at: string) {
    if (!this.receiverId || receiverId !== this.receiverId || receiverId === this.userId)
      throw new CrmError("denied", "待办接收人尚未在当前线索交接中核定");
    const current = await this.read(id);
    if (!current || current.state !== "pending" || current.revision !== expectedRevision || current.revision >= Number.MAX_SAFE_INTEGER || current.conversion)
      throw new CrmError("revision_conflict", "待办已变化或不能普通转派");
    const task = CrmLeadTaskSchema.parse({ ...current, assigneeId: receiverId, revision: current.revision + 1, updatedAt: at });
    const count = await this.tx.$executeRaw`UPDATE crm_lead_tasks SET assignee_id=${receiverId},revision=${task.revision},value=${JSON.stringify(task)}
      WHERE tenant_id=${this.tenantId} AND lead_id=${this.leadId} AND id=${id} AND assignee_id=${this.userId} AND state='pending' AND revision=${expectedRevision}`;
    if (count !== 1) throw new CrmError("revision_conflict", "待办转派前归属或修订已变化");
    return task;
  }
  async original(operationId: string) {
    const [row] = await this.tx.$queryRaw<Array<{ taskId: string; actorId: string; fingerprint: string; result: unknown }>>`
      SELECT task_id AS taskId,actor_id AS actorId,fingerprint,result FROM crm_lead_task_operations
      WHERE tenant_id=${this.tenantId} AND operation_id=${operationId}`;
    if (!row) return;
    const receipt = CrmLeadTaskReceiptSchema.parse(json(row.result));
    if (receipt.operationId !== operationId || receipt.taskId !== row.taskId) throw new CrmError("state_conflict", "线索待办原收据关联不一致");
    return { actorId: CrmMemberIdSchema.parse(row.actorId), fingerprint: row.fingerprint, receipt };
  }
  async save(original: CrmOriginalLeadTask) {
    const { actorId, fingerprint, receipt } = original;
    const count = await this.tx.$executeRaw`INSERT INTO crm_lead_task_operations (tenant_id,operation_id,task_id,actor_id,fingerprint,result)
      VALUES (${this.tenantId},${receipt.operationId},${receipt.taskId},${actorId},${fingerprint},${JSON.stringify(receipt)})`;
    if (count !== 1) throw new CrmError("state_conflict", "线索待办原操作未保存");
    await this.audit(original);
  }
}
export function createMysqlCrmLeadTaskUnit<Tx extends PlatformCoreTransaction>(tx: Tx, access: { tenantId: string; userId: string },
  leadId: string, parent: () => Promise<CrmLead>, audit: PlatformCoreBusinessAudit<Tx>, receiverId?: string) {
  return new MysqlCrmLeadTasks(tx, access.tenantId, leadId, access.userId, parent, ({ actorId, fingerprint, receipt }) =>
    audit.recordCoreBusinessReceipt(tx, { tenantId: access.tenantId, userId: actorId, coreId: CRM_CORE_ID, targetType: "crm-lead-task",
      targetId: receipt.taskId, operationId: receipt.operationId, revision: receipt.revision, fingerprint, state: receipt.action }), receiverId);
}
