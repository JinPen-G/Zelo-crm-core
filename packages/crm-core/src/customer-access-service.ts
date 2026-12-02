/** 客户基础资料共享由公开成员事实、当前管理权限和 CRM 同事务审计共同约束。 */
import type { CorePrincipal } from "@rental-os/core-contracts";
import type { CoreHostSqlClient } from "@rental-os/core-host/mysql";
import type { PlatformCoreBusinessAudit, PlatformCoreTransaction, PlatformCoreUsers } from "@rental-os/platform-core-host";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { hasEffectivePermission } from "@rental-os/platform-server/permission-match";
import { CrmError, CRM_CORE_ID, CrmIdSchema } from "./contracts";
import {
  CrmCustomerAccessCandidateQuerySchema, CrmCustomerAccessCandidatesSchema, CrmCustomerShareQuerySchema, CrmCustomerShareReceiptSchema,
  CrmCustomerSharesSchema, SetCrmCustomerShareSchema
} from "./customer-access-contracts";
import type { CrmCustomerAccess } from "./customer-ports";
import { MysqlCrmCustomerRepository } from "./customer-mysql";

type GrantRow = { ownerId: string; assignmentRevision: number | bigint; enabled: boolean | bigint | number; revision: number | bigint };
const enabled = (value: GrantRow["enabled"]) => value === true || value === 1 || value === 1n;

