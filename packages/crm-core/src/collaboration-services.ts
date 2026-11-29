/** CRM原服务记录的服务身份投影。复用当前成员/客户与原事件事实，不调用人类或自动化写入入口。
 * 只提供出站连接器；服务期限、凭据、占用、不可变连接版本仍由公共原租约核验。 */
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { z } from "zod";
import type { PlatformCoreTransaction } from "@rental-os/platform-core-host";
import { CoreEventIdSchema, type CoreEventEnvelope } from "@rental-os/core-contracts/events";
import type { CoreServiceIdentityAuthority, CoreServiceOperationScope, CoreServiceOperationTarget, ServicePrincipal } from "@rental-os/core-contracts/service-identities";
import type { AutomationObservationPurpose } from "@rental-os/core-contracts/automation";
import type { AutomationIdentityReader } from "@rental-os/platform-server/automation";
import type { ServiceHttpOperation } from "@rental-os/platform-server/service-identities";
import type { WebhookConnector } from "@rental-os/platform-server/external-webhooks";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { CRM_CORE_ID, CrmIdSchema } from "./contracts";

type Member = { tenantId: string; userId: string };
/** 仅持有原Auth事实的锁；账号/角色解释沿同根身份仓储，不签发或冒充负责人会话。 */
export async function lockCrmServiceMember<Tx extends PlatformCoreTransaction>(tx: Tx, identities: AutomationIdentityReader<Tx>, member: Member) {
  if (!tx || "$transaction" in tx) throw new ForbiddenException("服务读取必须在原事务内");
  const tenants = await tx.$queryRaw<Array<{ status: string }>>`SELECT status FROM Tenant WHERE id=${member.tenantId} FOR UPDATE`;
  const users = await tx.$queryRaw<Array<{ roleId: string | null }>>`SELECT roleId FROM User WHERE tenantId=${member.tenantId} AND id=${member.userId} FOR UPDATE`;
  if (tenants.length !== 1 || tenants[0].status.toLowerCase() !== "active" || users.length !== 1) throw new ForbiddenException("服务负责人租户或账号不可用");
  const memberships = await tx.$queryRaw<Array<{ roleId: string }>>`SELECT roleId FROM UserRole WHERE userId=${member.userId} ORDER BY roleId FOR UPDATE`;
  const roles = new Set(memberships.map(row => row.roleId)); if (users[0].roleId) roles.add(users[0].roleId);
  for (const roleId of [...roles].sort()) {
    const current = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM Role WHERE tenantId=${member.tenantId} AND id=${roleId} FOR UPDATE`;
    if (current.length !== 1) throw new ForbiddenException("服务负责人角色已不可用");
    const permissions = await tx.$queryRaw<Array<{ permissionId: string }>>`SELECT permissionId FROM RolePermission WHERE roleId=${roleId} ORDER BY permissionId FOR UPDATE`;
    for (const row of permissions) await tx.$queryRaw`SELECT id FROM Permission WHERE id=${row.permissionId} FOR UPDATE`;
  }
  const user = await identities.findUserByIdInMysqlTransaction(member.userId, tx);
  if (!user || user.id !== member.userId || user.tenantId !== member.tenantId || !user.isActive || user.isSaasAdmin || user.mustChangePassword)
    throw new ForbiddenException("服务负责人当前身份不可用");
  return user;
}
const fields = ["collaborationId", "activityId", "customerRevision"] as const;
export const CrmServiceRecordedReadSchema = z.object({ eventId: CoreEventIdSchema, objectId: CrmIdSchema,
  fields: z.array(z.enum(fields)).max(fields.length), purpose: z.enum(["business", "original_receipt"]).default("business") }).strict();
export function createCrmCollaborationServices<Tx extends PlatformCoreTransaction>(input: {
  withCustomer<T>(tx: Tx, member: Member, customerId: string, purpose: AutomationObservationPurpose, work: () => Promise<T>): Promise<T>;
  readEvent(tx: Tx, principal: ServicePrincipal, id: string, purpose: AutomationObservationPurpose): Promise<CoreEventEnvelope>;
}) {
  const scopeValid = (scope: Readonly<CoreServiceOperationScope>) => {
    if (scope.coreId !== CRM_CORE_ID || scope.operation !== "service.recorded" || scope.version !== 1
      || scope.objects.mode !== "selected" || !scope.objects.ids.length || scope.fields.some(field => !fields.includes(field as typeof fields[number])))
      throw new ForbiddenException("CRM服务只开放已选客户的原服务记录字段");
  };
  const target = (objectId: string, selected: readonly string[], purpose: AutomationObservationPurpose): CoreServiceOperationTarget => ({
    coreId: CRM_CORE_ID, operation: "service.recorded", version: 1, objectId, fields: selected, purpose });
  const authority: CoreServiceIdentityAuthority<Tx> = { coreId: CRM_CORE_ID,
    operations: [{ id: "service.recorded", version: 1, fields }],
    async assertGrant(tx, request) {
      scopeValid(request.scope);
      if (request.scope.objects.mode !== "selected") throw new ForbiddenException();
      for (const userId of [...new Set([request.managerUserId, request.ownerUserId])].sort())
        for (const id of request.scope.objects.ids) await input.withCustomer(tx, { tenantId: request.tenantId, userId }, id, "business", async () => undefined);
    },
    async assertCurrent(tx, principal, scope, current) {
      scopeValid(scope);
      if (principal.kind !== "service" || principal.audience !== "service" || current.coreId !== CRM_CORE_ID
        || current.operation !== scope.operation || current.version !== scope.version || !current.objectId
        || !["business", "original_receipt"].includes(current.purpose) || current.fields.some(field => !scope.fields.includes(field))
        || scope.objects.mode !== "selected" || !scope.objects.ids.includes(current.objectId)) throw new ForbiddenException("CRM服务主体或范围不符");
      await input.withCustomer(tx, { tenantId: principal.tenantId, userId: principal.ownerUserId }, current.objectId, current.purpose, async () => undefined);
    }
  };
  const projection = (event: CoreEventEnvelope, selected: readonly string[]) => ({ coreId: CRM_CORE_ID, type: event.type, version: event.version,
    object: { type: event.object.objectType, id: event.object.objectId, revision: event.object.revision },
    payload: Object.fromEntries(selected.map(field => [field, event.payload[field]])) });
  const operation: ServiceHttpOperation<Tx> = { coreId: CRM_CORE_ID, operation: "service.recorded", version: 1,
    parse(value) {
      const parsed = CrmServiceRecordedReadSchema.safeParse(value);
      if (!parsed.success) throw new BadRequestException("CRM原服务记录读取输入不符合合同");
      return { target: target(parsed.data.objectId, parsed.data.fields, parsed.data.purpose), value: parsed.data };
    },
    async invoke(tx, lease, value) {
      const parsed = CrmServiceRecordedReadSchema.parse(value);
      if (!("coreId" in lease.scope)) throw new ForbiddenException("不是CRM服务范围");
      await lease.revalidate(); await authority.assertCurrent(tx, lease.principal, lease.scope, target(parsed.objectId, parsed.fields, parsed.purpose));
      const event = await input.readEvent(tx, lease.principal, parsed.eventId, parsed.purpose);
      if (event.object.objectId !== parsed.objectId) throw new ForbiddenException("原事件不是指定客户");
      await lease.revalidate(); return projection(event, parsed.fields);
    }
  };
  const connector: WebhookConnector<Tx> = { id: "crm.service-recorded", version: 1, inbound: false, outbound: true,
    events: [{ coreId: CRM_CORE_ID, type: "service.recorded", version: 1, fields: [...fields] }],
    target(envelope, purpose) {
      if (!("coreId" in envelope.event) || envelope.event.coreId !== CRM_CORE_ID || envelope.event.type !== "service.recorded" || envelope.event.version !== 1)
        throw new ForbiddenException("不是CRM服务记录事实");
      return target(envelope.event.object.id, Object.keys(envelope.event.payload), purpose);
    },
    eventTarget(event, selected, purpose) {
      if (!("coreId" in event) || event.coreId !== CRM_CORE_ID || event.type !== "service.recorded" || event.version !== 1)
        throw new ForbiddenException("不是CRM服务记录事件");
      return target(event.object.objectId, selected, purpose);
    },
    async project(tx, lease, event, selected) {
      if (!("coreId" in lease.scope)) throw new ForbiddenException("不是CRM服务范围");
      await lease.revalidate(); await authority.assertCurrent(tx, lease.principal, lease.scope,
        target(event.object.objectId, selected, "original_receipt"));
      const original = await input.readEvent(tx, lease.principal, event.id, "original_receipt");
      if (requestFingerprint(event) !== requestFingerprint(original)) throw new ForbiddenException("不能以调用方事件替换CRM原记录");
      await lease.revalidate(); return projection(original, selected);
    },
    async accept() { throw new ForbiddenException("CRM服务记录不接受入站业务写入"); },
    async readOriginalResult() { throw new ForbiddenException("出站业务结果只能由原接收方核定"); }
  };
  return { authority, operations: [operation] as const, connector, readEvent: input.readEvent };
}
