/** 参与人引用现有客户关系，联系点选择沿该关系的受权读取。 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Input, QueryState, Select, useCoreRequest } from "@rental-os/platform-admin/core";
import { ConfirmAction } from "@rental-os/platform-admin/ui";
import { CrmContactPageSchema, CrmContactPointPageSchema } from "@rental-os/crm-core/contracts";
import { ChangeCrmOpportunityStakeholderSchema, CrmOpportunityStakeholdersSchema } from "@rental-os/crm-core/opportunity-contracts";
import type { z } from "zod";

type View = z.infer<typeof CrmOpportunityStakeholdersSchema>;
type Entry = View["entries"][number];
type Draft = { expectedRevision: number; reference: Entry | undefined; contactId: string | null | undefined; role: string;
  points: Array<{ value: string; label: string }> };
type Action = "stakeholder_saved" | "stakeholder_removed";

export function OpportunityStakeholders({ customerId, opportunityId, recordPath, canEdit, disabled, onEditing, submit }: {
  customerId: string; opportunityId: string; recordPath: string; canEdit: boolean; disabled: boolean;
  onEditing(value: boolean): void;
  submit(action: Action, parse: (operationId: string) => unknown, propagate?: boolean): Promise<void>;
}) {
  const { request, queryKey } = useCoreRequest();
  const base = `/customers/${encodeURIComponent(customerId)}`;
  const [draft, setDraft] = useState<Draft>(), [search, setSearch] = useState("");
  const [contactOffset, setContactOffset] = useState(0), [pointOffset, setPointOffset] = useState(0);
  const pageSize = 30;
  const view = useQuery({ queryKey: [...queryKey, "opportunity-stakeholders", opportunityId], queryFn: async ({ signal }) => {
    const value = CrmOpportunityStakeholdersSchema.parse(await request(`${recordPath}/stakeholders`, { signal }));
    if (value.opportunityId !== opportunityId) throw Error("Wrong opportunity stakeholder scope");
    return value;
  }, retry: false });
  const data = view.data;
  const contacts = useQuery({ queryKey: [...queryKey, "opportunity-stakeholder-contacts", customerId, search, contactOffset],
    enabled: Boolean(draft && !draft.reference && data?.customerKind === "organization" && data.relationshipScope !== "opportunity"), retry: false, queryFn: async ({ signal }) => {
      const value = CrmContactPageSchema.parse(await request(`${base}/contacts/query`, {
        method: "post", data: { status: "active", search, offset: contactOffset, limit: pageSize }, signal
      }));
      if (value.rows.some(row => row.customerId !== customerId || row.endedAt)) throw Error("Wrong contact scope");
      return value;
    } });
  const contactId = draft?.contactId;
  const points = useQuery({ queryKey: [...queryKey, "opportunity-stakeholder-points", customerId, contactId, pointOffset],
    enabled: contactId !== undefined && data?.relationshipScope !== "opportunity",
    retry: false, queryFn: async ({ signal }) => {
      const value = CrmContactPointPageSchema.parse(await request(`${base}/contact-points/query`, {
        method: "post", data: { contactId: contactId ?? undefined, offset: pointOffset, limit: pageSize }, signal
      }));
      if (value.rows.some(row => row.customerId !== customerId || (row.contactId ?? null) !== contactId || row.retiredAt))
        throw Error("Wrong contact point scope");
      return value;
    } });
  const locked = disabled || !canEdit || view.isFetching || !data;
  const start = (reference?: Entry) => {
    if (!data) return;
    setSearch(""); setContactOffset(0); setPointOffset(0); onEditing(true);
    setDraft({ expectedRevision: data.revision, reference, contactId: reference ? reference.contactId : data.customerKind === "person" ? null : undefined,
      role: reference?.role ?? "", points: (reference?.points ?? []).flatMap(point => point.active ? [{ value: point.id, label: point.value }] : []) });
  };
  const close = () => { setDraft(undefined); onEditing(false); void view.refetch(); };
  const contactsAvailable = contacts.data?.rows.filter(row => !data?.entries.some(entry => entry.contactId === row.id)) ?? [];
  const pointOptions = [...new Map([...(points.data?.rows ?? []).map(row => [row.id, { value: row.id, label: row.value }] as const),
    ...(data?.relationshipScope === "opportunity" ? data.entries.filter(entry => entry.contactId === contactId).flatMap(entry =>
      entry.points.flatMap(point => point.active ? [[point.id, { value: point.id, label: point.value }] as const] : [])) : []),
    ...(draft?.points ?? []).map(point => [point.value, point] as const)]).values()];
  const valid = draft && draft.contactId !== undefined && draft.role.trim() && draft.points.length <= 10;
  return <section>
    <h3>采购参与人</h3>
    <QueryState loading={view.isPending} error={view.error} onRetry={async () => { await view.refetch(); }}>
      <ul>{data?.entries.map(entry => <li key={entry.contactId ?? "personal"}>
        <p>{entry.displayName ?? "关系不可用"} · {entry.role}{entry.active ? "" : " · 已停止使用"}</p>
        {entry.points.length > 0 && <p>{entry.points.map(point => point.active ? point.value : "联系点已停用").join("、")}</p>}
        {canEdit && <>
          {entry.active && <Button disabled={locked || Boolean(draft)} onClick={() => start(entry)}>编辑</Button>}
          <ConfirmAction label="移除参与人" prompt="从这笔商机解除参与人及其联系点关联？"
            disabled={locked || Boolean(draft)} onConfirm={() => submit("stakeholder_removed", operationId =>
              ChangeCrmOpportunityStakeholderSchema.parse({ action: "remove", operationId,
                expectedRevision: data.revision, contactId: entry.contactId }), true)} />
        </>}
      </li>)}</ul>
      {data?.entries.length === 0 && <p>暂无采购参与人。</p>}
      {canEdit && data && data.relationshipScope !== "opportunity" && (data.customerKind === "organization" || !data.entries.length) &&
        <Button disabled={locked || Boolean(draft)} onClick={() => start()}>添加参与人</Button>}
      {draft && data && <section aria-label={draft.reference ? "编辑参与人" : "添加参与人"}>
        {!draft.reference && data.customerKind === "organization" ? <>
          <label>搜索联系人<Input value={search} maxLength={160} disabled={locked} onChange={event => {
            setSearch(event.target.value); setContactOffset(0);
          }} /></label>
          <Select aria-label="企业联系人" placeholder="选择企业联系人" disabled={locked} loading={contacts.isFetching}
            value={draft.contactId ?? undefined} options={contactsAvailable.map(row => ({ value: row.id, label: row.displayName }))}
            onChange={next => { setPointOffset(0); setDraft({ ...draft, contactId: next, points: [] }); }} />
          {contacts.error && <Button disabled={locked} onClick={() => void contacts.refetch()}>重新读取联系人</Button>}
          {contactOffset > 0 && <Button disabled={locked} onClick={() => setContactOffset(contactOffset - pageSize)}>上一页联系人</Button>}
          {contacts.data && contactOffset + pageSize < contacts.data.total &&
            <Button disabled={locked} onClick={() => setContactOffset(contactOffset + pageSize)}>下一页联系人</Button>}
        </> : <p>{draft.reference?.displayName ?? data.customerName}</p>}
        <label>参与角色<Input value={draft.role} maxLength={80} disabled={locked}
          onChange={event => setDraft({ ...draft, role: event.target.value })} /></label>
        {draft.contactId !== undefined && <>
          <Select<string[]> aria-label="关联联系点" placeholder="选择联系点" mode="multiple" maxCount={10}
            disabled={locked} loading={points.isFetching} value={draft.points.map(point => point.value)} options={pointOptions}
            onChange={values => setDraft({ ...draft, points: pointOptions.filter(point => values.includes(point.value)) })} />
          {points.error && <Button disabled={locked} onClick={() => void points.refetch()}>重新读取联系点</Button>}
          {pointOffset > 0 && <Button disabled={locked} onClick={() => setPointOffset(pointOffset - pageSize)}>上一页联系点</Button>}
          {points.data && pointOffset + pageSize < points.data.total &&
            <Button disabled={locked} onClick={() => setPointOffset(pointOffset + pageSize)}>下一页联系点</Button>}
        </>}
        {data.revision !== draft.expectedRevision && <p>商机已更新，请取消后重新编辑。</p>}
        <Button type="primary" disabled={locked || !valid || data.revision !== draft.expectedRevision} onClick={() => void submit("stakeholder_saved", operationId =>
          ChangeCrmOpportunityStakeholderSchema.parse({ action: "save", operationId, expectedRevision: draft.expectedRevision,
            stakeholder: { contactId: draft.contactId, role: draft.role, pointIds: draft.points.map(point => point.value) } }))}>保存参与人</Button>
        <Button disabled={disabled} onClick={close}>取消</Button>
      </section>}
    </QueryState>
  </section>;
}
