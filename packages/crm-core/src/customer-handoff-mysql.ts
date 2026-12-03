/** 原身份、客户、商机、任务及接收人同事务锁定。转交、最小投影、预览消耗和原收据一起提交。 */
import { join, sqltag as sql } from "@prisma/client/runtime/library";
import type { CoreHostSqlClient } from "@rental-os/core-host/mysql";
import type { PlatformCoreBusinessAudit, PlatformCoreTransaction, PlatformCoreUsers, PlatformCoreAccess } from "@rental-os/platform-core-host";
import type { AutomationIdentityReader } from "@rental-os/platform-server/automation";
import { hasEffectivePermission } from "@rental-os/platform-server/permission-match";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { CRM_CORE_ID, CrmError, CrmRevisionSchema } from "./contracts";
import { CrmCustomerSchema } from "./customer-contracts";
import { CrmOpportunityRecordSchema, CrmOpportunityStakeholderSchema } from "./opportunity-contracts";
import { CrmContactSchema } from "./contact-contracts";
import { CrmContactPointSchema } from "./contact-point-contracts";
import { CrmCustomerTaskSchema, CrmCustomerTaskVersionSchema } from "./customer-task-contracts";
import { CrmOpportunityTaskSchema } from "./opportunity-task-contracts";
import { CrmCustomerAccessCandidateQuerySchema, CrmCustomerAccessCandidatesSchema } from "./customer-access-contracts";
import { lockCrmServiceMember } from "./collaboration-services";
import type { CrmCustomerAccess } from "./customer-ports";
import {
  CRM_HANDOFF_MAX_OPPORTUNITIES, CRM_HANDOFF_MAX_TASKS, CrmCustomerHandoffReceiptSchema, CrmCustomerHandoffScopeSchema
} from "./customer-handoff-contracts";
import type { CrmCustomerHandoffExecution, CrmCustomerHandoffUnit, CrmHandoffState, CrmHandoffMember } from "./customer-handoff-service";

