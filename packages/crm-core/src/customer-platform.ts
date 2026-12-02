/** 客户基础权限沿原主体/成员/绑定租约。本人范围是当前明确支持的子集，不将组织/地点误当全租户。 */
import { isCoreVersionSupported, MemberCoreAssignmentSchema, type CoreBinding } from "@rental-os/core-contracts";
import { PlatformCoreAccess, type PlatformCoreBusinessAudit, type PlatformCoreTransaction } from "@rental-os/platform-core-host";
import { PlatformPrincipalAuthority } from "@rental-os/platform-server/principal";
import { hasEffectivePermission } from "@rental-os/platform-server/permission-match";
import { CRM_CORE_ID, CRM_DATA_READABLE, CRM_DATA_VERSION, CrmError } from "./contracts";
import type { CrmCustomerAccess, CrmCustomerExecutionRequest, CrmStoredCustomerReceipt } from "./customer-ports";

export function createCrmCustomerAuthority<Tx extends PlatformCoreTransaction>(input: {
  principals: PlatformPrincipalAuthority<Tx>; access: PlatformCoreAccess<Tx>; audit: PlatformCoreBusinessAudit<Tx>;
}) {
  return {
    async authorize(transaction: Tx, request: CrmCustomerExecutionRequest,
      resource: "customer" | "contact" | "contact-point" | "attachment" = "customer", additionalPermissions: readonly string[] = []):
    Promise<CrmCustomerAccess & { revalidate(): Promise<void> }> {
      if (!["read", "create", "update"].includes(request.action) || request.mutation !== (request.action !== "read")
        || !["business", "original_receipt"].includes(request.purpose) || request.purpose === "original_receipt" && request.action !== "read")
        throw new CrmError("denied", "CRM 客户操作不符合已登记动作");
      const lease = await input.principals.lock(transaction, request.principal, request.principal.tenantId);
      const permissions = ["crm:customer:read", `crm:${resource}:${request.action}`, `crm:${resource}:read`, ...additionalPermissions];
      let original: CoreBinding | undefined;
      const verify = async (again: boolean) => {
        const user = await lease.revalidate();
        if (user.isSaasAdmin || !["own", "all"].includes(user.dataScope)
          || permissions.some(permission => !hasEffectivePermission(user.permissions, permission)))
          throw new CrmError("denied", "当前账号缺少客户操作权限或可用的本人数据范围");
        if (request.purpose === "business") {
          await input.access.requireMember(transaction, user, CRM_CORE_ID);
          await input.access.requireBusinessAdmission(transaction, CRM_CORE_ID);
          if (request.action === "create") await input.access.requireNewBusiness(transaction, user.tenantId);
        } else if (resource !== "customer") {
          // 原收据在业务停用时仍可查，当前成员分配已撤回时立即拒绝。
          const rows = await transaction.$queryRaw<Array<{ state: string; revision: bigint | number; operationId: string }>>`
            SELECT state,revision,operation_id AS operationId FROM platform_member_core_assignments
            WHERE tenant_id=${user.tenantId} AND core_id=${CRM_CORE_ID} AND user_id=${user.id} FOR UPDATE`;
          const assignment = rows[0] && MemberCoreAssignmentSchema.parse({ ...rows[0], revision: Number(rows[0].revision),
            tenantId: user.tenantId, userId: user.id, coreId: CRM_CORE_ID });
          if (!assignment || assignment.state !== "assigned") throw new CrmError("denied", "当前成员无法读取联系人原结果");
        }
        const binding = await input.access.binding(transaction, { coreId: CRM_CORE_ID, tenantId: user.tenantId });
        if (!binding || binding.container || !isCoreVersionSupported(binding.dataVersion, CRM_DATA_READABLE)
          || resource === "contact" && !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.4" })
          || resource === "contact-point" && !isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.5" })
          || resource === "attachment" && binding.dataVersion !== CRM_DATA_VERSION
          || again && (!original || original.bindingId !== binding.bindingId || original.revision !== binding.revision || original.dataVersion !== binding.dataVersion))
          throw new CrmError("denied", "CRM 原绑定已变化或数据版本不可读");
        original = binding;
        // 当前会话租约在Core校验后再次检查，时间到期不能因已持行锁而继续释放资料。
        const current = await lease.revalidate();
        if (current.isSaasAdmin || current.dataScope !== user.dataScope
          || permissions.some(permission => !hasEffectivePermission(current.permissions, permission)))
          throw new CrmError("denied", "CRM 客户授权已变化");
        return current;
      };
      const user = await verify(false);
      return { tenantId: user.tenantId, userId: user.id, scope: "own", revalidate: async () => { await verify(true); } };
    },
    audit(transaction: Tx, receipt: CrmStoredCustomerReceipt): Promise<void> {
      return input.audit.recordCoreBusinessReceipt(transaction, { tenantId: receipt.tenantId, userId: receipt.actorId,
        coreId: CRM_CORE_ID, targetType: "crm-customer", targetId: receipt.customerId, operationId: receipt.operationId,
        revision: receipt.revision, fingerprint: receipt.fingerprint, state: receipt.action });
    }
  };
}