export function createCrmCustomerAccessService<Tx extends PlatformCoreTransaction>(input: {
  database: CoreHostSqlClient<Tx>; users: PlatformCoreUsers<Tx>; audit: PlatformCoreBusinessAudit<Tx>;
  authorize(tx: Tx, principal: CorePrincipal, action: "read" | "update"): Promise<CrmCustomerAccess & { revalidate(): Promise<void> }>;
}) {
  const currentCustomer = async (tx: Tx, lease: CrmCustomerAccess, customerId: string) => {
    const store = new MysqlCrmCustomerRepository(tx, lease.tenantId, async () => { throw new Error("Share authorization cannot write customer"); });
    const customer = lease.profileRead === "tenant"
      ? await store.visibleCustomer(customerId, lease.userId, "tenant") : await store.customer(customerId, lease.userId);
    if (!customer || customer.tenantId !== lease.tenantId || customer.id !== customerId)
      throw new CrmError("not_found", "客户不在当前可授范围");
    return customer;
  };
  const withCustomer = <T>(principal: CorePrincipal, customerId: string, work: (tx: Tx, ownerId: string, archived: boolean) => Promise<T>,
    action: "read" | "update" = "read") => {
    CrmIdSchema.parse(customerId);
    if (principal.audience !== "operator") throw new CrmError("denied", "客户授权需要租户后台身份");
    return input.database.$transaction(async tx => {
      const lease = await input.authorize(tx, principal, action);
      if (lease.tenantId !== principal.tenantId || lease.userId !== principal.subjectId)
        throw new CrmError("denied", "客户授权主体不匹配");
      const current = await currentCustomer(tx, lease, customerId);
      const result = await work(tx, current.ownerId, current.archived);
      await lease.revalidate();
      return result;
    }, { isolationLevel: "ReadCommitted" });
  };

  const eligibleMember = async (tx: Tx, tenantId: string, id: string) => {
    const user = await input.users.findUserById(id, tx);
    return user?.id === id && user.tenantId === tenantId && user.isActive && !user.mustChangePassword && !user.isSaasAdmin
      && ["own", "all"].includes(user.dataScope) && hasEffectivePermission(user.permissions, "crm:customer:read") ? user : undefined;
  };

  const original = async (tx: Tx, tenantId: string, operationId: string) => {
    const rows = await tx.$queryRaw<Array<{ actorId: string; fingerprint: string; result: unknown }>>`
      SELECT actor_id AS actorId,fingerprint,result FROM crm_customer_share_operations
      WHERE tenant_id=${tenantId} AND operation_id=${operationId}`;
    const row = rows[0];
    if (!row) return;
    const receipt = CrmCustomerShareReceiptSchema.parse(typeof row.result === "string" ? JSON.parse(row.result) : row.result);
    if (receipt.operationId !== operationId) throw new CrmError("state_conflict", "授权原收据与操作键不匹配");
    return { ...row, receipt };
  };

  return {
    candidates(principal: CorePrincipal, customerId: string, value: unknown) {
      const query = CrmCustomerAccessCandidateQuerySchema.parse(value);
      return withCustomer(principal, customerId, async (tx, ownerId, archived) => {
        if (archived) return CrmCustomerAccessCandidatesSchema.parse({ rows: [] });
        // 游标按已扫描的同租户候选向前移动，即使该批角色复核结果为空。
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT u.id FROM \`User\` u INNER JOIN platform_member_core_assignments m
            ON m.tenant_id=u.tenantId AND m.user_id=u.id AND m.core_id=${CRM_CORE_ID} AND m.state='assigned'
          WHERE u.tenantId=${principal.tenantId} AND u.id>${query.after ?? ""} AND u.id<>${ownerId} AND u.id<>${principal.subjectId}
            AND u.isActive=TRUE AND u.isSaasAdmin=FALSE AND u.mustChangePassword=FALSE
            AND LOCATE(${query.search ?? ""},u.displayName)>0 ORDER BY u.id LIMIT ${query.limit + 1}`;
        const eligible = [];
        for (const { id } of rows.slice(0, query.limit)) {
          const user = await eligibleMember(tx, principal.tenantId, id);
          if (user) eligible.push({ memberId: user.id, displayName: user.displayName });
        }
        return CrmCustomerAccessCandidatesSchema.parse({ rows: eligible, next: rows.length > query.limit ? rows[query.limit - 1].id : undefined });
      });
    },

    list(principal: CorePrincipal, customerId: string, value: unknown) {
      const query = CrmCustomerShareQuerySchema.parse(value);
      return withCustomer(principal, customerId, async (tx, ownerId) => {
        const memberId = query.memberId ?? null;
        const rows = await tx.$queryRaw<Array<GrantRow & { memberId: string; memberRevision: number | bigint | null }>>`
          SELECT share.member_id AS memberId,share.owner_id AS ownerId,share.assignment_revision AS assignmentRevision,
            share.enabled,share.revision,m.revision AS memberRevision
          FROM crm_customer_shares share LEFT JOIN platform_member_core_assignments m
            ON m.tenant_id=share.tenant_id AND m.user_id=share.member_id AND m.core_id=${CRM_CORE_ID} AND m.state='assigned'
          WHERE share.tenant_id=${principal.tenantId} AND share.customer_id=${customerId} AND share.member_id>${query.after ?? ""}
            AND (${memberId} IS NULL OR share.member_id=${memberId})
          ORDER BY share.member_id LIMIT ${query.limit + 1}`;
        const returned = [];
        for (const row of rows.slice(0, query.limit)) {
          const currentShare = enabled(row.enabled) && row.ownerId === ownerId && row.memberRevision !== null
            && Number(row.assignmentRevision) === Number(row.memberRevision);
          returned.push({ memberId: row.memberId, revision: Number(row.revision),
            enabled: currentShare && Boolean(await eligibleMember(tx, principal.tenantId, row.memberId)) });
        }
        return CrmCustomerSharesSchema.parse({ rows: returned, next: rows.length > query.limit ? returned.at(-1)?.memberId : undefined });
      });
    },

    set(principal: CorePrincipal, customerId: string, value: unknown) {
      const command = SetCrmCustomerShareSchema.parse(value);
      const { memberId, operationId, expectedRevision } = command;
      const tenantId = principal.tenantId, actorId = principal.subjectId;
      return withCustomer(principal, customerId, async (tx, ownerId, archived) => {
        const fingerprint = requestFingerprint([tenantId, actorId, customerId, command]);
        const previous = await original(tx, tenantId, operationId);
        if (previous) {
          if (previous.actorId !== actorId || previous.fingerprint !== fingerprint || previous.receipt.customerId !== customerId)
            throw new CrmError("operation_conflict", "操作键已用于其他授权请求");
          return previous.receipt;
        }
        if (command.enabled && (archived || memberId === ownerId || memberId === actorId))
          throw new CrmError("state_conflict", "不能在此客户或对当前指定成员授权");
        const rows = await tx.$queryRaw<GrantRow[]>`
          SELECT owner_id AS ownerId,assignment_revision AS assignmentRevision,enabled,revision FROM crm_customer_shares
          WHERE tenant_id=${tenantId} AND customer_id=${customerId} AND member_id=${memberId} FOR UPDATE`;
        const current = rows[0];
        if ((current ? Number(current.revision) : 0) !== expectedRevision || expectedRevision >= Number.MAX_SAFE_INTEGER)
          throw new CrmError("revision_conflict", "客户授权已变化，请刷新");
        if (!current && !command.enabled) throw new CrmError("state_conflict", "该成员暂无可撤回的客户授权");
        let assignmentRevision = current ? Number(current.assignmentRevision) : 0;
        if (command.enabled) {
          const memberships = await tx.$queryRaw<Array<{ revision: number | bigint }>>`
            SELECT revision FROM platform_member_core_assignments
            WHERE tenant_id=${tenantId} AND core_id=${CRM_CORE_ID} AND user_id=${memberId} AND state='assigned' FOR UPDATE`;
          assignmentRevision = Number(memberships[0]?.revision);
          if (!Number.isSafeInteger(assignmentRevision) || assignmentRevision < 1 || !await eligibleMember(tx, tenantId, memberId))
            throw new CrmError("denied", "成员当前不能读取该客户");
        }
        const revision = expectedRevision + 1;
        const changed = current ? await tx.$executeRaw`
          UPDATE crm_customer_shares SET enabled=${command.enabled},owner_id=${ownerId},assignment_revision=${assignmentRevision},revision=${revision}
          WHERE tenant_id=${tenantId} AND customer_id=${customerId} AND member_id=${memberId} AND revision=${expectedRevision}`
          : await tx.$executeRaw`
          INSERT INTO crm_customer_shares (tenant_id,customer_id,member_id,owner_id,assignment_revision,enabled,revision)
          VALUES (${tenantId},${customerId},${memberId},${ownerId},${assignmentRevision},${command.enabled},${revision})`;
        if (changed !== 1) throw new CrmError("revision_conflict", "客户授权已变化，请刷新");
        const receipt = CrmCustomerShareReceiptSchema.parse({ operationId, customerId, memberId, revision, enabled: command.enabled });
        const inserted = await tx.$executeRaw`
          INSERT INTO crm_customer_share_operations (tenant_id,operation_id,customer_id,member_id,actor_id,fingerprint,result)
          VALUES (${tenantId},${operationId},${customerId},${memberId},${actorId},${fingerprint},${JSON.stringify(receipt)})`;
        if (inserted !== 1) throw new CrmError("state_conflict", "客户授权原收据未保存");
        await input.audit.recordCoreBusinessReceipt(tx, { tenantId, userId: actorId, coreId: CRM_CORE_ID, targetType: "crm-customer-share",
          targetId: customerId, operationId, revision, fingerprint, state: command.enabled ? "granted" : "revoked" });
        return receipt;
      }, "update");
    },

    receipt(principal: CorePrincipal, customerId: string, operationId: string) {
      CrmIdSchema.parse(operationId);
      return withCustomer(principal, customerId, async tx => {
        const row = await original(tx, principal.tenantId, operationId);
        return row?.actorId === principal.subjectId && row.receipt.customerId === customerId
          ? { status: "recorded" as const, receipt: row.receipt } : { status: "unavailable" as const };
      });
    }
  };
}

export type CrmCustomerAccessService = ReturnType<typeof createCrmCustomerAccessService>;
