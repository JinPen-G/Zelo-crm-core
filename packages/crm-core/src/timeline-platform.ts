/** CRM当前成员/客户主关联与原会话或正式自动化委托共用同一授权；不伪造登录身份。 */
import { isCoreVersionSupported, type CoreBinding } from "@rental-os/core-contracts";
import { ForbiddenException } from "@nestjs/common";
import { PlatformCoreAccess, type PlatformCoreTransaction, type PlatformCoreBusinessAudit, type PlatformCoreUsers } from "@rental-os/platform-core-host";
import { PlatformPrincipalAuthority } from "@rental-os/platform-server/principal";
import { hasEffectivePermission } from "@rental-os/platform-server/permission-match";
import { withAutomationDelegate, type AutomationIdentityReader } from "@rental-os/platform-server/automation";
import type { SystemUserRow } from "@rental-os/platform-contracts";
import type { CollaborationObjectParticipant } from "@rental-os/core-contracts/collaboration";
import { CRM_CORE_ID, CRM_CORE_VERSION, CRM_DATA_READABLE, CrmError } from "./contracts";
import { MysqlCrmCustomerRepository } from "./customer-mysql";
import type { CrmTimelineMysqlAuthority } from "./timeline-mysql";
import type { CrmTimelineContext, CrmTimelineRequest } from "./timeline-service";
import { lockCrmServiceMember } from "./collaboration-services";

