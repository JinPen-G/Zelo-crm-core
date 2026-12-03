/** 客户与所选商机、待办一次交接。历史快照不改写，未知结果沿本人原操作读取。 */
import type { CorePrincipal } from "@rental-os/core-contracts";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { CrmError, CrmIdSchema } from "./contracts";
import type { CrmCustomer } from "./customer-contracts";
import type { CrmOpportunityRecord } from "./opportunity-contracts";
import type { CrmCustomerTask } from "./customer-task-contracts";
import type { CrmOpportunityTask } from "./opportunity-task-contracts";
import {
  CommitCrmCustomerHandoffSchema, CrmCustomerHandoffPlanSchema, CrmCustomerHandoffPreviewSchema,
  CrmCustomerHandoffReceiptSchema, CrmCustomerHandoffScopeSchema,
  type CrmCustomerHandoffPlan, type CrmCustomerHandoffReceipt, type CrmCustomerHandoffScope
} from "./customer-handoff-contracts";

export interface CrmHandoffState {
  customer: CrmCustomer; opportunities: CrmOpportunityRecord[];
  customerTasks: CrmCustomerTask[]; opportunityTasks: CrmOpportunityTask[];
  scope: CrmCustomerHandoffScope; relationshipCount: number; pointCount: number;
}
export type CrmHandoffMember = { id: string; displayName: string; assignmentRevision: number; fingerprint: string };
export interface CrmCustomerHandoffUnit {
  state(): Promise<CrmHandoffState>;
  member(id: string, permissions: readonly string[]): Promise<CrmHandoffMember>;
  candidates(input: unknown): Promise<unknown>;
  preview(fingerprint: string): Promise<void>;
  consumePreview(fingerprint: string): Promise<boolean>;
  original(operationId: string): Promise<{ actorId: string; fingerprint: string; receipt: CrmCustomerHandoffReceipt } | undefined>;
  commit(state: CrmHandoffState, plan: CrmCustomerHandoffPlan, members: CrmHandoffMember[], receipt: CrmCustomerHandoffReceipt, fingerprint: string): Promise<void>;
}
export interface CrmCustomerHandoffExecution {
  run<T>(principal: CorePrincipal, customerId: string, purpose: "business" | "original_receipt",
    work: (unit: CrmCustomerHandoffUnit) => Promise<T>): Promise<T>;
}

