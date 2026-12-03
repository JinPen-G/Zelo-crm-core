/** 客户基础权限沿原主体/成员/绑定租约。本人范围是当前明确支持的子集，不将组织/地点误当全租户。 */
import { isCoreVersionSupported, MemberCoreAssignmentSchema, type CoreBinding } from "@rental-os/core-contracts";
import { PlatformCoreAccess, type PlatformCoreBusinessAudit, type PlatformCoreTransaction } from "@rental-os/platform-core-host";
import { PlatformPrincipalAuthority } from "@rental-os/platform-server/principal";
import { hasEffectivePermission } from "@rental-os/platform-server/permission-match";
import { CRM_CORE_ID, CRM_DATA_READABLE, CrmError } from "./contracts";
import type { CrmCustomerAccess, CrmCustomerExecutionRequest, CrmCustomerProfileRead, CrmStoredCustomerReceipt } from "./customer-ports";
import type { SystemUserRow } from "@rental-os/platform-contracts";
import type { CrmHistoryCategory } from "./customer-history-contracts";

type OpportunityOperation = {
  action: CrmCustomerExecutionRequest["action"]; permission: string; dataVersion: string;
  explicit?: boolean; readRelationships?: boolean;
};
const opportunityOperations: Record<NonNullable<CrmCustomerExecutionRequest["opportunityLifecycle"]>, OpportunityOperation> = {
  close: { action: "update", permission: "close", dataVersion: "0.1.10" },
  "close-with-files": { action: "update", permission: "close", dataVersion: "0.1.14" },
  tasks: { action: "read", permission: "read", dataVersion: "0.1.15" },
  "task-create": { action: "create", permission: "read", dataVersion: "0.1.15" },
  "task-process": { action: "update", permission: "read", dataVersion: "0.1.15" },
  "attachment-opportunity": { action: "read", permission: "read", dataVersion: "0.1.14" },
  reopen: { action: "update", permission: "reopen", dataVersion: "0.1.10" },
  history: { action: "read", permission: "read", dataVersion: "0.1.10" },
  "migration-preview": { action: "read", permission: "migrate", dataVersion: "0.1.11", explicit: true },
  migrate: { action: "update", permission: "migrate", dataVersion: "0.1.11", explicit: true },
  board: { action: "read", permission: "read", dataVersion: "0.1.13" },
  stakeholders: { action: "read", permission: "read", dataVersion: "0.1.12", readRelationships: true },
  "stakeholder-edit": { action: "update", permission: "stakeholder-edit", dataVersion: "0.1.12", explicit: true, readRelationships: true }
};