const json = (value: unknown) => typeof value === "string" ? JSON.parse(value) : value;
type ValueRow = { id: string; revision: bigint | number; value: unknown };
const increment = (revision: number) => {
  if (revision >= Number.MAX_SAFE_INTEGER) throw new CrmError("revision_conflict", "交接对象修订不能继续递增");
  return revision + 1;
};
export function createMysqlCrmCustomerHandoffExecution<Tx extends PlatformCoreTransaction>(input: {
  database: CoreHostSqlClient<Tx>; users: PlatformCoreUsers<Tx> & AutomationIdentityReader<Tx>;
  access: PlatformCoreAccess<Tx>; audit: PlatformCoreBusinessAudit<Tx>;
  authorize(tx: Tx, request: { principal: Parameters<CrmCustomerHandoffExecution["run"]>[0]; purpose: "business" | "original_receipt" }):
    Promise<CrmCustomerAccess & { revalidate(): Promise<void> }>;
}): CrmCustomerHandoffExecution {
  return { run: (principal, customerId, purpose, work) => input.database.$transaction(async tx => {
    const lease = await input.authorize(tx, { principal, purpose });
    if (lease.tenantId !== principal.tenantId || lease.userId !== principal.subjectId) throw new CrmError("denied", "交接主体不一致");
    const tenantId = lease.tenantId, actorId = lease.userId;
    let state: CrmHandoffState | undefined;
    const members = new Map<string, { permissions: Set<string>; member: CrmHandoffMember }>();
    const member = async (id: string, permissions: readonly string[]) => {
      const user = await lockCrmServiceMember(tx, input.users, { tenantId, userId: id });
      if (!["own", "all"].includes(user.dataScope) || permissions.some(code => !hasEffectivePermission(user.permissions, code)))
        throw new CrmError("denied", "接收人缺少所接对象的当前读取或处理权限");
      await input.access.requireMember(tx, user, CRM_CORE_ID);
      const [assignment] = await tx.$queryRaw<Array<{ revision: bigint | number }>>`
        SELECT revision FROM platform_member_core_assignments
        WHERE tenant_id=${tenantId} AND core_id=${CRM_CORE_ID} AND user_id=${id} AND state='assigned' FOR UPDATE`;
      if (!assignment) throw new CrmError("denied", "接收人已失去 CRM 分配");
      return { id, displayName: user.displayName, assignmentRevision: CrmRevisionSchema.parse(Number(assignment.revision)),
        fingerprint: requestFingerprint([user.id, user.isActive, user.mustChangePassword, user.dataScope, [...user.permissions].sort(), user.displayName]) };
    };
    const currentState = async (): Promise<CrmHandoffState> => {
      if (state) return state;
      const [row] = await tx.$queryRaw<Array<ValueRow & { ownerId: string }>>`
        SELECT id,revision,owner_id AS ownerId,value FROM crm_customers WHERE tenant_id=${tenantId} AND id=${customerId} FOR UPDATE`;
      if (!row || row.ownerId !== actorId && !lease.handoffTenant) throw new CrmError("not_found", "客户不在当前可交接范围");
      const customer = CrmCustomerSchema.parse(json(row.value));
      if (customer.id !== customerId || customer.tenantId !== tenantId || customer.ownerId !== row.ownerId || customer.revision !== Number(row.revision))
        throw new CrmError("state_conflict", "客户交接观察不一致");
      if (customer.archived) throw new CrmError("state_conflict", "已归档客户须先恢复后交接");
      const rows = await tx.$queryRaw<Array<ValueRow & { ownerId: string; pipelineVersion: bigint | number }>>`
        SELECT id,revision,owner_id AS ownerId,pipeline_version AS pipelineVersion,value FROM crm_opportunities
        WHERE tenant_id=${tenantId} AND customer_id=${customerId} ORDER BY id LIMIT ${CRM_HANDOFF_MAX_OPPORTUNITIES + 1} FOR UPDATE`;
      if (rows.length > CRM_HANDOFF_MAX_OPPORTUNITIES) throw new CrmError("state_conflict", "当前客户商机超过单次交接范围，请由数据管理员处理");
      const opportunities = rows.map(row => {
        if (row.ownerId !== actorId && !lease.handoffTenant) throw new CrmError("denied", "交接方案包含当前无管理权限的商机");
        const value = CrmOpportunityRecordSchema.parse(json(row.value));
        if (value.id !== row.id || value.customerId !== customerId || value.ownerId !== row.ownerId
          || value.revision !== Number(row.revision) || value.pipelineVersion !== Number(row.pipelineVersion))
          throw new CrmError("state_conflict", "商机交接观察不一致");
        return value;
      });
      const customerRows = await tx.$queryRaw<Array<ValueRow & { assigneeId: string; dueAt: Date }>>`
        SELECT id,revision,assignee_id AS assigneeId,due_at AS dueAt,value FROM crm_customer_tasks
        WHERE tenant_id=${tenantId} AND customer_id=${customerId} AND state='pending' ORDER BY id LIMIT ${CRM_HANDOFF_MAX_TASKS + 1} FOR UPDATE`;
      const customerTasks = customerRows.map(row => {
        const value = CrmCustomerTaskSchema.parse(json(row.value));
        if (value.id !== row.id || value.customerId !== customerId || value.revision !== Number(row.revision) || value.assigneeId !== row.assigneeId
          || value.dueAt !== row.dueAt.toISOString() || value.state !== "pending" || value.resolution)
          throw new CrmError("state_conflict", "客户待办交接观察不一致");
        return value;
      });
      const opportunityRows = await tx.$queryRaw<Array<ValueRow & { opportunityId: string }>>`
        SELECT t.id,t.revision,t.opportunity_id AS opportunityId,t.value FROM crm_opportunity_tasks t
        JOIN crm_opportunities o ON o.tenant_id=t.tenant_id AND o.id=t.opportunity_id
        WHERE t.tenant_id=${tenantId} AND o.customer_id=${customerId} AND t.state='pending'
        ORDER BY t.opportunity_id,t.id LIMIT ${CRM_HANDOFF_MAX_TASKS + 1} FOR UPDATE`;
      const opportunityTasks = opportunityRows.map(row => {
        const value = CrmOpportunityTaskSchema.parse(json(row.value));
        if (value.id !== row.id || value.customerId !== customerId || value.opportunityId !== row.opportunityId
          || value.revision !== Number(row.revision) || value.state !== "pending" || value.resolution)
          throw new CrmError("state_conflict", "商机待办交接观察不一致");
        return value;
      });
      if (customerTasks.length + opportunityTasks.length > CRM_HANDOFF_MAX_TASKS)
        throw new CrmError("state_conflict", "未完待办超过单次交接范围，请先处理后重试");
      if (!lease.handoffTenant && [...customerTasks, ...opportunityTasks].some(task => task.assigneeId !== actorId))
        throw new CrmError("denied", "交接方案包含当前无处理权限的待办");
      const scopeOpportunities = [];
      for (const opportunity of opportunities) {
        const entries = await tx.$queryRaw<Array<{ value: unknown }>>`SELECT value FROM crm_opportunity_stakeholders
          WHERE tenant_id=${tenantId} AND opportunity_id=${opportunity.id} ORDER BY relation_key LIMIT 51`;
        if (entries.length > 50) throw new CrmError("state_conflict", "商机参与人超出可交接范围");
        const stakeholders = entries.map(row => CrmOpportunityStakeholderSchema.parse(json(row.value)));
        const contactIds = [...new Set(stakeholders.flatMap(entry => entry.contactId ? [entry.contactId] : []))];
        const pointIds = [...new Set(stakeholders.flatMap(entry => entry.pointIds))];
        const contacts = contactIds.length ? await tx.$queryRaw<ValueRow[]>(sql`SELECT id,revision,value FROM crm_contact_relations
          WHERE tenant_id=${tenantId} AND customer_id=${customerId} AND id IN (${join(contactIds)}) ORDER BY id FOR UPDATE`) : [];
        const points = pointIds.length ? await tx.$queryRaw<ValueRow[]>(sql`SELECT id,revision,value FROM crm_contact_points
          WHERE tenant_id=${tenantId} AND customer_id=${customerId} AND id IN (${join(pointIds)}) ORDER BY id FOR UPDATE`) : [];
        const activeContacts = contacts.flatMap(row => {
          const value = CrmContactSchema.parse(json(row.value));
          if (value.id !== row.id || value.customerId !== customerId || value.revision !== Number(row.revision))
            throw new CrmError("state_conflict", "商机联系人交接观察不一致");
          return value.endedAt ? [] : [{ id: value.id, displayName: value.displayName, revision: value.revision }];
        });
        const activePoints = points.flatMap(row => {
          const value = CrmContactPointSchema.parse(json(row.value)), contactId = value.contactId ?? null;
          if (value.id !== row.id || value.customerId !== customerId || value.revision !== Number(row.revision))
            throw new CrmError("state_conflict", "商机联系点交接观察不一致");
          const selected = stakeholders.some(entry => entry.contactId === contactId && entry.pointIds.includes(value.id));
          const active = contactId === null ? customer.kind === "person" : activeContacts.some(contact => contact.id === contactId);
          return value.retiredAt || !active || !selected ? []
            : [{ id: value.id, contactId, kind: value.kind, value: value.value, revision: value.revision }];
        });
        scopeOpportunities.push({ id: opportunity.id, title: opportunity.title, ownerId: opportunity.ownerId,
          revision: opportunity.revision, status: opportunity.status, contacts: activeContacts, points: activePoints });
      }
      const [counts] = await tx.$queryRaw<Array<{ contacts: bigint | number; points: bigint | number; serviceTasks: bigint | number }>>`
        SELECT (SELECT COUNT(*) FROM crm_contact_relations WHERE tenant_id=${tenantId} AND customer_id=${customerId}) AS contacts,
          (SELECT COUNT(*) FROM crm_contact_points WHERE tenant_id=${tenantId} AND customer_id=${customerId}) AS points,
          (SELECT COUNT(*) FROM crm_followup_tasks WHERE tenant_id=${tenantId} AND customer_id=${customerId} AND state='pending') AS serviceTasks`;
      if (!counts) throw new CrmError("state_conflict", "客户关联交接观察不完整");
      const scope = CrmCustomerHandoffScopeSchema.parse({ customer: { id: customer.id, name: customer.name, ownerId: customer.ownerId, revision: customer.revision },
        opportunities: scopeOpportunities,
        tasks: [...customerTasks.map(task => ({ kind: "customer", id: task.id, title: task.title, assigneeId: task.assigneeId, revision: task.revision, dueAt: task.dueAt })),
          ...opportunityTasks.map(task => ({ kind: "opportunity", id: task.id, opportunityId: task.opportunityId,
            title: task.title, assigneeId: task.assigneeId, revision: task.revision, dueAt: task.dueAt }))], serviceHandoffRequired: Number(counts.serviceTasks) > 0 });
      state = { customer, opportunities, customerTasks, opportunityTasks, scope, relationshipCount: Number(counts.contacts), pointCount: Number(counts.points) };
      return state;
    };
    const unit: CrmCustomerHandoffUnit = {
      state: currentState,
      async member(id, permissions) {
        const previous = members.get(id), required = new Set([...(previous?.permissions ?? []), ...permissions]);
        const current = await member(id, [...required]);
        members.set(id, { permissions: required, member: current });
        return current;
      },
      async candidates(value) {
        await currentState();
        const query = CrmCustomerAccessCandidateQuerySchema.parse(value);
        const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT u.id FROM User u
          JOIN platform_member_core_assignments m ON m.tenant_id=u.tenantId AND m.user_id=u.id AND m.core_id=${CRM_CORE_ID} AND m.state='assigned'
          WHERE u.tenantId=${tenantId} AND u.isActive=TRUE AND u.mustChangePassword=FALSE AND u.isSaasAdmin=FALSE
            AND u.id>${query.after ?? ""} AND LOCATE(${query.search ?? ""},u.displayName)>0 ORDER BY u.id LIMIT ${query.limit + 1}`;
        const eligible = [];
        for (const row of rows.slice(0, query.limit)) {
          const user = await input.users.findUserById(row.id, tx);
          if (user?.id === row.id && user.tenantId === tenantId && user.isActive && !user.mustChangePassword && !user.isSaasAdmin
            && ["own", "all"].includes(user.dataScope) && ["crm:customer:read", "crm:customer:update"].every(code => hasEffectivePermission(user.permissions, code)))
            eligible.push({ memberId: user.id, displayName: user.displayName });
        }
        return CrmCustomerAccessCandidatesSchema.parse({ rows: eligible, next: rows.length > query.limit ? rows[query.limit - 1].id : undefined });
      },
      async preview(fingerprint) {
        await tx.$executeRaw`INSERT INTO crm_customer_handoff_previews (tenant_id,customer_id,actor_id,fingerprint)
          VALUES (${tenantId},${customerId},${actorId},${fingerprint}) ON DUPLICATE KEY UPDATE fingerprint=${fingerprint}`;
      },
      async consumePreview(fingerprint) {
        return await tx.$executeRaw`DELETE FROM crm_customer_handoff_previews
          WHERE tenant_id=${tenantId} AND customer_id=${customerId} AND actor_id=${actorId} AND fingerprint=${fingerprint}` === 1;
      },
      async original(operationId) {
        const [row] = await tx.$queryRaw<Array<{ actorId: string; fingerprint: string; customerId: string; result: unknown }>>`
          SELECT actor_id AS actorId,fingerprint,customer_id AS customerId,result FROM crm_customer_handoff_operations
          WHERE tenant_id=${tenantId} AND operation_id=${operationId}`;
        if (!row) return;
        const receipt = CrmCustomerHandoffReceiptSchema.parse(json(row.result));
        if (receipt.operationId !== operationId || receipt.customerId !== row.customerId) throw new CrmError("state_conflict", "客户交接原收据不一致");
        return { actorId: row.actorId, fingerprint: row.fingerprint, receipt };
      },
      async commit(state, plan, acceptedMembers, receipt, fingerprint) {
        const changes: Array<{ kind: "customer" | "opportunity" | "customer-task" | "opportunity-task"; id: string; revision: number;
          decision: string; previousOwnerId: string; ownerId: string; reason: string }> = [];
        const customer = CrmCustomerSchema.parse({ ...state.customer, ownerId: plan.customerOwnerId, revision: receipt.revision,
          updatedBy: actorId, updatedAt: receipt.at });
        const changed = await tx.$executeRaw`UPDATE crm_customers SET owner_id=${customer.ownerId},revision=${customer.revision},value=${JSON.stringify(customer)}
          WHERE tenant_id=${tenantId} AND id=${customerId} AND owner_id=${state.customer.ownerId} AND revision=${state.customer.revision} AND archived=FALSE`;
        if (changed !== 1) throw new CrmError("revision_conflict", "客户在交接提交前已变化");
        changes.push({ kind: "customer", id: customerId, revision: customer.revision, decision: "transferred",
          previousOwnerId: state.customer.ownerId, ownerId: customer.ownerId, reason: plan.reason });
        for (const opportunity of state.opportunities) {
          const choice = plan.opportunities.find(row => row.opportunityId === opportunity.id)!;
          if (opportunity.ownerId !== choice.ownerId) {
            const next = CrmOpportunityRecordSchema.parse({ ...opportunity, ownerId: choice.ownerId, revision: increment(opportunity.revision), updatedAt: receipt.at });
            const changed = await tx.$executeRaw`UPDATE crm_opportunities SET owner_id=${next.ownerId},revision=${next.revision},value=${JSON.stringify(next)},migration_preview_fingerprint=NULL
              WHERE tenant_id=${tenantId} AND customer_id=${customerId} AND id=${opportunity.id} AND owner_id=${opportunity.ownerId} AND revision=${opportunity.revision}`;
            if (changed !== 1) throw new CrmError("revision_conflict", "商机在交接提交前已变化");
            changes.push({ kind: "opportunity", id: opportunity.id, revision: next.revision, decision: "transferred",
              previousOwnerId: opportunity.ownerId, ownerId: next.ownerId, reason: plan.reason });
          }
          if (choice.ownerId === customer.ownerId) {
            await tx.$executeRaw`DELETE FROM crm_opportunity_customer_access WHERE tenant_id=${tenantId} AND opportunity_id=${opportunity.id}`;
          } else {
            const projection = state.scope.opportunities.find(row => row.id === opportunity.id)!;
            const recipient = acceptedMembers.find(row => row.id === choice.ownerId)!;
            const value = JSON.stringify({ contacts: projection.contacts.map(({ id, revision }) => ({ id, revision })),
              points: projection.points.map(({ id, contactId, revision }) => ({ id, contactId, revision })), personal: customer.kind === "person" });
            await tx.$executeRaw`INSERT INTO crm_opportunity_customer_access
              (tenant_id,opportunity_id,customer_id,customer_owner_id,opportunity_owner_id,assignment_revision,operation_id,granted_at,value)
              VALUES (${tenantId},${opportunity.id},${customerId},${customer.ownerId},${choice.ownerId},${recipient.assignmentRevision},${receipt.operationId},${new Date(receipt.at)},${value})
              ON DUPLICATE KEY UPDATE customer_id=${customerId},customer_owner_id=${customer.ownerId},opportunity_owner_id=${choice.ownerId},
                assignment_revision=${recipient.assignmentRevision},operation_id=${receipt.operationId},granted_at=${new Date(receipt.at)},value=${value}`;
          }
        }
        for (const task of state.customerTasks) {
          const choice = plan.tasks.find(row => row.kind === "customer" && row.taskId === task.id)!;
          if (choice.decision === "retain") continue;
          const transferred = choice.decision === "transfer";
          const next = CrmCustomerTaskSchema.parse({ ...task, assigneeId: transferred ? plan.customerOwnerId : task.assigneeId,
            revision: increment(task.revision), updatedAt: receipt.at, state: transferred ? "pending" : choice.decision,
            resolution: transferred ? undefined : { by: actorId, at: receipt.at, note: choice.note } });
          const changed = await tx.$executeRaw`UPDATE crm_customer_tasks SET assignee_id=${next.assigneeId},state=${next.state},revision=${next.revision},value=${JSON.stringify(next)}
            WHERE tenant_id=${tenantId} AND customer_id=${customerId} AND id=${task.id} AND assignee_id=${task.assigneeId} AND revision=${task.revision} AND state='pending'`;
          if (changed !== 1) throw new CrmError("revision_conflict", "客户待办在交接提交前已变化");
          const version = CrmCustomerTaskVersionSchema.parse({ task: next, action: transferred ? "transferred" : next.state,
            actorId, at: receipt.at, reason: transferred ? plan.reason : choice.note });
          await tx.$executeRaw`INSERT INTO crm_customer_task_versions (tenant_id,task_id,revision,value)
            VALUES (${tenantId},${task.id},${next.revision},${JSON.stringify(version)})`;
          changes.push({ kind: "customer-task", id: task.id, revision: next.revision, decision: choice.decision,
            previousOwnerId: task.assigneeId, ownerId: next.assigneeId, reason: transferred ? plan.reason : choice.note });
        }
        for (const task of state.opportunityTasks) {
          const choice = plan.tasks.find(row => row.kind === "opportunity" && row.taskId === task.id)!;
          if (choice.decision === "retain") continue;
          const transferred = choice.decision === "transfer", ownerId = plan.opportunities.find(row => row.opportunityId === task.opportunityId)!.ownerId;
          const next = CrmOpportunityTaskSchema.parse({ ...task, assigneeId: transferred ? ownerId : task.assigneeId,
            revision: increment(task.revision), updatedAt: receipt.at, state: transferred ? "pending" : choice.decision,
            resolution: transferred ? undefined : { by: actorId, at: receipt.at, note: choice.note } });
          const changed = await tx.$executeRaw`UPDATE crm_opportunity_tasks SET state=${next.state},revision=${next.revision},value=${JSON.stringify(next)}
            WHERE tenant_id=${tenantId} AND opportunity_id=${task.opportunityId} AND id=${task.id} AND revision=${task.revision} AND state='pending'`;
          if (changed !== 1) throw new CrmError("revision_conflict", "商机待办在交接提交前已变化");
          changes.push({ kind: "opportunity-task", id: task.id, revision: next.revision, decision: choice.decision,
            previousOwnerId: task.assigneeId, ownerId: next.assigneeId, reason: transferred ? plan.reason : choice.note });
        }
        const inserted = await tx.$executeRaw`INSERT INTO crm_customer_handoff_operations (tenant_id,operation_id,customer_id,actor_id,fingerprint,result,changes)
          VALUES (${tenantId},${receipt.operationId},${customerId},${actorId},${fingerprint},${JSON.stringify(receipt)},${JSON.stringify(changes)})`;
        if (inserted !== 1) throw new CrmError("state_conflict", "客户交接原收据未保存");
        await input.audit.recordCoreBusinessReceipt(tx, { tenantId, userId: actorId, coreId: CRM_CORE_ID, targetType: "crm-customer-handoff",
          targetId: customerId, operationId: receipt.operationId, revision: receipt.revision, fingerprint, state: "handed_over" });
      }
    };
    const result = await work(unit);
    for (const [id, expected] of members) {
      const current = await member(id, [...expected.permissions]);
      if (JSON.stringify(current) !== JSON.stringify(expected.member)) throw new CrmError("denied", "交接期间接收资格已变化");
    }
    await lease.revalidate();
    return result;
  }, { isolationLevel: "ReadCommitted" }) };
}