function revision(current: number, expected: number) {
  if (current !== expected || current >= Number.MAX_SAFE_INTEGER) throw new CrmError("revision_conflict", "交接对象已变化，请重新预览");
}
export class CrmCustomerHandoffService {
  constructor(private readonly execution: CrmCustomerHandoffExecution, private readonly clock: () => Date = () => new Date()) {}
  private run<T>(principal: CorePrincipal, customerId: string, purpose: "business" | "original_receipt", work: (unit: CrmCustomerHandoffUnit) => Promise<T>) {
    CrmIdSchema.parse(customerId);
    if (principal.audience !== "operator") throw new CrmError("denied", "客户交接需要租户后台身份");
    return this.execution.run(principal, customerId, purpose, work);
  }
  scope(principal: CorePrincipal, customerId: string) {
    return this.run(principal, customerId, "business", async unit => CrmCustomerHandoffScopeSchema.parse((await unit.state()).scope));
  }
  candidates(principal: CorePrincipal, customerId: string, input: unknown) {
    return this.run(principal, customerId, "business", unit => unit.candidates(input));
  }
  private async resolve(unit: CrmCustomerHandoffUnit, principal: CorePrincipal, customerId: string, plan: CrmCustomerHandoffPlan) {
    const state = await unit.state(), customer = state.customer;
    revision(customer.revision, plan.expectedRevision);
    if (customer.archived) throw new CrmError("state_conflict", "已归档客户须先恢复后交接");
    const opportunityPlan = new Map(plan.opportunities.map(choice => [choice.opportunityId, choice]));
    const taskPlan = new Map(plan.tasks.map(choice => [`${choice.kind}:${choice.taskId}`, choice]));
    if (opportunityPlan.size !== state.opportunities.length || plan.opportunities.length !== state.opportunities.length
      || taskPlan.size !== state.customerTasks.length + state.opportunityTasks.length || taskPlan.size !== plan.tasks.length)
      throw new CrmError("revision_conflict", "须逐项确认所有当前商机及未完待办");
    if (customer.ownerId !== plan.customerOwnerId && state.scope.serviceHandoffRequired)
      throw new CrmError("state_conflict", "存在原服务跟进待办，请先通过其获权来源完成交接或处置");
    const requirements = new Map<string, Set<string>>();
    const requireMember = (id: string, permissions: string[]) => {
      const current = requirements.get(id) ?? new Set<string>();
      for (const permission of ["crm:customer:read", ...permissions]) current.add(permission);
      requirements.set(id, current);
    };
    requireMember(plan.customerOwnerId, ["crm:customer:update", ...(state.relationshipCount ? ["crm:contact:read"] : []),
      ...(state.pointCount ? ["crm:contact-point:read"] : [])]);
    let changes = customer.ownerId !== plan.customerOwnerId;
    const projectedOpportunities: string[] = [];
    for (const opportunity of state.opportunities) {
      const choice = opportunityPlan.get(opportunity.id);
      if (!choice) throw new CrmError("revision_conflict", "商机集合已变化，请重新预览");
      revision(opportunity.revision, choice.expectedRevision);
      const projection = state.scope.opportunities.find(row => row.id === opportunity.id)!;
      requireMember(choice.ownerId, ["crm:opportunity:read", "crm:opportunity:update",
        ...(projection.contacts.length ? ["crm:contact:read"] : []), ...(projection.points.length ? ["crm:contact-point:read"] : [])]);
      if (choice.ownerId !== plan.customerOwnerId) projectedOpportunities.push(opportunity.id);
      changes ||= choice.ownerId !== opportunity.ownerId;
    }
    const tasks = [...state.customerTasks.map(task => ({ kind: "customer" as const, task, ownerId: plan.customerOwnerId })),
      ...state.opportunityTasks.map(task => ({ kind: "opportunity" as const, task, ownerId: opportunityPlan.get(task.opportunityId)!.ownerId }))];
    for (const { kind, task, ownerId } of tasks) {
      const choice = taskPlan.get(`${kind}:${task.id}`);
      if (!choice) throw new CrmError("revision_conflict", "未完待办集合已变化，请重新预览");
      revision(task.revision, choice.expectedRevision);
      if (choice.decision === "retain" && task.assigneeId !== ownerId)
        throw new CrmError("state_conflict", "保留的待办在交接后无法办理，请选择转交、完成或取消");
      if (choice.decision === "retain" || choice.decision === "transfer") requireMember(ownerId, ["crm:task:read", "crm:task:process"]);
      changes ||= choice.decision !== "retain";
    }
    if (!changes) throw new CrmError("state_conflict", "交接方案没有归属或待办变更");
    const members: CrmHandoffMember[] = [];
    for (const [id, permissions] of [...requirements].sort(([left], [right]) => left.localeCompare(right)))
      members.push(await unit.member(id, [...permissions].sort()));
    const fingerprint = requestFingerprint([principal.tenantId, principal.subjectId, customerId, plan, state.scope,
      state.relationshipCount, state.pointCount, members]);
    return { state, members, fingerprint, projectedOpportunities };
  }
  preview(principal: CorePrincipal, customerId: string, input: unknown) {
    const plan = CrmCustomerHandoffPlanSchema.parse(input);
    return this.run(principal, customerId, "business", async unit => {
      const resolved = await this.resolve(unit, principal, customerId, plan);
      await unit.preview(resolved.fingerprint);
      return CrmCustomerHandoffPreviewSchema.parse({ scope: resolved.state.scope, plan, previewFingerprint: resolved.fingerprint,
        members: resolved.members.map(({ id, displayName }) => ({ id, displayName })), projectedOpportunities: resolved.projectedOpportunities });
    });
  }
  commit(principal: CorePrincipal, customerId: string, input: unknown) {
    const { operationId, previewFingerprint, ...plan } = CommitCrmCustomerHandoffSchema.parse(input);
    const fingerprint = requestFingerprint([principal.tenantId, principal.subjectId, customerId, { operationId, previewFingerprint, ...plan }]);
    return this.run(principal, customerId, "business", async unit => {
      // 成功交接会让原负责人失去客户读权，先查本人原收据，再决定是否读取新业务对象。
      const original = await unit.original(operationId);
      if (original) {
        if (original.actorId !== principal.subjectId || original.fingerprint !== fingerprint || original.receipt.customerId !== customerId)
          throw new CrmError("operation_conflict", "操作键已用于其他交接请求");
        return original.receipt;
      }
      const resolved = await this.resolve(unit, principal, customerId, plan);
      if (resolved.fingerprint !== previewFingerprint || !await unit.consumePreview(previewFingerprint))
        throw new CrmError("revision_conflict", "交接预览或接收资格已变化，请重新预览");
      const receipt = CrmCustomerHandoffReceiptSchema.parse({ operationId, customerId, revision: plan.expectedRevision + 1,
        action: "handed_over", at: this.clock().toISOString(),
        opportunityCount: resolved.state.opportunities.filter(row => plan.opportunities.find(choice => choice.opportunityId === row.id)!.ownerId !== row.ownerId).length,
        taskCount: plan.tasks.filter(choice => choice.decision !== "retain").length });
      await unit.commit(resolved.state, plan, resolved.members, receipt, fingerprint);
      return receipt;
    });
  }
  receipt(principal: CorePrincipal, customerId: string, operationId: string) {
    CrmIdSchema.parse(operationId);
    return this.run(principal, customerId, "original_receipt", async unit => {
      const original = await unit.original(operationId);
      return original?.actorId === principal.subjectId && original.receipt.customerId === customerId
        ? { status: "recorded" as const, receipt: original.receipt } : { status: "unavailable" as const };
    });
  }
}
