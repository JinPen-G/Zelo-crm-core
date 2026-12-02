/** 客户资料授权沿后台会话发出，原操作键保留至可核对结果。 */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, CorePage, Input, QueryState, Select, useCorePageHost, useCoreRequest, useLocale } from "@rental-os/platform-admin/core";
import { useAdminSession } from "@rental-os/platform-admin/runtime";
import { clearSettingsReference, readSettingsReference, retainSettingsReference } from "@rental-os/platform-admin/forms";
import { CRM_CORE_ID, CrmCustomerAccessCandidatesSchema, CrmCustomerShareReceiptLookupSchema, CrmCustomerShareReceiptSchema,
  CrmCustomerSharesSchema, CrmIdSchema, type CrmCustomerShare } from "@rental-os/crm-core/contracts";

export const customerAccessPermissions = [{ resource: "customer", action: "read" }, { resource: "access", action: "manage" }];
type Reference = { operationId: string };
const storage = () => { try { return window.localStorage; } catch { return undefined; } };
const parseReference = (value: unknown): Reference | null => {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1 || !("operationId" in value)) return null;
  const parsed = CrmIdSchema.safeParse(value.operationId);
  return parsed.success ? { operationId: parsed.data } : null;
};
function definiteRejection(error: unknown) {
  const response = (error as { response?: { status?: number; data?: { code?: string } } })?.response;
  return response?.status === 400 && response.data?.code === "input_invalid"
    || response?.status === 403 && response.data?.code === "denied"
    || response?.status === 404 && response.data?.code === "not_found"
    || response?.status === 409 && ["revision_conflict", "state_conflict"].includes(response.data?.code ?? "");
}

export function CrmCustomerAccessPage() {
  const host = useCorePageHost(), session = useAdminSession();
  const { locale } = useLocale();
  const id = CrmIdSchema.safeParse(host.params?.customerId);
  if (!id.success || !session.tenant?.tenantId || !session.user?.id)
    return <CorePage><Alert type="error" title={locale === "en-US" ? "Customer sharing is unavailable" : "无法打开客户共享"} /></CorePage>;
  return <CustomerAccess key={JSON.stringify([host.lifetimeKey, id.data, session.user.id])} customerId={id.data}
    tenantId={session.tenant.tenantId} userId={session.user.id} />;
}

