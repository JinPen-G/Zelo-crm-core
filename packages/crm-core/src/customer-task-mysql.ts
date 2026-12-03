/** 客户待办、修订、收据和审计共用当前主体及客户行锁，归属与归档在释放前核定。 */
import { empty, sqltag as sql } from "@prisma/client/runtime/library";
import type { CoreHostSqlClient, CoreHostSqlTransaction } from "@rental-os/core-host/mysql";
import type { PlatformCoreBusinessAudit, PlatformCoreTransaction } from "@rental-os/platform-core-host";
import { CRM_CORE_ID, CrmError, CrmMemberIdSchema } from "./contracts";
import { MysqlCrmCustomerRepository } from "./customer-mysql";
import { CrmCustomerTaskSchema, CrmCustomerTaskReceiptSchema, CrmCustomerTaskVersionSchema,
  type CrmCustomerTask, type CrmCustomerTaskVersion, type CrmCustomerTaskQuery } from "./customer-task-contracts";
import type { CrmCustomerTaskExecution, CrmCustomerTaskRequest, CrmCustomerTaskUnit, CrmOriginalCustomerTask } from "./customer-task-service";

type TaskRow = { id: string; assigneeId: string; state: string; revision: number | bigint; dueAt: Date; value: unknown };
const json = (value: unknown) => typeof value === "string" ? JSON.parse(value) : value;
class MysqlCrmCustomerTasks implements CrmCustomerTaskUnit {
  constructor(private readonly tx: CoreHostSqlTransaction, private readonly tenantId: string,
    private readonly customerId: string, private readonly userId: string, private readonly audit: (value: CrmOriginalCustomerTask) => Promise<void>) {}
  private checked(input: unknown) {
    const task = CrmCustomerTaskSchema.parse(json(input));
    if (task.customerId !== this.customerId || task.state === "pending" && task.assigneeId !== this.userId)
      throw new CrmError("denied", "待办不属于当前获权客户和处理人");
    if ((task.state === "pending") === Boolean(task.resolution))
      throw new CrmError("state_conflict", "待办状态与处置依据不一致");
    return task;
  }
  private decode(row: TaskRow) {
    const task = this.checked(row.value);
    if (task.id !== row.id || task.assigneeId !== row.assigneeId || task.state !== row.state
      || task.revision !== Number(row.revision) || task.dueAt !== row.dueAt.toISOString())
      throw new CrmError("state_conflict", "待办持久化状态不一致");
    return task;
  }
  async list(query: CrmCustomerTaskQuery, limit: number) {
    const cursor = query.after;
    const rows = await this.tx.$queryRaw<TaskRow[]>(sql`SELECT id,assignee_id AS assigneeId,state,revision,due_at AS dueAt,value
      FROM crm_customer_tasks WHERE tenant_id=${this.tenantId} AND customer_id=${this.customerId} AND (state<>'pending' OR assignee_id=${this.userId})
      ${query.state === "all" ? empty : sql`AND state=${query.state}`}
      ${query.dueBefore ? sql`AND due_at<${new Date(query.dueBefore)}` : empty}
      ${cursor ? sql`AND (due_at>${new Date(cursor.dueAt)} OR (due_at=${new Date(cursor.dueAt)} AND id>${cursor.id}))` : empty}
      ORDER BY due_at,id LIMIT ${limit}`);
    return rows.map(row => this.decode(row));
  }
  async pendingCount() {
    const rows = await this.tx.$queryRaw<Array<{ count: number | bigint }>>`SELECT COUNT(*) AS count FROM crm_customer_tasks
      WHERE tenant_id=${this.tenantId} AND customer_id=${this.customerId} AND state='pending'`;
    if (rows.length !== 1 || !Number.isSafeInteger(Number(rows[0].count)) || Number(rows[0].count) < 0)
      throw new CrmError("state_conflict", "客户待办计数不完整");
    return Number(rows[0].count);
  }
  async read(id: string) {
    const rows = await this.tx.$queryRaw<TaskRow[]>`SELECT id,assignee_id AS assigneeId,state,revision,due_at AS dueAt,value
      FROM crm_customer_tasks WHERE tenant_id=${this.tenantId} AND customer_id=${this.customerId}
      AND (state<>'pending' OR assignee_id=${this.userId}) AND id=${id} FOR UPDATE`;
    return rows[0] ? this.decode(rows[0]) : undefined;
  }
  async history(id: string, before: number | undefined, limit: number) {
    const rows = await this.tx.$queryRaw<Array<{ revision: number | bigint; value: unknown }>>(sql`SELECT revision,value
      FROM crm_customer_task_versions WHERE tenant_id=${this.tenantId} AND task_id=${id}
      ${before === undefined ? empty : sql`AND revision<${before}`} ORDER BY revision DESC LIMIT ${limit}`);
    return rows.map(row => {
      const version = CrmCustomerTaskVersionSchema.parse(json(row.value));
      if (version.task.id !== id || version.task.customerId !== this.customerId || version.task.revision !== Number(row.revision))
        throw new CrmError("state_conflict", "待办历史修订不一致");
      return version;
    });
  }
  async insert(input: CrmCustomerTask) {
    const task = this.checked(input);
    if (task.revision !== 1 || task.state !== "pending") throw new CrmError("state_conflict", "仅可新建未完待办");
    const changed = await this.tx.$executeRaw`INSERT INTO crm_customer_tasks (tenant_id,id,customer_id,assignee_id,state,revision,due_at,value)
      VALUES (${this.tenantId},${task.id},${task.customerId},${task.assigneeId},${task.state},${task.revision},${new Date(task.dueAt)},${JSON.stringify(task)})`;
    if (changed !== 1) throw new CrmError("state_conflict", "客户待办未保存");
  }
  async update(input: CrmCustomerTask, expectedRevision: number) {
    const task = this.checked(input);
    if (task.revision !== expectedRevision + 1) throw new CrmError("revision_conflict", "待办修订无效");
    const changed = await this.tx.$executeRaw`UPDATE crm_customer_tasks SET state=${task.state},revision=${task.revision},due_at=${new Date(task.dueAt)},value=${JSON.stringify(task)}
      WHERE tenant_id=${this.tenantId} AND customer_id=${this.customerId} AND assignee_id=${this.userId} AND id=${task.id}
      AND state='pending' AND revision=${expectedRevision}`;
    if (changed !== 1) throw new CrmError("revision_conflict", "客户待办在提交前变化");
  }
  async append(input: CrmCustomerTaskVersion) {
    const version = CrmCustomerTaskVersionSchema.parse(input), task = this.checked(version.task);
    const changed = await this.tx.$executeRaw`INSERT INTO crm_customer_task_versions (tenant_id,task_id,revision,value)
      VALUES (${this.tenantId},${task.id},${task.revision},${JSON.stringify(version)})`;
    if (changed !== 1) throw new CrmError("state_conflict", "待办原版本未保存");
  }
  async original(operationId: string) {
    const rows = await this.tx.$queryRaw<Array<{ taskId: string; actorId: string; fingerprint: string; result: unknown }>>`
      SELECT task_id AS taskId,actor_id AS actorId,fingerprint,result FROM crm_customer_task_operations
      WHERE tenant_id=${this.tenantId} AND operation_id=${operationId}`;
    if (!rows[0]) return;
    const { taskId, actorId, fingerprint, result } = rows[0], receipt = CrmCustomerTaskReceiptSchema.parse(json(result));
    if (receipt.operationId !== operationId || receipt.taskId !== taskId) throw new CrmError("state_conflict", "原待办收据不一致");
    return { actorId: CrmMemberIdSchema.parse(actorId), fingerprint, receipt };
  }
  async save(value: CrmOriginalCustomerTask) {
    const { receipt, actorId, fingerprint } = value;
    const changed = await this.tx.$executeRaw`INSERT INTO crm_customer_task_operations (tenant_id,operation_id,task_id,actor_id,fingerprint,result)
      VALUES (${this.tenantId},${receipt.operationId},${receipt.taskId},${actorId},${fingerprint},${JSON.stringify(receipt)})`;
    if (changed !== 1) throw new CrmError("state_conflict", "原待办操作未保存");
    await this.audit(value);
  }
}
export function createMysqlCrmCustomerTaskExecution<Tx extends PlatformCoreTransaction>(input: {
  database: CoreHostSqlClient<Tx>; audit: PlatformCoreBusinessAudit<Tx>;
  authorize(tx: Tx, request: CrmCustomerTaskRequest): Promise<{ tenantId: string; userId: string; revalidate(): Promise<void> }>;
}): CrmCustomerTaskExecution {
  return { run: (request, work) => input.database.$transaction(async tx => {
    const lease = await input.authorize(tx, request), mutation = request.action !== "read";
    if (lease.userId !== request.principal.subjectId || lease.tenantId !== request.principal.tenantId)
      throw new CrmError("denied", "待办当前主体不一致");
    const customer = await new MysqlCrmCustomerRepository(tx, lease.tenantId, async () => { throw Error("Task cannot write customer"); })
      .customer(request.customerId, lease.userId);
    if (!customer || customer.id !== request.customerId || (customer.archived && (mutation || !request.includeArchived)))
      throw new CrmError("not_found", "当前客户不可访问或不允许写入待办");
    const store = new MysqlCrmCustomerTasks(tx, lease.tenantId, request.customerId, lease.userId, ({ actorId, fingerprint, receipt }) =>
      input.audit.recordCoreBusinessReceipt(tx, { tenantId: lease.tenantId, userId: actorId, coreId: CRM_CORE_ID,
        targetType: "crm-customer-task", targetId: receipt.taskId, operationId: receipt.operationId,
        revision: receipt.revision, fingerprint, state: receipt.action }));
    const result = await work(store);
    await lease.revalidate();
    return result;
  }, { isolationLevel: "ReadCommitted" }) };
}
