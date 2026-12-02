/** 通过现有配置权限发布不可变流程，并按原操作恢复应答丢失。 */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, CorePage, Input, QueryState, useCorePageHost, useCoreRequest, useLocale,
  UnsavedChangesGuard } from "@rental-os/platform-admin/core";
import { useAdminSession } from "@rental-os/platform-admin/runtime";
import { clearSettingsReference, readSettingsReference, retainSettingsReference } from "@rental-os/platform-admin/forms";
import { CRM_CORE_ID, CrmConfigurationSchema, CrmIdSchema, CrmPipelineHistorySchema, CrmReceiptLookupSchema,
  CrmSettingsReceiptSchema, CrmStageRequirementSchema, PublishCrmPipelineSchema, type CrmPipeline } from "@rental-os/crm-core/contracts";

const storage = () => { try { return window.localStorage; } catch { return undefined; } };
type Reference = { operationId: string };
type Draft = { expectedRevision: number; reason: string; name: string; stages: CrmPipeline["stages"] };
function readReference(value: unknown): Reference | null {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1 || !("operationId" in value)) return null;
  const parsed = CrmIdSchema.safeParse(value.operationId);
  return parsed.success ? { operationId: parsed.data } : null;
}
function definiteRejection(error: unknown) {
  const response = (error as { response?: { status?: number; data?: { code?: string } } })?.response;
  return response?.status === 400 && response.data?.code === "input_invalid"
    || response?.status === 403 && response.data?.code === "denied"
    || response?.status === 409 && response.data?.code === "revision_conflict";
}

export function CrmPipelineSettingsPage() {
  const host = useCorePageHost(), session = useAdminSession(), { locale } = useLocale();
  if (!session.tenant?.tenantId || !session.user?.id)
    return <CorePage><Alert type="error" title={locale === "en-US" ? "Session unavailable" : "当前会话不可用"} /></CorePage>;
  return <PipelineSettings key={JSON.stringify([host.lifetimeKey, session.tenant.tenantId, session.user.id])}
    tenantId={session.tenant.tenantId} userId={session.user.id} />;
}

