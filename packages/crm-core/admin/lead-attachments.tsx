/** 线索普通附件使用公共文件会话和 CRM 当前对象授权，不复制下载凭据或文件正文缓存。 */
import { type ComponentType } from "react";
import { useQuery } from "@tanstack/react-query";
import { resolveCorePageLocation, type CoreAdminContribution } from "@rental-os/core-contracts";
import { CorePage, useCorePageHost, useCoreRequest } from "@rental-os/platform-admin/core";
import { Alert, QueryState } from "@rental-os/platform-admin/ui";
import { useAdminSession } from "@rental-os/platform-admin/runtime";
import { CRM_CORE_ID, CrmIdSchema, CrmLeadSchema } from "@rental-os/crm-core/contracts";
import { CrmObjectAttachments } from "./activity-attachments";

function LeadAttachments({ leadId, tenantId, userId }: { leadId: string; tenantId: string; userId: string }) {
  const host = useCorePageHost(), { request, queryKey } = useCoreRequest();
  const query = useQuery({ queryKey: [...queryKey, "lead-attachment-parent", leadId], retry: false,
    refetchOnWindowFocus: false, meta: { liveRefresh: false }, queryFn: async ({ signal }) => {
      const lead = CrmLeadSchema.parse(await request(`/leads/${encodeURIComponent(leadId)}`, { signal }));
      if (lead.id !== leadId || lead.tenantId !== tenantId || lead.ownerId !== userId) throw Error("CRM attachment lead unavailable");
      return lead;
    } });
  const back = () => host.navigate(resolveCorePageLocation(host.pages, { coreId: CRM_CORE_ID, pageId: "lead-detail", params: { leadId } }));
  return <CorePage summary={!query.error && !query.isFetching ? query.data?.name : undefined} actions={[
    { id: "back", kind: "navigate", label: "线索资料", to: { coreId: CRM_CORE_ID, pageId: "lead-detail", params: { leadId } } },
    { id: "reload", kind: "command", intent: "review", label: "重新读取", disabled: query.isFetching,
      execute: async () => { const result = await query.refetch(); if (result.error) throw result.error; } }
  ]}>
    <QueryState loading={query.isPending || query.isFetching} error={query.error} onRetry={async () => { const result = await query.refetch(); if (result.error) throw result.error; }}>
      {query.data && !query.error && !query.isFetching && <>
        {!["new", "following"].includes(query.data.state) && <Alert type="info" title="线索已无效或转化，原附件仅可受权读取" />}
        <CrmObjectAttachments key={leadId} scope={{ objectType: "lead", objectId: leadId }} tenantId={tenantId} userId={userId}
          readOnly={query.data.archived || !["new", "following"].includes(query.data.state)} close={back} />
      </>}
    </QueryState>
  </CorePage>;
}
function CrmLeadAttachmentsPage() {
  const host = useCorePageHost(), session = useAdminSession(), id = CrmIdSchema.safeParse(host.params?.leadId);
  if (!id.success || !session.tenant?.tenantId || !session.user?.id) return <CorePage><p>线索附件入口不可用。</p></CorePage>;
  return <LeadAttachments key={JSON.stringify([host.lifetimeKey, session.tenant.tenantId, session.user.id, id.data])}
    leadId={id.data} tenantId={session.tenant.tenantId} userId={session.user.id} />;
}
export function crmLeadAttachmentPages(): CoreAdminContribution<ComponentType>["pages"] {
  return [{ id: "lead-attachments", path: "/leads/:leadId/attachments", title: { default: "线索附件", translations: { "en-US": "Lead attachments" } },
    permissions: [{ resource: "lead", action: "read" }, { resource: "attachment", action: "read" }], component: CrmLeadAttachmentsPage }];
}
