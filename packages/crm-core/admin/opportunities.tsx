/** 客户商机工作页，保存和阶段变更复用同一原操作恢复机制。 */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, CorePage, Input, QueryState, Select, UnsavedChangesGuard, useCorePageHost, useCoreRequest } from "@rental-os/platform-admin/core";
import { useAdminSession } from "@rental-os/platform-admin/runtime";
import { clearSettingsReference, readSettingsReference, retainSettingsReference } from "@rental-os/platform-admin/forms";
import { CRM_CORE_ID, CrmCurrencySchema, CrmIdSchema, CrmRevisionSchema } from "@rental-os/crm-core/contracts";
import { CreateCrmOpportunitySchema, CrmOpportunityCreateOptionsSchema, CrmOpportunityDetailSchema, CrmOpportunityListSchema,
  CrmOpportunityReceiptLookupSchema, CrmOpportunityReceiptSchema, CrmOpportunityTimelineSchema, CrmOpportunityCloseHistorySchema,
  MoveCrmOpportunitySchema, UpdateCrmOpportunitySchema, CrmOpportunityMigrationPreviewSchema } from "@rental-os/crm-core/opportunity-contracts";
import type { z } from "zod";
import { OpportunityStakeholders } from "./opportunity-stakeholders";
import { CrmOpportunityTasks } from "./opportunity-tasks";
import { CrmEvidenceHistory } from "./opportunity-evidence";
import { CrmOpportunityMigration } from "./opportunity-migration";
import { CrmOpportunityResolution, type CrmResolutionDraft } from "./opportunity-resolution";

export const crmOpportunityPagePermissions = [{ resource: "customer", action: "read" }, { resource: "opportunity", action: "read" }];
const storage = () => { try { return window.localStorage; } catch { return undefined; } };
type Reference = { operationId: string };
type MoveIntent = { opportunityId: string; stageId: string; revision: number };
type Detail = z.infer<typeof CrmOpportunityDetailSchema>;
type Options = z.infer<typeof CrmOpportunityCreateOptionsSchema>;
type Currency = z.infer<typeof CrmCurrencySchema>;
type Draft = { title: string; date: string; amount: string; currency?: Currency;
  probability: string; probabilityReason: string; probabilityMode: "keep" | "default" | "manual" }
  & ({ kind: "create"; options: Options } | { kind: "edit"; detail: Detail });
function parseReference(value: unknown): Reference | null {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1 || !("operationId" in value)) return null;
  const parsed = CrmIdSchema.safeParse(value.operationId);
  return parsed.success ? { operationId: parsed.data } : null;
}
function rejected(error: unknown) {
  const response = (error as { response?: { status?: number; data?: { code?: string; message?: string } } })?.response;
  const code = response?.data?.code;
  const status = response?.status;
  return ((status === 400 && code === "input_invalid") || (status === 403 && code === "denied")
    || (status === 404 && code === "not_found") || (status === 409 && (code === "revision_conflict" || code === "state_conflict")))
    ? response?.data?.message || "操作被拒绝，请检查输入或权限" : undefined;
}

export function CrmOpportunitiesPage() {
  const host = useCorePageHost(), session = useAdminSession();
  const customerId = CrmIdSchema.safeParse(host.params?.customerId);
  const record = CrmIdSchema.optional().safeParse(host.params?.opportunityId);
  const stage = CrmIdSchema.optional().safeParse(host.params?.stageId);
  const revision = CrmRevisionSchema.optional().safeParse(host.params?.revision === undefined ? undefined : Number(host.params.revision));
  if (!customerId.success || !record.success || !stage.success || !revision.success || !session.tenant?.tenantId || !session.user?.id)
    return <CorePage><p>该客户或商机不可用。</p></CorePage>;
  const moveIntent = record.data && stage.data && revision.data ? { opportunityId: record.data, stageId: stage.data, revision: revision.data } : undefined;
  return <Opportunities key={JSON.stringify([host.lifetimeKey, session.tenant.tenantId, session.user.id, customerId.data, record.data, moveIntent])}
    customerId={customerId.data} tenantId={session.tenant.tenantId} userId={session.user.id} initialOpportunity={record.data} initialMove={moveIntent} />;
}