function CustomerAccess({ customerId, tenantId, userId }: { customerId: string; tenantId: string; userId: string }) {
  const { request, queryKey } = useCoreRequest(), { locale } = useLocale();
  const t = (zh: string, en: string) => locale === "en-US" ? en : zh;
  const base = `/customers/${encodeURIComponent(customerId)}/access`;
  const journalKey = JSON.stringify(["core-operation", tenantId, userId, CRM_CORE_ID, "customer-access", customerId]);
  const [journal, setJournal] = useState(() => readSettingsReference(storage(), journalKey, parseReference));
  const [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const [search, setSearch] = useState(""), [member, setMember] = useState<string>();
  const [candidateAfter, setCandidateAfter] = useState<string>(), [shareAfter, setShareAfter] = useState<string>();
  const shares = useQuery({ queryKey: [...queryKey, "grants", shareAfter], queryFn: async ({ signal }) =>
    CrmCustomerSharesSchema.parse(await request(`${base}/query`, { method: "post", data: { after: shareAfter }, signal })), retry: false });
  const candidates = useQuery({ queryKey: [...queryKey, "candidates", search, candidateAfter], queryFn: async ({ signal }) =>
    CrmCustomerAccessCandidatesSchema.parse(await request(`${base}/candidates`,
      { method: "post", data: { search, after: candidateAfter }, signal })), retry: false });
  const selected = useQuery({ queryKey: [...queryKey, "member", member], enabled: Boolean(member), queryFn: async ({ signal }) =>
    CrmCustomerSharesSchema.parse(await request(`${base}/query`, { method: "post", data: { memberId: member }, signal })), retry: false });
  const refreshJournal = () => readSettingsReference(storage(), journalKey, parseReference);
  useEffect(() => {
    const changed = (event: StorageEvent) => { if (event.key === null || event.key === journalKey) setJournal(refreshJournal()); };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [journalKey]);
  const clear = (reference: Reference) => { clearSettingsReference(storage(), journalKey, reference); setJournal(refreshJournal()); };
  const refresh = async () => { await Promise.all([shares.refetch(), ...(member ? [selected.refetch()] : [])]); };
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError(false);
    try {
      if (!navigator.locks) throw new Error("Browser lock unavailable");
      await navigator.locks.request(journalKey, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error("Original sharing operation busy");
        await work();
      });
    } catch { setError(true); }
    finally { setBusy(false); }
  };
  const save = (target: string, enabled: boolean, expectedRevision: number) => run(async () => {
    const pending = refreshJournal();
    if (pending.blocked || pending.pending) throw new Error("Original sharing operation pending");
    const reference = { operationId: crypto.randomUUID() };
    retainSettingsReference(storage(), journalKey, reference);
    setJournal(refreshJournal());
    try {
      const result = CrmCustomerShareReceiptSchema.parse(await request(`${base}/set`, { method: "post", retryAuthentication: false,
        data: { ...reference, memberId: target, enabled, expectedRevision } }));
      if (result.operationId !== reference.operationId || result.customerId !== customerId || result.memberId !== target || result.enabled !== enabled)
        throw new Error("CRM sharing receipt mismatch");
      clear(reference);
    } catch (failure) {
      if (definiteRejection(failure)) clear(reference);
      throw failure;
    }
    await refresh();
  });
  const reconcile = () => run(async () => {
    const reference = refreshJournal().pending;
    if (!reference) return;
    const value = CrmCustomerShareReceiptLookupSchema.parse(await request(`${base}/operations/${encodeURIComponent(reference.operationId)}`));
    if (value.status !== "recorded" || value.receipt.operationId !== reference.operationId || value.receipt.customerId !== customerId)
      throw new Error("Original sharing result unavailable");
    clear(reference);
    await refresh();
  });
  const disabled = busy || journal.blocked || Boolean(journal.pending);
  const activeShare = selected.data?.rows.find(item => item.memberId === member);
  const renderGrant = (row: CrmCustomerShare) => <li key={row.memberId}>
    <span>{row.memberId} · {row.enabled ? t("已共享", "Shared") : t("未生效", "Inactive")}</span>{" "}
    {row.enabled && <Button disabled={disabled || shares.isFetching} onClick={() => void save(row.memberId, false, row.revision)}>{t("撤回", "Revoke")}</Button>}
  </li>;
  return <CorePage summary={t("为指定 CRM 成员共享客户基础资料。", "Share the customer profile with selected CRM members.")} actions={[
    { id: "back", kind: "navigate", label: t("客户资料", "Customer profile"), to: { coreId: CRM_CORE_ID, pageId: "customer-detail", params: { customerId } } }
  ]}>
    {journal.blocked && <Alert type="error" title={t("授权操作记录不可用", "Sharing operation storage is unavailable")} />}
    {journal.pending && <Alert type="warning" title={t("授权结果待核对", "Check the original sharing result")}
      description={<Button disabled={busy} onClick={() => void reconcile()}>{t("核对原操作", "Check original operation")}</Button>} />}
    {error && <Alert type="error" title={t("授权操作未确认，请核对权限或刷新资料", "Sharing operation was not confirmed. Check access or refresh.")} />}
    <QueryState loading={shares.isPending || candidates.isPending} error={shares.error || candidates.error} onRetry={async () => { await shares.refetch(); await candidates.refetch(); }}>
      <Input aria-label={t("查找成员", "Find a member")} maxLength={80} value={search}
        onChange={event => { setSearch(event.target.value); setCandidateAfter(undefined); setMember(undefined); }} />
      <Select aria-label={t("选择 CRM 成员", "Select a CRM member")} placeholder={t("选择 CRM 成员", "Select a CRM member")}
        value={member} onChange={setMember} disabled={candidates.isFetching || disabled}
        options={(candidates.data?.rows ?? []).map(row => ({ value: row.memberId, label: row.displayName }))} />
      <Button disabled={disabled || !member || candidates.isFetching || selected.isFetching || selected.isError || !selected.data || activeShare?.enabled}
        onClick={() => { if (member) void save(member, true, activeShare?.revision ?? 0); }}>{t("共享客户资料", "Share customer profile")}</Button>
      {selected.error && <Alert type="error" title={t("无法读取该成员的当前授权", "Cannot read this member’s current grant")} />}
      {candidates.data?.next && <Button onClick={() => { setCandidateAfter(candidates.data?.next); setMember(undefined); }}>{t("下一批成员", "More members")}</Button>}
      {candidateAfter && <Button onClick={() => { setCandidateAfter(undefined); setMember(undefined); }}>{t("首批成员", "First members")}</Button>}
      <h2>{t("共享记录", "Sharing records")}</h2>
      {shares.data?.rows.length ? <ul>{shares.data.rows.map(renderGrant)}</ul> : <p>{t("暂无共享记录", "No sharing records")}</p>}
      {shares.data?.next && <Button onClick={() => setShareAfter(shares.data?.next)}>{t("下一批记录", "More records")}</Button>}
      {shareAfter && <Button onClick={() => setShareAfter(undefined)}>{t("首批记录", "First records")}</Button>}
    </QueryState>
  </CorePage>;
}