export function createCrmCustomerAuthority<Tx extends PlatformCoreTransaction>(input: {
  principals: PlatformPrincipalAuthority<Tx>; access: PlatformCoreAccess<Tx>; audit: PlatformCoreBusinessAudit<Tx>;
}) {
  return {
    async authorize(transaction: Tx, request: CrmCustomerExecutionRequest,
      resource: "customer" | "contact" | "contact-point" | "attachment" | "access" | "opportunity" | "activity" | "task" = "customer", additionalPermissions: readonly string[] = []):
    Promise<CrmCustomerAccess & { revalidate(): Promise<void> }> {
      if (!["read", "create", "update"].includes(request.action) || request.mutation !== (request.action !== "read")
        || !["business", "original_receipt"].includes(request.purpose) || request.purpose === "original_receipt" && request.action !== "read")
        throw new CrmError("denied", "CRM 客户操作不符合已登记动作");
      const lease = await input.principals.lock(transaction, request.principal, request.principal.tenantId);
      if (request.customerHandoff && (resource !== "customer" || request.action === "create"))
        throw new CrmError("denied", "客户交接必须使用原交接授权入口");
      if (request.customerHistory && (resource !== "customer" || request.action !== "read" || request.purpose !== "business"))
        throw new CrmError("denied", "时间线必须使用当前客户业务读取资格");
      if (request.taskReminderInbox && (resource !== "customer" || request.action !== "read" || request.purpose !== "business"))
        throw new CrmError("denied", "提醒必须使用当前客户和待办读取资格");
      if (request.activityAttachment && (resource !== "activity" || request.action !== "read" || request.purpose !== "business"))
        throw new CrmError("denied", "活动附件必须使用当前活动读取资格");
      const historyCategories = (user: SystemUserRow): CrmHistoryCategory[] | undefined => {
        if (!request.customerHistory && !request.taskReminderInbox && !request.activityAttachment) return;
        const result: CrmHistoryCategory[] = ["customer"];
        if (hasEffectivePermission(user.permissions, "crm:activity:read")) result.push("activity");
        if (hasEffectivePermission(user.permissions, "crm:task:read")) result.push("task");
        if (hasEffectivePermission(user.permissions, "crm:opportunity:read")) result.push("opportunity");
        if (result.includes("activity") && result.includes("task")) result.push("service");
        return result;
      };
      const lifecycle = request.opportunityLifecycle;
      const operation = lifecycle !== undefined && Object.hasOwn(opportunityOperations, lifecycle) ? opportunityOperations[lifecycle] : undefined;
      if (lifecycle !== undefined && (!operation || resource !== "opportunity" || request.purpose !== "business" || request.action !== operation.action))
        throw new CrmError("denied", "CRM 商机操作与授权入口不匹配");
      if (request.opportunityTaskPlan && lifecycle !== "close" && lifecycle !== "close-with-files")
        throw new CrmError("denied", "关单待办计划与当前操作不匹配");
      if (request.taskProcess && (resource !== "task" || request.action !== "update" || request.purpose !== "business"))
        throw new CrmError("denied", "客户待办处置与当前操作不匹配");
      const action = request.customerHandoff ? "transfer" : request.taskProcess ? "process" : operation?.permission ?? request.action, permissionCode = `crm:${resource}:${action}`;
      const permissions = ["crm:customer:read", ...(resource === "access" ? ["crm:access:manage"] :
        [permissionCode, `crm:${resource}:read`]), ...additionalPermissions,
        ...(request.taskReminderInbox ? ["crm:task:read"] : []),
        ...(operation?.readRelationships ? ["crm:contact:read", "crm:contact-point:read"] : []),
        ...(lifecycle === "close-with-files" ? ["crm:attachment:read"] : []),
        ...(request.opportunityTaskPlan || lifecycle === "task-create" || lifecycle === "task-process" || lifecycle === "tasks" ? ["crm:task:read"] : []),
        ...(request.opportunityTaskPlan || lifecycle === "task-create" || lifecycle === "task-process" ? ["crm:task:process"] : []),
        ...(lifecycle === "task-create" ? ["crm:task:create"] : []),
        ...(request.customerHandoff ? ["crm:opportunity:transfer", ...(request.purpose === "business"
          ? ["crm:opportunity:read", "crm:contact:read", "crm:contact-point:read", "crm:task:read", "crm:task:process"] : [])] : [])];
      const hasPermissions = (user: SystemUserRow) => permissions.every(permission =>
        (operation?.explicit && permission === permissionCode || request.customerHandoff && ["crm:customer:transfer", "crm:opportunity:transfer"].includes(permission)) ? user.permissions.includes(permission)
          : hasEffectivePermission(user.permissions, permission));
      const canManageGrants = (user: SystemUserRow) => resource !== "access" || (user.permissions.includes("crm:access:manage")
        && (user.isPlatformAdmin || user.dataScope === "all" && hasEffectivePermission(user.permissions, "system:user:manage")));
      const profile = (user: SystemUserRow, binding: CoreBinding): CrmCustomerProfileRead | undefined => {
        if ((resource !== "customer" && resource !== "access") || resource === "customer" && request.action !== "read" && !request.customerHandoff || request.purpose !== "business"
          || !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.7" })) return;
        return user.dataScope === "all" && user.permissions.includes("crm:customer:read-tenant") ? "tenant" : "shared";
      };
      let original: CoreBinding | undefined;
      const verify = async (again: boolean) => {
        const user = await lease.revalidate();
        if (user.isSaasAdmin || !["own", "all"].includes(user.dataScope)
          || !canManageGrants(user) || !hasPermissions(user))
          throw new CrmError("denied", "当前账号缺少客户操作权限或可用的本人数据范围");
        if (request.purpose === "business") {
          await input.access.requireMember(transaction, user, CRM_CORE_ID);
          await input.access.requireBusinessAdmission(transaction, CRM_CORE_ID);
          // 已有客户/商机的活动和待办是存量跟进，HTTP 同样登记为普通业务。
          if (request.action === "create" && resource !== "activity" && resource !== "task" && lifecycle !== "task-create")
            await input.access.requireNewBusiness(transaction, user.tenantId);
        } else if (resource !== "customer" || request.customerHandoff) {
          // 原收据在业务停用时仍可查，当前成员分配已撤回时立即拒绝。
          const rows = await transaction.$queryRaw<Array<{ state: string; revision: bigint | number; operationId: string }>>`
            SELECT state,revision,operation_id AS operationId FROM platform_member_core_assignments
            WHERE tenant_id=${user.tenantId} AND core_id=${CRM_CORE_ID} AND user_id=${user.id} FOR UPDATE`;
          const assignment = rows[0] && MemberCoreAssignmentSchema.parse({ ...rows[0], revision: Number(rows[0].revision),
            tenantId: user.tenantId, userId: user.id, coreId: CRM_CORE_ID });
          if (!assignment || assignment.state !== "assigned") throw new CrmError("denied", "当前成员无法读取 CRM 原结果");
        }
        const binding = await input.access.binding(transaction, { coreId: CRM_CORE_ID, tenantId: user.tenantId });
        if (!binding || binding.container || !isCoreVersionSupported(binding.dataVersion, CRM_DATA_READABLE)
          || resource === "contact" && !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.4" })
          || resource === "contact-point" && !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.5" })
          || resource === "attachment" && !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.6" })
          || resource === "access" && !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.7" })
          || resource === "activity" && !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.16" })
          || resource === "task" && !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.17" })
          || request.customerHistory && !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.17" })
          || request.taskReminderInbox && !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.18" })
          || request.customerHandoff && !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.19" })
          || resource === "opportunity" && !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.9" })
          || operation && !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: request.opportunityTaskPlan ? "0.1.15" : operation.dataVersion })
          || again && (!original || original.bindingId !== binding.bindingId || original.revision !== binding.revision || original.dataVersion !== binding.dataVersion))
          throw new CrmError("denied", "CRM 原绑定已变化或数据版本不可读");
        original = binding;
        // 当前会话租约在Core校验后再次检查，时间到期不能因已持行锁而继续释放资料。
        const current = await lease.revalidate();
        if (current.isSaasAdmin || current.dataScope !== user.dataScope
          || !canManageGrants(current) || !hasPermissions(current))
          throw new CrmError("denied", "CRM 客户授权已变化");
        const explicit = (action: string) => current.permissions.includes(`crm:opportunity:${action}`);
        const opportunityFields = resource === "opportunity" ? {
          readAmount: explicit("amount-read"), writeAmount: explicit("amount-read") && explicit("amount-write"),
          readProbability: explicit("probability-read"), overrideProbability: explicit("probability-read") && explicit("probability-override"),
          redirectStage: explicit("stage-redirect")
        } : undefined;
        return { user: current, profileRead: profile(current, binding), opportunityFields, historyCategories: historyCategories(current),
          opportunityProjections: isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.19" }),
          leadContactPoints: isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.21" }),
          handoffTenant: Boolean(request.customerHandoff && current.dataScope === "all" && current.permissions.includes("crm:customer:read-tenant")
            && current.permissions.includes("crm:opportunity:transfer-tenant")) };
      };
      const { user, profileRead, opportunityFields, historyCategories: categories, opportunityProjections, handoffTenant, leadContactPoints } = await verify(false);
      return { tenantId: user.tenantId, userId: user.id, scope: "own", profileRead, opportunityFields, historyCategories: categories,
        opportunityProjections, handoffTenant, leadContactPoints, revalidate: async () => {
        const current = await verify(true);
        if (current.profileRead !== profileRead || JSON.stringify(current.opportunityFields) !== JSON.stringify(opportunityFields)
          || JSON.stringify(current.historyCategories) !== JSON.stringify(categories) || current.handoffTenant !== handoffTenant
          || current.opportunityProjections !== opportunityProjections || current.leadContactPoints !== leadContactPoints)
          throw new CrmError("denied", "CRM 可访问范围已变化");
      } };
    },
    audit(transaction: Tx, receipt: CrmStoredCustomerReceipt): Promise<void> {
      return input.audit.recordCoreBusinessReceipt(transaction, { tenantId: receipt.tenantId, userId: receipt.actorId,
        coreId: CRM_CORE_ID, targetType: "crm-customer", targetId: receipt.customerId, operationId: receipt.operationId,
        revision: receipt.revision, fingerprint: receipt.fingerprint, state: receipt.action });
    }
  };
}