export function createCrmTimelineAuthority<Tx extends PlatformCoreTransaction>(input: {
  principals: PlatformPrincipalAuthority<Tx>; users: PlatformCoreUsers<Tx> & AutomationIdentityReader<Tx>; access: PlatformCoreAccess<Tx>;
  audit: PlatformCoreBusinessAudit<Tx>;
  participants?: {
    confirmSource(transaction: Tx, request: CrmTimelineRequest, command: Parameters<CrmTimelineContext["confirmSource"]>[0]): ReturnType<CrmTimelineContext["confirmSource"]>;
    confirmFollowUp(transaction: Tx, request: CrmTimelineRequest, command: Parameters<CrmTimelineContext["confirmFollowUp"]>[0]): Promise<void>;
    observeSource(transaction: Tx, request: CrmTimelineRequest, source: Parameters<CrmTimelineContext["observeSource"]>[0]): Promise<void>;
    committed(transaction: Tx, request: CrmTimelineRequest, ...args: Parameters<CrmTimelineContext["committed"]>): Promise<void>;
  };
}) {
  const withUser = <T>(tx: Tx, request: CrmTimelineRequest, work: (user: SystemUserRow) => Promise<T>) => {
    if (request.principal.audience !== "operator") throw new CrmError("denied", "CRM仅接受运营主体");
    if (request.authentication === "automation") return withAutomationDelegate(tx, input.users, {
      tenantId: request.principal.tenantId, userId: request.principal.subjectId, audience: "operator" }, work);
    if (request.authentication !== "session") throw new CrmError("denied", "未知CRM身份路径");
    return (async () => { const lease = await input.principals.lock(tx, request.principal, request.principal.tenantId);
      const result = await work(lease.user); await lease.revalidate(); return result; })();
  };
  const validateMember = async (tx: Tx, member: { tenantId: string; userId: string }, purpose: CrmTimelineRequest["purpose"],
    action: CrmTimelineRequest["action"], user: SystemUserRow, permissions: readonly string[], original?: CoreBinding) => {
    if (user.tenantId !== member.tenantId || user.id !== member.userId || !user.isActive
      || user.mustChangePassword || user.isSaasAdmin || !["own", "all"].includes(user.dataScope)
      || permissions.some(permission => !hasEffectivePermission(user.permissions, permission)))
      throw new CrmError("denied", "CRM当前成员或动作/字段权限不足");
    if (purpose === "business") {
      await input.access.requireMember(tx, user, CRM_CORE_ID); await input.access.requireBusinessAdmission(tx, CRM_CORE_ID);
      if (action !== "read") await input.access.requireNewBusiness(tx, user.tenantId);
    } else {
      if (purpose !== "original_receipt" || action !== "read") throw new CrmError("denied", "原结果用途不能新增业务");
      const assignments = await tx.$queryRaw<Array<{ state: string }>>`SELECT state FROM platform_member_core_assignments
        WHERE tenant_id=${user.tenantId} AND core_id=${CRM_CORE_ID} AND user_id=${user.id} FOR UPDATE`;
      if (assignments[0]?.state !== "assigned") throw new CrmError("denied", "CRM原结果读取成员资格已撤回");
    }
    const binding = await input.access.binding(tx, { tenantId: user.tenantId, coreId: CRM_CORE_ID });
    if (!binding || binding.container || !isCoreVersionSupported(binding.dataVersion, CRM_DATA_READABLE)
      || original && (binding.bindingId !== original.bindingId || binding.revision !== original.revision || binding.dataVersion !== original.dataVersion))
      throw new CrmError("denied", "CRM原绑定或数据版本已变化");
    return binding;
  };
  const validate = (tx: Tx, request: CrmTimelineRequest, user: SystemUserRow, permissions: readonly string[], original?: CoreBinding) =>
    validateMember(tx, { tenantId: request.principal.tenantId, userId: request.principal.subjectId }, request.purpose, request.action, user, permissions, original);
  const authority: CrmTimelineMysqlAuthority<Tx> = {
    withCurrent: (tx, request, work) => withUser(tx, request, async user => {
      const permissions = ["crm:customer:read", "crm:activity:read", "crm:task:read",
        ...(request.action === "activity.recordService" ? ["crm:activity:record"] : request.action === "task.createFollowUp" ? ["crm:task:create"] : [])];
      const binding = await validate(tx, request, user, permissions);
      const result = await work({ tenantId: user.tenantId, userId: user.id });
      const current = await input.users.findUserByIdInMysqlTransaction(user.id, tx);
      if (!current) throw new CrmError("denied", "当前CRM成员不可用");
      await validate(tx, request, current, permissions, binding); return result;
    }),
    audit: (tx, receipt) => input.audit.recordCoreBusinessReceipt(tx, { tenantId: receipt.tenantId, userId: receipt.actorId,
      coreId: CRM_CORE_ID, targetType: receipt.action === "activity.recordService" ? "crm-activity" : "crm-task",
      targetId: receipt.objectId, operationId: receipt.operationId, fingerprint: receipt.fingerprint, revision: receipt.revision, state: receipt.action }),
    context: (tx, request, access) => ({
      confirmSource: command => {
        if (!input.participants) throw new CrmError("state_conflict", "当前宿主没有原服务完成事实参加者");
        return input.participants.confirmSource(tx, request, command);
      },
      observeSource: source => {
        if (!input.participants) throw new CrmError("denied", "当前宿主没有来源对象观察参加者");
        return input.participants.observeSource(tx, request, source);
      },
      confirmFollowUp: command => {
        if (!input.participants) throw new CrmError("denied", "当前宿主没有原协作跟进参加者");
        return input.participants.confirmFollowUp(tx, request, command);
      },
      committed: (receipt, object) => input.participants?.committed(tx, request, receipt, object) ?? Promise.resolve(),
      assertAssignee: async (customerId, assigneeId) => {
        // 本片只使用本人客户/本人跟进；不是把owner字段当作跨成员授权。
        if (assigneeId !== access.userId) throw new CrmError("denied", "本场景仅可分派给当前获权客户负责人");
        const user = await input.users.findUserByIdInMysqlTransaction(assigneeId, tx);
        if (!user) throw new CrmError("denied", "跟进接收人不存在");
        await validate(tx, request, user, ["crm:customer:read", "crm:task:process"]);
        const customer = await new MysqlCrmCustomerRepository(tx, access.tenantId,
          async () => { throw new Error("timeline_no_customer_write"); }).customer(customerId, assigneeId);
        if (!customer || customer.archived) throw new CrmError("denied", "接收人不具备客户主关联范围");
      }
    })
  };
  const objects: CollaborationObjectParticipant<Tx> = { coreId: CRM_CORE_ID, implementationVersion: CRM_CORE_VERSION, objectType: "customer",
    withObject: (tx, request, work) => {
      const principal = { tenantId: request.actor.tenantId, subjectId: request.actor.userId, audience: "operator" as const };
      const command: CrmTimelineRequest = { principal, action: "read", purpose: request.purpose, authentication: "automation" };
      // 管理会话调用者在公共外层持有原会话租约；这里重核同一用户的正式账号事实。
      return withUser(tx, command, async user => {
        const permissions = ["crm:customer:read", ...(request.intent === "link" ? ["crm:customer:link"] : []),
          ...(request.fields.includes("name") ? ["crm:customer-field-name:read"] : [])];
        if (request.fields.some(field => field !== "name" && field !== "kind" && field !== "lifecycle"))
          throw new CrmError("denied", "未声明的客户字段投影");
        const binding = await validate(tx, command, user, permissions);
        const customer = await new MysqlCrmCustomerRepository(tx, user.tenantId,
          async () => { throw new Error("collaboration_no_customer_write"); }).customer(request.reference.objectId, user.id);
        if (!customer || request.reference.coreId !== CRM_CORE_ID || request.reference.objectType !== "customer"
          || request.reference.container || customer.tenantId !== request.reference.tenantId
          || request.purpose === "business" && request.intent !== "read"
            && (customer.archived || String(customer.revision) !== request.reference.revision))
          throw new CrmError("denied", "客户引用已变化或不在当前主关联范围");
        const fields = Object.fromEntries(request.fields.map(field => [field, customer[field as "name" | "kind" | "lifecycle"]]));
        const result = await work({ reference: { ...request.reference, revision: String(customer.revision) }, fields });
        const current = await input.users.findUserByIdInMysqlTransaction(user.id, tx);
        if (!current) throw new CrmError("denied", "当前CRM成员不可用");
        await validate(tx, command, current, permissions, binding); return result;
      }).catch(error => {
        if (error instanceof CrmError && ["denied", "not_found"].includes(error.code))
          throw new ForbiddenException("CRM当前对象或字段不可读");
        throw error;
      });
    }
  };
  const serviceReads = {
    async withCustomer<T>(tx: Tx, member: { tenantId: string; userId: string }, customerId: string,
      purpose: CrmTimelineRequest["purpose"], work: () => Promise<T>): Promise<T> {
      const user = await lockCrmServiceMember(tx, input.users, member);
      const permissions = ["crm:customer:read", "crm:activity:read", "crm:task:read"];
      const binding = await validateMember(tx, member, purpose, "read", user, permissions);
      const customer = await new MysqlCrmCustomerRepository(tx, member.tenantId,
        async () => { throw new Error("service_customer_read_only"); }).customer(customerId, member.userId);
      if (!customer || purpose === "business" && customer.archived) throw new CrmError("denied", "服务负责人没有当前客户主关联范围");
      const result = await work();
      await validateMember(tx, member, purpose, "read", await lockCrmServiceMember(tx, input.users, member), permissions, binding);
      return result;
    }
  };
  return { authority, objects, serviceReads };
}