function PipelineSettings({ tenantId, userId }: { tenantId: string; userId: string }) {
  const { request, queryKey } = useCoreRequest(), { locale } = useLocale(), client = useQueryClient();
  const t = (zh: string, en: string) => locale === "en-US" ? en : zh;
  const requirementLabel = (condition: (typeof CrmStageRequirementSchema.options)[number]) =>
    condition === "expected_amount" ? t("预计金额", "Expected amount") : t("预计成交日期", "Expected close date");
  const journalKey = JSON.stringify(["core-operation", tenantId, userId, CRM_CORE_ID, "pipeline.publish"]);
  const refreshJournal = () => readSettingsReference(storage(), journalKey, readReference);
  const [journal, setJournal] = useState(refreshJournal);
  const [draft, setDraft] = useState<Draft>(), [before, setBefore] = useState<number>();
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState<string>();
  const settings = useQuery({ queryKey: [...queryKey, "settings"], queryFn: async ({ signal }) =>
    CrmConfigurationSchema.parse(await request("/settings", { signal })), retry: false });
  const history = useQuery({ queryKey: [...queryKey, "pipeline-history", before], queryFn: async ({ signal }) =>
    CrmPipelineHistorySchema.parse(await request("/settings/pipeline/history", { method: "post", signal, data: { before } })), retry: false });
  useEffect(() => {
    const sync = (event: StorageEvent) => { if (event.key === null || event.key === journalKey) setJournal(refreshJournal()); };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [journalKey]);
  const clear = (reference: Reference) => { clearSettingsReference(storage(), journalKey, reference); setJournal(refreshJournal()); };
  const confirmed = async (reference: Reference) => {
    clear(reference); setDraft(undefined); setBefore(undefined);
    await client.invalidateQueries({ queryKey: ["core", CRM_CORE_ID] });
  };
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setFailure(undefined);
    try {
      if (!navigator.locks) throw Error("Browser lock unavailable");
      await navigator.locks.request(journalKey, { ifAvailable: true }, async lock => {
        if (!lock) throw Error("Operation busy");
        await work();
      });
    } catch { setFailure(t("发布未确认，请检查当前流程或核对原操作", "Publication not confirmed. Check the current pipeline or original operation.")); }
    finally { setBusy(false); }
  };
  const publish = () => run(async () => {
    if (!draft) return;
    const pending = refreshJournal();
    if (pending.pending || pending.blocked) throw Error("Check the original operation");
    const reference = { operationId: crypto.randomUUID() };
    const payload = PublishCrmPipelineSchema.parse({ ...draft, ...reference });
    retainSettingsReference(storage(), journalKey, reference);
    setJournal(refreshJournal());
    try {
      const reply = CrmSettingsReceiptSchema.parse(await request("/settings/pipeline/publish", {
        method: "post", data: payload, retryAuthentication: false
      }));
      if (reply.operationId !== reference.operationId || reply.settings.tenantId !== tenantId) throw Error("Publication receipt mismatch");
    } catch (error) {
      if (definiteRejection(error)) clear(reference);
      throw error;
    }
    await confirmed(reference);
  });
  const reconcile = () => run(async () => {
    const reference = refreshJournal().pending;
    if (!reference) return;
    const reply = CrmReceiptLookupSchema.parse(await request(`/operations/${encodeURIComponent(reference.operationId)}`));
    if (reply.status !== "recorded" || reply.receipt.operationId !== reference.operationId || reply.receipt.settings.tenantId !== tenantId)
      throw Error("Original publication unavailable");
    await confirmed(reference);
  });
  const changeStage = (index: number, update: Partial<Draft["stages"][number]>) =>
    setDraft(current => current && ({ ...current, stages: current.stages.map((stage, at) => at === index ? { ...stage, ...update } : stage) }));
  const move = (index: number, offset: -1 | 1) => setDraft(current => {
    if (!current || index + offset < 0 || index + offset >= current.stages.length) return current;
    const stages = [...current.stages];
    [stages[index], stages[index + offset]] = [stages[index + offset], stages[index]];
    return { ...current, stages };
  });
  const disabled = busy || journal.blocked || Boolean(journal.pending);
  const current = settings.data;
  return <CorePage actions={[{ id: "back", kind: "navigate", label: t("CRM 设置", "CRM settings"),
    to: { coreId: CRM_CORE_ID, pageId: "settings" } }]}>
    <UnsavedChangesGuard dirty={Boolean(draft) || Boolean(journal.pending)} busy={busy} />
    {journal.blocked && <Alert type="error" title={t("无法保留原操作记录", "Cannot retain the original operation")} />}
    {journal.pending && <Alert type="warning" title={t("发布结果待核对", "Check original publication")}
      description={<Button disabled={busy} onClick={() => void reconcile()}>{t("核对原操作", "Check original operation")}</Button>} />}
    {failure && <Alert type="error" title={failure} />}
    <QueryState loading={settings.isPending || history.isPending} error={settings.error || history.error}
      onRetry={async () => { await settings.refetch(); await history.refetch(); }}>
      {current && <p>{t("当前流程", "Current pipeline")} · {current.pipeline.name} · v{current.pipeline.version}</p>}
      {!draft && current && <Button disabled={disabled || settings.isFetching} onClick={() => setDraft({
        expectedRevision: current.settings.revision, reason: "", name: current.pipeline.name, stages: current.pipeline.stages
      })}>{t("编辑并发布新版本", "Edit and publish a new version")}</Button>}
      {draft && <section>
        <label>{t("流程名称", "Pipeline name")}<Input maxLength={80} disabled={disabled} value={draft.name}
          onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
        {draft.stages.map((stage, index) => <fieldset key={stage.id} disabled={disabled}>
          <legend>{t("阶段", "Stage")} {index + 1}</legend>
          <label>{t("名称", "Name")}<Input maxLength={80} value={stage.name} onChange={event => changeStage(index, { name: event.target.value })} /></label>
          <label>{t("默认概率 (%)", "Default probability (%)")}<Input type="number" min={0} max={100} step={1}
            value={Number.isNaN(stage.probability) ? "" : stage.probability}
            onChange={event => changeStage(index, { probability: event.target.valueAsNumber })} /></label>
          {CrmStageRequirementSchema.options.map(condition => <label key={condition}>
            <input type="checkbox" checked={Boolean(stage.requirements?.includes(condition))} onChange={event => {
              const selected = new Set(stage.requirements);
              if (event.target.checked) selected.add(condition); else selected.delete(condition);
              changeStage(index, { requirements: CrmStageRequirementSchema.options.filter(value => selected.has(value)) });
            }} />{requirementLabel(condition)}
          </label>)}
          <Button disabled={disabled || index === 0} onClick={() => move(index, -1)}>{t("上移", "Move up")}</Button>
          <Button disabled={disabled || index === draft.stages.length - 1} onClick={() => move(index, 1)}>{t("下移", "Move down")}</Button>
          <Button disabled={disabled || draft.stages.length === 1} onClick={() => setDraft({ ...draft,
            stages: draft.stages.filter(item => item.id !== stage.id) })}>{t("从新版本移除", "Remove from new version")}</Button>
        </fieldset>)}
        <Button disabled={disabled || draft.stages.length >= 30} onClick={() => setDraft({ ...draft,
          stages: [...draft.stages, { id: crypto.randomUUID(), name: "", probability: 0 }] })}>{t("添加阶段", "Add stage")}</Button>
        <label>{t("发布原因", "Reason for publication")}<Input maxLength={240} disabled={disabled} value={draft.reason}
          onChange={event => setDraft({ ...draft, reason: event.target.value })} /></label>
        <Button type="primary" disabled={disabled || !PublishCrmPipelineSchema.safeParse({ ...draft, operationId: "preview" }).success}
          onClick={() => void publish()}>{t("发布新版本", "Publish new version")}</Button>
        <Button disabled={disabled} onClick={() => { setDraft(undefined); void settings.refetch(); }}>{t("取消编辑", "Discard edits")}</Button>
      </section>}
      <h2>{t("版本记录", "Version history")}</h2>
      {history.data?.entries.map(({ pipeline, publication }) => <details key={pipeline.version}>
        <summary>v{pipeline.version} · {pipeline.name}{pipeline.version === history.data?.currentVersion ? ` · ${t("当前", "Current")}` : ""}</summary>
        {publication && <p>{new Date(publication.publishedAt).toLocaleString(locale)} · {publication.reason}</p>}
        <ol>{pipeline.stages.map(stage => <li key={stage.id}>{stage.name} · {stage.probability}%
          {stage.requirements?.length ? ` · ${stage.requirements.map(requirementLabel).join(" / ")}` : ""}</li>)}</ol>
      </details>)}
      {history.data?.next && <Button onClick={() => setBefore(history.data?.next)}>{t("更早版本", "Older versions")}</Button>}
      {before && <Button onClick={() => setBefore(undefined)}>{t("最新版本", "Latest versions")}</Button>}
    </QueryState>
  </CorePage>;
}
