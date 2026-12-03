/** 地址级拒绝只返回当前判断，不泄露其他客户或线索身份；旧数据不查询新线索表。 */
import { createHash } from "node:crypto";
import { empty, sqltag as sql } from "@prisma/client/runtime/library";
import type { CoreHostSqlTransaction } from "@rental-os/core-host/mysql";
import { CrmError } from "./contracts";
import type { CrmContactPoint, CrmContactPreference } from "./contact-point-contracts";

// 邮箱的允许仍绑定原规范值；拒绝折叠大小写，覆盖可能指向同一收件箱的地址。
export const crmContactDestinationKey = (kind: CrmContactPoint["kind"], normalized: string) =>
  createHash("sha256").update(JSON.stringify([kind, normalized.toLowerCase()])).digest("hex");
export async function readCrmContactDestinationHold(tx: CoreHostSqlTransaction, input: {
  tenantId: string; kind: CrmContactPoint["kind"]; normalized: string;
  channel: CrmContactPreference["channel"]; purpose: CrmContactPreference["purpose"];
  customerId?: string; contactId?: string; leadId?: string; includeLeads: boolean;
}) {
  const key = crmContactDestinationKey(input.kind, input.normalized);
  const relation = input.contactId ? `contact:${input.contactId}` : "customer";
  const [row] = await tx.$queryRaw<Array<{ blocked: number | bigint }>>(sql`SELECT (EXISTS (
    SELECT 1 FROM crm_contact_points p JOIN crm_contact_preference_events e ON e.tenant_id=p.tenant_id AND e.point_id=p.id
    WHERE p.tenant_id=${input.tenantId} AND p.destination_key=${key} AND e.channel=${input.channel} AND e.purpose=${input.purpose}
      AND e.decision='denied' AND (e.evidence_scope IN ('destination','unresolved')
        OR ${input.customerId ? sql`p.customer_id=${input.customerId} AND p.relation_key=${relation}` : sql`FALSE`})
    ) ${input.includeLeads ? sql`OR EXISTS (
      SELECT 1 FROM crm_lead_contact_points p JOIN crm_lead_contact_preference_events e ON e.tenant_id=p.tenant_id AND e.point_id=p.id
      WHERE p.tenant_id=${input.tenantId} AND p.destination_key=${key} AND e.channel=${input.channel} AND e.purpose=${input.purpose}
        AND e.decision='denied' AND (e.evidence_scope IN ('destination','unresolved')
          OR ${input.leadId ? sql`p.lead_id=${input.leadId}` : sql`FALSE`})
    )` : empty}) AS blocked`);
  if (!row || ![0, 1].includes(Number(row.blocked))) throw new CrmError("state_conflict", "联系拒绝状态观察不完整");
  return Number(row.blocked) === 1;
}
