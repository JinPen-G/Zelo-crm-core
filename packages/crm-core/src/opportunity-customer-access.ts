/** 商机保留负责人时，只授权该商机及原选关系。基础客户/私人关系和其他商机不因此可见。 */
import { sqltag as sql } from "@prisma/client/runtime/library";
import type { CoreHostSqlTransaction } from "@rental-os/core-host/mysql";
import { z } from "zod";
import { CrmError, CrmIdSchema, CrmRevisionSchema } from "./contracts";
import { CrmCustomerSchema, type CrmCustomer } from "./customer-contracts";
const reference = z.object({ id: CrmIdSchema, revision: CrmRevisionSchema }).strict();
const projection = z.object({ contacts: z.array(reference).max(50),
  points: z.array(reference.extend({ contactId: CrmIdSchema.nullable() })).max(500), personal: z.boolean() }).strict();
export type CrmOpportunityCustomerProjection = z.infer<typeof projection>;

/** 仅用于固定 o/c 别名的商机查询，旧数据版本不引用新表。 */
export function crmOpportunityCustomerPredicate(userId: string, projectionAvailable: boolean) {
  return projectionAvailable ? sql`(c.owner_id=${userId} OR EXISTS (
    SELECT 1 FROM crm_opportunity_customer_access a
    JOIN platform_member_core_assignments m ON m.tenant_id=a.tenant_id AND m.core_id='crm'
      AND m.user_id=a.opportunity_owner_id AND m.state='assigned' AND m.revision=a.assignment_revision
    WHERE a.tenant_id=o.tenant_id AND a.opportunity_id=o.id AND a.customer_id=c.id
      AND a.customer_owner_id=c.owner_id AND a.opportunity_owner_id=o.owner_id AND a.opportunity_owner_id=${userId}
  ))` : sql`c.owner_id=${userId}`;
}
export async function readCrmOpportunityCustomerProjection(tx: CoreHostSqlTransaction, tenantId: string, userId: string,
  customer: CrmCustomer, opportunityId: string): Promise<CrmOpportunityCustomerProjection | undefined> {
  if (customer.ownerId === userId) return;
  const [row] = await tx.$queryRaw<Array<{ value: unknown }>>`
    SELECT a.value FROM crm_opportunity_customer_access a
    JOIN crm_opportunities o ON o.tenant_id=a.tenant_id AND o.id=a.opportunity_id
    JOIN platform_member_core_assignments m ON m.tenant_id=a.tenant_id AND m.core_id='crm'
      AND m.user_id=a.opportunity_owner_id AND m.state='assigned' AND m.revision=a.assignment_revision
    WHERE a.tenant_id=${tenantId} AND a.opportunity_id=${opportunityId} AND a.customer_id=${customer.id}
      AND a.customer_owner_id=${customer.ownerId} AND a.opportunity_owner_id=${userId}
      AND o.owner_id=${userId} AND o.customer_id=${customer.id} FOR UPDATE`;
  if (!row) throw new CrmError("not_found", "商机的客户最小投影当前不可用");
  return projection.parse(typeof row.value === "string" ? JSON.parse(row.value) : row.value);
}
export async function lockCrmOpportunityCustomer(tx: CoreHostSqlTransaction, tenantId: string, userId: string,
  customerId: string, projectionAvailable: boolean) {
  const [row] = await tx.$queryRaw<Array<{ ownerId: string; value: unknown }>>`
    SELECT owner_id AS ownerId,value FROM crm_customers WHERE tenant_id=${tenantId} AND id=${customerId} FOR UPDATE`;
  if (!row) throw new CrmError("not_found", "商机客户不可访问");
  const customer = CrmCustomerSchema.parse(typeof row.value === "string" ? JSON.parse(row.value) : row.value);
  if (customer.id !== customerId || customer.tenantId !== tenantId || customer.ownerId !== row.ownerId)
    throw new CrmError("state_conflict", "商机客户观察不一致");
  if (customer.ownerId !== userId) {
    if (!projectionAvailable) throw new CrmError("not_found", "商机客户不可访问");
    const [owned] = await tx.$queryRaw<Array<{ id: string }>>(sql`SELECT o.id FROM crm_opportunities o
      JOIN crm_customers c ON c.tenant_id=o.tenant_id AND c.id=o.customer_id
      WHERE o.tenant_id=${tenantId} AND o.customer_id=${customerId} AND o.owner_id=${userId}
        AND ${crmOpportunityCustomerPredicate(userId, true)} ORDER BY o.id LIMIT 1`);
    if (!owned) throw new CrmError("not_found", "商机客户不可访问");
  }
  return customer;
}