function Opportunities({ customerId, tenantId, userId, initialOpportunity, initialMove }: {
  customerId: string; tenantId: string; userId: string; initialOpportunity?: string; initialMove?: MoveIntent;
}) {
  const host = useCorePageHost(), { request, queryKey } = useCoreRequest(), client = useQueryClient();
  const base = `/customers/${encodeURIComponent(customerId)}/opportunities`;
  const journalKey = JSON.stringify(["core-operation", tenantId, userId, CRM_CORE_ID, "opportunity", customerId]);
  const refreshJournal = () => readSettingsReference(storage(), journalKey, parseReference);
  const [journal, setJournal] = useState(refreshJournal), [busy, setBusy] = useState(false), [error, setError] = useState<string>();
  const [after, setAfter] = useState<string>(), [selected, setSelected] = useState(initialOpportunity);
  const [boardMove, setBoardMove] = useState(initialMove);
  const [before, setBefore] = useState<number>(), [draft, setDraft] = useState<Draft>();
  const [move, setMove] = useState<{ detail: Detail; stageId?: string; reason: string }>();
  const [resolution, setResolution] = useState<CrmResolutionDraft>(), [closeBefore, setCloseBefore] = useState<number>();
  const [migration, setMigration] = useState<Detail>();
  const [tasksOpen, setTasksOpen] = useState(false), [tasksDirty, setTasksDirty] = useState(false);
  const [stakeholdersOpen, setStakeholdersOpen] = useState(false), [stakeholdersDirty, setStakeholdersDirty] = useState(false);
  const stakeholderRead = [{ resource: "contact", action: "read" }, { resource: "contact-point", action: "read" }];
  const canReadTasks = host.canAccess(CRM_CORE_ID, [{ resource: "task", action: "read" }]);
  const canProcessTasks = canReadTasks && host.canAccess(CRM_CORE_ID, [{ resource: "task", action: "process" }]);
  const canReadAttachments = host.canAccess(CRM_CORE_ID, [{ resource: "attachment", action: "read" }]);
  const canDownloadEvidence = canReadAttachments && host.canAccess(CRM_CORE_ID, [{ resource: "attachment", action: "download" }]);
  const canSeeStakeholders = host.canAccess(CRM_CORE_ID, stakeholderRead);
  const can = (action: "create" | "update" | "close" | "reopen" | "migrate") => host.canAccess(CRM_CORE_ID, [{ resource: "opportunity", action }]);
  const recordPath = selected ? `${base}/records/${encodeURIComponent(selected)}` : "";
  const list = useQuery({ queryKey: [...queryKey, "list", after], queryFn: async ({ signal }) =>
    CrmOpportunityListSchema.parse(await request(`${base}/query`, { method: "post", data: { after }, signal })), retry: false });
  const options = useQuery({ queryKey: [...queryKey, "options"], enabled: can("create"), queryFn: async ({ signal }) =>
    CrmOpportunityCreateOptionsSchema.parse(await request(`${base}/options`, { signal })), retry: false });
  const detail = useQuery({ queryKey: [...queryKey, "detail", selected], enabled: Boolean(selected), queryFn: async ({ signal }) => {
    const value = CrmOpportunityDetailSchema.parse(await request(recordPath, { signal }));
    if (value.opportunity.id !== selected || value.opportunity.customerId !== customerId) throw Error("Wrong opportunity scope");
    return value;
  }, retry: false });
  const timeline = useQuery({ queryKey: [...queryKey, "timeline", selected, before], enabled: Boolean(selected), queryFn: async ({ signal }) =>
    CrmOpportunityTimelineSchema.parse(await request(`${recordPath}/stages`, { method: "post", data: { before }, signal })), retry: false });
  const closeHistory = useQuery({ queryKey: [...queryKey, "close-history", selected, closeBefore], enabled: Boolean(selected), queryFn: async ({ signal }) =>
    CrmOpportunityCloseHistorySchema.parse(await request(`${recordPath}/close-history`, { method: "post", data: { before: closeBefore }, signal })), retry: false });
  useEffect(() => {
    const sync = (event: StorageEvent) => { if (event.key === null || event.key === journalKey) setJournal(refreshJournal()); };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [journalKey]);
  const clear = (reference: Reference) => { clearSettingsReference(storage(), journalKey, reference); setJournal(refreshJournal()); };
  const select = (id: string) => {
    setSelected(id); setBefore(undefined); setCloseBefore(undefined); setStakeholdersOpen(false); setStakeholdersDirty(false); setTasksOpen(false); setTasksDirty(false);
  };
  const run = async (work: () => Promise<void>, propagate = false) => {
    setBusy(true); setError(undefined);
    try {
      if (!navigator.locks) throw Error("Browser lock unavailable");
      await navigator.locks.request(journalKey, { ifAvailable: true }, async lock => {
        if (!lock) throw Error("Operation busy");
        await work();
      });
    } catch (failure) {
      setError(rejected(failure) ?? "操作未确认，请检查输入或核对原操作。");
      if (propagate) throw failure;
    }
    finally { setBusy(false); }
  };
  const confirmed = async (reference: Reference, id: string) => {
    clear(reference); setDraft(undefined); setMove(undefined); setResolution(undefined); setMigration(undefined); select(id);
    await client.invalidateQueries({ queryKey });
  };
  const submit = (url: string, action: z.infer<typeof CrmOpportunityReceiptSchema>["action"], parse: (operationId: string) => unknown, id?: string, propagate = false) => run(async () => {
    const pending = refreshJournal();
    if (pending.blocked || pending.pending) throw Error("Original operation pending");
    const reference = { operationId: crypto.randomUUID() }, data = parse(reference.operationId);
    retainSettingsReference(storage(), journalKey, reference); setJournal(refreshJournal());
    try {
      const receipt = CrmOpportunityReceiptSchema.parse(await request(url, { method: "post", data, retryAuthentication: false }));
      if (receipt.operationId !== reference.operationId || receipt.customerId !== customerId || receipt.action !== action
        || (id !== undefined && receipt.opportunityId !== id)) throw Error("Wrong opportunity receipt");
      await confirmed(reference, receipt.opportunityId);
    } catch (failure) {
      if (rejected(failure)) clear(reference);
      throw failure;
    }
  }, propagate);
  const reconcile = () => run(async () => {
    const reference = refreshJournal().pending;
    if (!reference) return;
    const result = CrmOpportunityReceiptLookupSchema.parse(await request(`${base}/operations/${encodeURIComponent(reference.operationId)}`));
    if (result.status !== "recorded" || result.receipt.operationId !== reference.operationId || result.receipt.customerId !== customerId)
      throw Error("Original result unavailable");
    await confirmed(reference, result.receipt.opportunityId);
  });
  const save = (value: Draft) => {
    const fields = value.kind === "create" ? value.options.fields : value.detail.fields;
    const expectedAmount = fields.writeAmount ? value.amount.trim() ? { value: value.amount.trim(), currency: value.currency } : null : undefined;
    if (value.kind === "create") return submit(base, "created", operationId => CreateCrmOpportunitySchema.parse({
      operationId, title: value.title, expectedPipelineVersion: value.options.pipeline.version,
      expectedAmount: expectedAmount ?? undefined, expectedCloseDate: value.date || undefined
    }));
    const record = value.detail.opportunity;
    return submit(`${base}/records/${encodeURIComponent(record.id)}/update`, "updated", operationId => UpdateCrmOpportunitySchema.parse({
      operationId, expectedRevision: record.revision, title: value.title, expectedAmount, expectedCloseDate: value.date || null,
      probabilityOverride: value.probabilityMode === "keep" ? undefined : value.probabilityMode === "default" ? null
        : { value: value.probability.trim() ? Number(value.probability) : NaN, reason: value.probabilityReason }
    }), record.id);
  };
  const disabled = busy || journal.blocked || Boolean(journal.pending), editing = Boolean(draft || move || resolution || migration || stakeholdersDirty || tasksDirty);
  const allowedStages = move?.detail.pipeline.stages.filter((stage, i, all) => stage.id !== move.detail.opportunity.stageId
    && (move.detail.fields.redirectStage || i === all.findIndex(item => item.id === move.detail.opportunity.stageId) + 1)) ?? [];
  const beginCreate = (value: Options) => setDraft({ kind: "create", options: value, title: "", date: "", amount: "", currency: value.defaultCurrency,
    probabilityMode: "keep", probability: "", probabilityReason: "" });
  const beginEdit = (value: Detail) => setDraft({ kind: "edit", detail: value, title: value.opportunity.title,
    date: value.opportunity.expectedCloseDate ?? "", amount: value.opportunity.expectedAmount?.value ?? "",
    currency: value.opportunity.expectedAmount?.currency ?? options.data?.defaultCurrency,
    probabilityMode: "keep", probability: "", probabilityReason: "" });
  const selectedDetail = detail.data, createOptions = options.data;
  const canUpdate = can("update");
  useEffect(() => {
    if (!boardMove || detail.isFetching || detail.isError || !selectedDetail || disabled) return;
    setBoardMove(undefined);
    const record = selectedDetail.opportunity;
    if (!canUpdate || record.id !== boardMove.opportunityId || record.revision !== boardMove.revision || record.status !== "open") {
      setError("商机或权限已变化，请从看板刷新后重试。");
      return;
    }
    const stages = selectedDetail.pipeline.stages;
    const target = stages.findIndex(stage => stage.id === boardMove.stageId), from = stages.findIndex(stage => stage.id === record.stageId);
    if (target < 0 || from < 0 || target === from || (!selectedDetail.fields.redirectStage && target !== from + 1)) {
      setError("当前无法进入看板选中的阶段。");
      return;
    }
    setMove({ detail: selectedDetail, stageId: boardMove.stageId, reason: "" });
  }, [boardMove, canUpdate, detail.isError, detail.isFetching, disabled, selectedDetail]);
  const displayed = selectedDetail?.opportunity, fields = draft && (draft.kind === "create" ? draft.options.fields : draft.detail.fields);
  return <CorePage actions={[
    { id: "back", kind: "navigate", label: "客户资料", to: { coreId: CRM_CORE_ID, pageId: "customer-detail", params: { customerId } } },
    { id: "board", kind: "navigate", label: "销售看板", to: { coreId: CRM_CORE_ID, pageId: "opportunity-board" } },
    ...(displayed ? [{ id: "activities", kind: "navigate" as const, label: "活动记录", disabled: disabled || editing,
      permissions: [{ resource: "customer", action: "read" }, { resource: "opportunity", action: "read" }, { resource: "activity", action: "read" }],
      to: { coreId: CRM_CORE_ID, pageId: "opportunity-activities", params: { customerId, opportunityId: displayed.id } } }] : [])
  ]}>
    <UnsavedChangesGuard dirty={editing || Boolean(journal.pending)} busy={busy} />
    {journal.blocked && <Alert type="error" title="无法保留商机操作记录" />}
    {journal.pending && <Alert type="warning" title="商机结果待核对" description={<Button disabled={busy} onClick={() => void reconcile()}>核对原操作</Button>} />}
    {error && <Alert type="error" title={error} />}
    {options.error && <Alert type="error" title="无法读取当前销售流程" />}
    {createOptions && createOptions.canCreate !== false && can("create") && <Button disabled={disabled || editing || list.isError} onClick={() => beginCreate(createOptions)}>新建商机</Button>}
    <QueryState loading={list.isPending} error={list.error} onRetry={async () => { await list.refetch(); }}>
      {list.data?.rows.length ? <ul>{list.data.rows.map(row => <li key={row.id}>
        <Button disabled={disabled || editing} onClick={() => select(row.id)}>{row.title}</Button>
      </li>)}</ul> : <p>暂无商机。</p>}
      {list.data?.next && <Button disabled={editing} onClick={() => setAfter(list.data?.next)}>下一页</Button>}
      {after && <Button disabled={editing} onClick={() => setAfter(undefined)}>第一页</Button>}
    </QueryState>
    {selected && <QueryState loading={detail.isPending || timeline.isPending || closeHistory.isPending} error={detail.error || timeline.error || closeHistory.error}
      onRetry={async () => { await detail.refetch(); await timeline.refetch(); await closeHistory.refetch(); }}>
      {displayed && selectedDetail && <section>
        <h2>{displayed.title}</h2>
        <p>{displayed.status === "open" ? "进行中" : displayed.status === "won" ? "赢单" : "失单"} ·
          {" "}{selectedDetail.pipeline.stages.find(stage => stage.id === displayed.stageId)?.name} · v{displayed.pipelineVersion}</p>
        {displayed.expectedCloseDate && <p>预计成交 {displayed.expectedCloseDate}</p>}
        {displayed.expectedAmount && <p>预计金额 {displayed.expectedAmount.value} {displayed.expectedAmount.currency}</p>}
        {displayed.probability && <p>预测概率 {displayed.probability.value}%{displayed.probability.source === "manual" && ` · ${displayed.probability.reason}`}</p>}
        {displayed.status === "open" && can("update") && <>
          <Button disabled={disabled || editing || detail.isFetching} onClick={() => beginEdit(selectedDetail)}>编辑</Button>
          <Button disabled={disabled || editing || detail.isFetching} onClick={() => setMove({ detail: selectedDetail, reason: "" })}>调整阶段</Button>
        </>}
        {displayed.status === "open" && displayed.pipelineVersion < selectedDetail.currentPipeline.version && can("migrate")
          && <Button disabled={disabled || editing || detail.isFetching} onClick={() => setMigration(selectedDetail)}>迁移销售流程</Button>}
        {displayed.status === "open" && can("close") && <>
          {selectedDetail.fields.writeAmount && <Button disabled={disabled || editing || detail.isFetching}
            onClick={() => setResolution({ kind: "won", detail: selectedDetail })}>标记赢单</Button>}
          <Button disabled={disabled || editing || detail.isFetching} onClick={() => setResolution({ kind: "lost", detail: selectedDetail })}>标记失单</Button>
        </>}
        {displayed.status !== "open" && can("reopen") && <Button disabled={disabled || editing || detail.isFetching}
          onClick={() => setResolution({ kind: "reopen", detail: selectedDetail })}>重开商机</Button>}
        {canSeeStakeholders && <Button disabled={disabled || editing} onClick={() => setStakeholdersOpen(!stakeholdersOpen)}>
          {stakeholdersOpen ? "收起采购参与人" : "采购参与人"}
        </Button>}
        {stakeholdersOpen && canSeeStakeholders && <OpportunityStakeholders key={displayed.id} customerId={customerId}
          opportunityId={displayed.id} recordPath={recordPath} onEditing={setStakeholdersDirty}
          canEdit={displayed.status === "open" && host.canAccess(CRM_CORE_ID, [{ resource: "opportunity", action: "stakeholder-edit" }])}
          disabled={disabled || Boolean(draft || move || resolution || migration)}
          submit={(action, parse, propagate) => submit(`${recordPath}/stakeholders/change`, action, parse, displayed.id, propagate)} />}
        {canReadTasks && <Button disabled={disabled || editing} onClick={() => setTasksOpen(!tasksOpen)}>
          {tasksOpen ? "收起待办" : "商机待办"}</Button>}
        {tasksOpen && canReadTasks && <CrmOpportunityTasks key={displayed.id} recordPath={recordPath}
          canCreate={canProcessTasks && host.canAccess(CRM_CORE_ID, [{ resource: "task", action: "create" }])}
          canProcess={canProcessTasks} onEditing={setTasksDirty}
          disabled={disabled || Boolean(draft || move || resolution || migration || stakeholdersDirty)}
          submit={(action, parse, taskId) => submit(taskId ? `${recordPath}/tasks/${encodeURIComponent(taskId)}/resolve`
            : `${recordPath}/tasks`, action, parse, displayed.id)} />}
        <h3>阶段记录</h3>
        <ul>{timeline.data?.entries.map(event => <li key={event.revision}>{new Date(event.at).toLocaleString()} · v{event.pipelineVersion} ·
          {" "}{event.stageName ?? event.stageId}{event.reopenedCloseId ? " · 重开" : event.previousPipelineVersion !== undefined
            && event.previousPipelineVersion !== event.pipelineVersion ? ` · 从 v${event.previousPipelineVersion} 迁移` : ""}{event.reason ? ` · ${event.reason}` : ""}</li>)}</ul>
        {timeline.data?.next && <Button onClick={() => setBefore(timeline.data?.next)}>更早阶段记录</Button>}
        {before && <Button onClick={() => setBefore(undefined)}>最新阶段记录</Button>}
        {Boolean(closeHistory.data?.entries.length) && <>
          <h3>关闭历史</h3>
          {closeHistory.data?.entries.map(result => <details key={result.id}>
            <summary>{result.outcome === "won" ? "赢单" : "失单"} · {result.date} · {result.stageName}（v{result.pipelineVersion}）
              {result.id === displayed.currentCloseId ? " · 当前结果" : " · 历史结果"}</summary>
            {result.expectedAmount && <p>关闭时预计金额 {result.expectedAmount.value} {result.expectedAmount.currency}</p>}
            {result.outcome === "won" ? <>
              {result.amount && <p>成交总额 {result.amount.value} {result.amount.currency}</p>}
              {result.zeroReason && <p>零额原因 {result.zeroReason}</p>}
              {canReadAttachments && <CrmEvidenceHistory opportunityId={displayed.id} closeId={result.id} canDownload={canDownloadEvidence} />}
              <p>{result.evidence.source} · {result.evidence.description} · {result.evidence.verification === "verified" ? "已人工核验" : "待核验"}</p>
            </> : <p>{result.reason}{result.competitor && ` · ${result.competitor}`}{result.note && ` · ${result.note}`}</p>}
          </details>)}
          {closeHistory.data?.next && <Button onClick={() => setCloseBefore(closeHistory.data?.next)}>更早关闭记录</Button>}
          {closeBefore && <Button onClick={() => setCloseBefore(undefined)}>最新关闭记录</Button>}
        </>}
      </section>}
    </QueryState>}
    {draft && fields && <section>
      <h2>{draft.kind === "create" ? "新建商机" : "编辑商机"}</h2>
      <label>商机名称<Input disabled={disabled} value={draft.title} maxLength={160} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
      <label>预计成交日期<Input disabled={disabled} type="date" value={draft.date} onChange={event => setDraft({ ...draft, date: event.target.value })} /></label>
      {fields.writeAmount && <>
        <label>预计金额<Input disabled={disabled} inputMode="decimal" value={draft.amount} onChange={event => setDraft({ ...draft, amount: event.target.value })} /></label>
        <Select aria-label="预计金额币种" placeholder="选择币种" disabled={disabled} value={draft.currency}
          options={CrmCurrencySchema.options.map(currency => ({ value: currency, label: currency }))}
          onChange={currency => setDraft({ ...draft, currency })} />
      </>}
      {draft.kind === "edit" && fields.overrideProbability && <>
        <Select aria-label="预测概率设置" disabled={disabled} value={draft.probabilityMode} options={[
          { value: "keep", label: "保持原概率" }, { value: "default", label: "恢复阶段默认概率" }, { value: "manual", label: "手工设置概率" }
        ]} onChange={probabilityMode => setDraft({ ...draft, probabilityMode })} />
        {draft.probabilityMode === "manual" && <>
          <label>预测概率 (%)<Input disabled={disabled} type="number" min={0} max={100} value={draft.probability}
            onChange={event => setDraft({ ...draft, probability: event.target.value })} /></label>
          <label>覆盖原因<Input disabled={disabled} value={draft.probabilityReason} maxLength={240}
            onChange={event => setDraft({ ...draft, probabilityReason: event.target.value })} /></label>
        </>}
      </>}
      <Button type="primary" disabled={disabled || !draft.title.trim()} onClick={() => void save(draft)}>保存商机</Button>
      <Button disabled={disabled} onClick={() => setDraft(undefined)}>取消</Button>
    </section>}
    {move && <section>
      <h2>调整阶段</h2>
      {allowedStages.length === 0 && <p>当前没有可进入的阶段。</p>}
      <Select aria-label="目标阶段" disabled={disabled} value={move.stageId} options={allowedStages.map(stage => ({ value: stage.id, label: stage.name }))}
        onChange={stageId => setMove({ ...move, stageId })} />
      <label>调整原因<Input disabled={disabled} value={move.reason} maxLength={240} onChange={event => setMove({ ...move, reason: event.target.value })} /></label>
      <Button disabled={disabled || !move.stageId || !move.reason.trim()} onClick={() => {
        const record = move.detail.opportunity;
        void submit(`${base}/records/${encodeURIComponent(record.id)}/move`, "moved", operationId =>
          MoveCrmOpportunitySchema.parse({ operationId, expectedRevision: record.revision, stageId: move.stageId, reason: move.reason }), record.id);
      }}>确认调整</Button>
      <Button disabled={disabled} onClick={() => setMove(undefined)}>取消</Button>
    </section>}
    {migration && <CrmOpportunityMigration detail={migration} disabled={disabled} cancel={() => { setMigration(undefined); void detail.refetch(); }}
      load={async selection => {
        try {
          return CrmOpportunityMigrationPreviewSchema.parse(await request(`${recordPath}/migration-preview`,
            { method: "post", data: selection, retryAuthentication: false }));
        } catch (failure) {
          throw Error(rejected(failure) ?? "无法预览迁移，请重新读取商机。");
        }
      }}
      submit={parse => submit(`${recordPath}/migrate`, "migrated", parse, migration.opportunity.id)} />}
    {resolution && <CrmOpportunityResolution key={`${resolution.kind}/${resolution.detail.opportunity.id}`}
      draft={resolution} disabled={disabled} canReadAttachments={canReadAttachments}
      canReadTasks={canReadTasks} canProcessTasks={canProcessTasks} recordPath={recordPath} initialCurrency={options.data?.defaultCurrency} cancel={() => setResolution(undefined)}
      submit={(action, parse, id) => submit(`${base}/records/${encodeURIComponent(id)}/${action === "closed" ? "close" : "reopen"}`,
        action, parse, id)} />}
  </CorePage>;
}
