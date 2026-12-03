/** 商机待办在原客户及商机行锁内持久化，关单处置只追加原结果。 */
import { empty, sqltag as sql } from "@prisma/client/runtime/library";
import type { CoreHostSqlTransaction } from "@rental-os/core-host/mysql";
import { CrmError } from "./contracts";
import { CrmOpportunityTaskSchema, CrmOpportunityTaskPlanItemSchema, CRM_MAX_PENDING_OPPORTUNITY_TASKS,
  type CrmOpportunityTask, type CrmOpportunityTaskPlanItem } from "./opportunity-task-contracts";
import type { CrmOpportunityTasksUnit } from "./opportunity-service";
type TaskRow = { id: string; state: string; revision: number | bigint; value: unknown };

export class MysqlCrmOpportunityTasks implements CrmOpportunityTasksUnit {
  constructor(private readonly tx: CoreHostSqlTransaction, private readonly tenantId: string,
    private readonly customerId: string, private readonly userId: string) {}

  private checked(input: unknown, opportunityId: string) {
    const task = CrmOpportunityTaskSchema.parse(input);
    if (task.opportunityId !== opportunityId || task.customerId !== this.customerId || task.state === "pending" && task.assigneeId !== this.userId)
      throw new CrmError("denied", "待办不属于当前获权商机或处理人");
    if ((task.state === "pending") === Boolean(task.resolution))
      throw new CrmError("state_conflict", "待办状态与处置依据不一致");
    return task;
  }

  private decode(row: TaskRow, opportunityId: string) {
    const task = this.checked(typeof row.value === "string" ? JSON.parse(row.value) : row.value, opportunityId);
    if (task.id !== row.id || task.state !== row.state || task.revision !== Number(row.revision))
      throw new CrmError("state_conflict", "待办记录状态不一致");
    return task;
  }

  async list(opportunityId: string, after: string | undefined, limit: number) {
    const rows = await this.tx.$queryRaw<TaskRow[]>(sql`SELECT id,state,revision,value FROM crm_opportunity_tasks
      WHERE tenant_id=${this.tenantId} AND opportunity_id=${opportunityId}
      ${after === undefined ? empty : sql`AND id>${after}`} ORDER BY id LIMIT ${limit}`);
    return rows.map(row => this.decode(row, opportunityId));
  }

  async pending(opportunityId: string) {
    const rows = await this.tx.$queryRaw<TaskRow[]>`SELECT id,state,revision,value FROM crm_opportunity_tasks
      WHERE tenant_id=${this.tenantId} AND opportunity_id=${opportunityId} AND state='pending'
      ORDER BY id LIMIT ${CRM_MAX_PENDING_OPPORTUNITY_TASKS + 1} FOR UPDATE`;
    if (rows.length > CRM_MAX_PENDING_OPPORTUNITY_TASKS)
      throw new CrmError("state_conflict", "商机未完待办超出可处置范围");
    return rows.map(row => this.decode(row, opportunityId));
  }

  async read(opportunityId: string, id: string) {
    const rows = await this.tx.$queryRaw<TaskRow[]>`SELECT id,state,revision,value FROM crm_opportunity_tasks
      WHERE tenant_id=${this.tenantId} AND opportunity_id=${opportunityId} AND id=${id} FOR UPDATE`;
    return rows[0] ? this.decode(rows[0], opportunityId) : undefined;
  }

  async insert(input: CrmOpportunityTask) {
    const task = this.checked(input, input.opportunityId);
    if (task.state !== "pending" || task.revision !== 1) throw new CrmError("state_conflict", "仅可新建未完待办");
    const changed = await this.tx.$executeRaw`INSERT INTO crm_opportunity_tasks (tenant_id,opportunity_id,id,state,revision,value)
      VALUES (${this.tenantId},${task.opportunityId},${task.id},${task.state},${task.revision},${JSON.stringify(task)})`;
    if (changed !== 1) throw new CrmError("state_conflict", "待办未保存");
  }

  async resolve(input: CrmOpportunityTask, expectedRevision: number) {
    const task = this.checked(input, input.opportunityId);
    if (task.state === "pending" || task.revision !== expectedRevision + 1)
      throw new CrmError("state_conflict", "待办处置状态或修订无效");
    const changed = await this.tx.$executeRaw`UPDATE crm_opportunity_tasks SET state=${task.state},revision=${task.revision},value=${JSON.stringify(task)}
      WHERE tenant_id=${this.tenantId} AND opportunity_id=${task.opportunityId} AND id=${task.id}
      AND state='pending' AND revision=${expectedRevision}`;
    if (changed !== 1) throw new CrmError("revision_conflict", "待办在提交前已变化");
  }

  async saveDecision(opportunityId: string, closeId: string, input: CrmOpportunityTaskPlanItem, revision: number, actorId: string) {
    const decision = CrmOpportunityTaskPlanItemSchema.parse(input);
    const changed = await this.tx.$executeRaw`INSERT INTO crm_opportunity_close_tasks (tenant_id,opportunity_id,close_id,task_id,decision)
      VALUES (${this.tenantId},${opportunityId},${closeId},${decision.taskId},${JSON.stringify({ ...decision, revision, actorId })})`;
    if (changed !== 1) throw new CrmError("state_conflict", "关单待办处置未保存");
  }
}
