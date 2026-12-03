/** 线索复用原身份、成员、准入与绑定。公海及租户范围分别需要显式权限，不继承客户共享。 */
import { isCoreVersionSupported, MemberCoreAssignmentSchema, type CoreBinding } from "@rental-os/core-contracts";
import { PlatformCoreAccess, type PlatformCoreTransaction } from "@rental-os/platform-core-host";
import { PlatformPrincipalAuthority } from "@rental-os/platform-server/principal";
import { hasEffectivePermission } from "@rental-os/platform-server/permission-match";
import type { SystemUserRow } from "@rental-os/platform-contracts";
import { CRM_CORE_ID, CRM_DATA_READABLE, CrmError } from "./contracts";
import type { CrmLeadAccess, CrmLeadRequest } from "./lead-ports";

export function createCrmLeadAuthority<Tx extends PlatformCoreTransaction>(input: {
  principals: PlatformPrincipalAuthority<Tx>; access: PlatformCoreAccess<Tx>;
}) {
  return { async authorize(tx: Tx, request: CrmLeadRequest): Promise<CrmLeadAccess & { revalidate(): Promise<void> }> {
    if (request.principal.audience !== "operator" || request.purpose === "original_receipt" && request.action !== "read")
      throw new CrmError("denied", "线索动作与原身份或收据用途不一致");
    const actions = ["read", "create", "update", "follow", "invalidate", "restore", "assign", "return-pool", "pool-read", "claim", "convert"];
    if (!actions.includes(request.action) || !["business", "original_receipt"].includes(request.purpose))
      throw new CrmError("denied", "线索动作未登记");
    if (request.contactPoint && (!["read", "create", "update"].includes(request.contactPoint.action)
      || request.action !== (request.contactPoint.action === "read" ? "read" : "update")
      || request.purpose === "original_receipt" && request.contactPoint.action !== "read"
      || request.contactPoint.wideDenial && request.contactPoint.action !== "update"))
      throw new CrmError("denied", "线索联系方式用途不一致");
    if (request.contactPath && (request.action !== "follow" || request.purpose !== "business" || request.contactPoint))
      throw new CrmError("denied", "联系路径只用于当前线索跟进资格核定");
    if (request.conversion && (!["read", "convert"].includes(request.action) || request.contactPoint || request.contactPath)
      || request.action === "convert" && !request.conversion)
      throw new CrmError("denied", "转化用途与当前线索动作不一致");
    if (request.taskDisposition && (!["invalidate", "assign", "return-pool", "restore"].includes(request.action) || request.purpose !== "business"))
      throw new CrmError("denied", "待办方案只用于明确的线索状态或归属变更");
    if (request.task && (!["read", "create", "update", "process"].includes(request.task.action) || request.action !== "read"
      || request.purpose === "original_receipt" && request.task.action !== "read")
      || request.activity && (!["read", "create", "update"].includes(request.activity.action) || request.action !== "read"
        || request.purpose === "original_receipt" && request.activity.action !== "read")
      || request.attachment && (!["read", "upload", "download", "detach"].includes(request.attachment.action) || request.action !== "read"
        || request.purpose !== "business")
      || [request.task, request.activity, request.conversion, request.contactPoint, request.contactPath, request.taskDisposition].filter(Boolean).length > 1
      || request.attachment && (request.task || request.conversion || request.contactPoint || request.contactPath || request.taskDisposition))
      throw new CrmError("denied", "线索活动、待办或附件用途不一致");
    const lease = await input.principals.lock(tx, request.principal, request.principal.tenantId);
    const explicit = (user: SystemUserRow, action: string) => user.permissions.includes(`crm:lead:${action}`);
    const effective = (user: SystemUserRow, action: string) => hasEffectivePermission(user.permissions, `crm:lead:${action}`);
    const flags = (user: SystemUserRow): CrmLeadAccess => {
      const readTenant = user.dataScope === "all" && explicit(user, "read-tenant"), assign = explicit(user, "assign");
      return { tenantId: user.tenantId, userId: user.id, readTenant, assign, assignTenant: readTenant && assign && explicit(user, "assign-tenant"),
        readPool: explicit(user, "pool-read"), claim: explicit(user, "pool-read") && explicit(user, "claim")
          && effective(user, "update") && effective(user, "follow"), returnPool: explicit(user, "return-pool"),
        contactPointsAvailable: Boolean(binding && isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.21" })
          && hasEffectivePermission(user.permissions, "crm:lead-contact-point:read")),
        leadTasksAvailable: Boolean(binding && isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.23" })),
        leadTaskDispositionAvailable: Boolean(binding && isCoreVersionSupported(binding.dataVersion, { ...CRM_DATA_READABLE, minInclusive: "0.1.24" })) };
    };
    const permissions = (user: SystemUserRow) => {
      if (!effective(user, "read")) return false;
      if (request.contactPoint && (!hasEffectivePermission(user.permissions, "crm:lead-contact-point:read")
        || !hasEffectivePermission(user.permissions, `crm:lead-contact-point:${request.contactPoint.action}`)
        || request.contactPoint.wideDenial && !user.permissions.includes("crm:lead-contact-point:scope-denial"))) return false;
      if (request.contactPath && !hasEffectivePermission(user.permissions, "crm:lead-contact-point:read")) return false;
      if (request.task && !["read", request.task.action, ...(request.task.action === "create" ? ["process"] : [])]
        .every(action => hasEffectivePermission(user.permissions, `crm:task:${action}`))) return false;
      if (request.taskDisposition && !["read", "process"].every(action => hasEffectivePermission(user.permissions, `crm:task:${action}`))) return false;
      if (request.activity && !["read", request.activity.action].every(action => hasEffectivePermission(user.permissions, `crm:activity:${action}`))) return false;
      if (request.attachment && !["read", request.attachment.action].every(action => hasEffectivePermission(user.permissions, `crm:attachment:${action}`))) return false;
      if (["assign", "claim", "pool-read", "return-pool"].includes(request.action) && !explicit(user, request.action)) return false;
      if (!effective(user, request.action) || request.action === "restore" && !explicit(user, "assign")) return false;
      return request.action !== "claim" || flags(user).claim;
    };
    let binding: CoreBinding | undefined;
    const verify = async (again: boolean) => {
      const user = await lease.revalidate();
      if (user.isSaasAdmin || !["own", "all"].includes(user.dataScope) || !permissions(user))
        throw new CrmError("denied", "当前账号缺少线索操作权限或可用范围");
      if (request.purpose === "business") {
        await input.access.requireMember(tx, user, CRM_CORE_ID);
        await input.access.requireBusinessAdmission(tx, CRM_CORE_ID);
        if (request.action === "create" || request.contactPoint?.action === "create") await input.access.requireNewBusiness(tx, user.tenantId);
      } else {
        const [row] = await tx.$queryRaw<Array<{ state: string; revision: number | bigint; operationId: string }>>`
          SELECT state,revision,operation_id AS operationId FROM platform_member_core_assignments
          WHERE tenant_id=${user.tenantId} AND core_id=${CRM_CORE_ID} AND user_id=${user.id} FOR UPDATE`;
        const assignment = row && MemberCoreAssignmentSchema.parse({ ...row, revision: Number(row.revision),
          tenantId: user.tenantId, userId: user.id, coreId: CRM_CORE_ID });
        if (!assignment || assignment.state !== "assigned") throw new CrmError("denied", "当前成员不能核对 CRM 线索原结果");
      }
      const current = await input.access.binding(tx, { coreId: CRM_CORE_ID, tenantId: user.tenantId });
      if (!current || current.container || !isCoreVersionSupported(current.dataVersion,
        { ...CRM_DATA_READABLE, minInclusive: request.taskDisposition ? "0.1.24" : request.task || request.activity || request.attachment ? "0.1.23"
          : request.conversion ? "0.1.22" : request.contactPoint || request.contactPath ? "0.1.21" : "0.1.20" })
        || again && (!binding || binding.bindingId !== current.bindingId || binding.revision !== current.revision || binding.dataVersion !== current.dataVersion))
        throw new CrmError("denied", "当前 CRM 绑定尚未提供线索数据或已经变化");
      binding = current;
      const final = await lease.revalidate();
      if (final.isSaasAdmin || final.dataScope !== user.dataScope || !permissions(final)) throw new CrmError("denied", "线索授权已变化");
      return flags(final);
    };
    const access = await verify(false);
    return { ...access, revalidate: async () => {
      if (JSON.stringify(await verify(true)) !== JSON.stringify(access)) throw new CrmError("denied", "线索范围已变化，请重新读取");
    } };
  } };
}
