/** 附件上传按原会话恢复，下载始终经 CRM 当前授权入口。 */
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useCorePageHost, useCoreRequest } from "@rental-os/platform-admin/core";
import { ActionButton, Alert, Button, ConfirmAction, Input, ListSection, QueryState, Table } from "@rental-os/platform-admin/ui";
import { clearSettingsReference, readSettingsReference, retainSettingsReference } from "@rental-os/platform-admin/forms";
import { z } from "zod";
import { BeginCrmAttachmentSchema, CRM_CORE_ID, CrmActivityAttachmentHistorySchema, CrmAttachmentContentSchema,
  CrmAttachmentDetachReceiptSchema, CrmAttachmentListSchema, CrmAttachmentSchema, CrmAttachmentSessionSchema,
  CrmFileIdSchema, CrmIdSchema, type CrmAttachmentScope } from "@rental-os/crm-core/contracts";

const reference = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("upload"), operationId: CrmIdSchema, phase: z.enum(["prepared", "put_pending"]) }).strict(),
  z.object({ kind: z.literal("detach"), operationId: CrmIdSchema, fileId: CrmFileIdSchema }).strict()
]);
type Reference = z.infer<typeof reference>;
type UploadReference = Extract<Reference, { kind: "upload" }>;
type Row = z.infer<typeof CrmActivityAttachmentHistorySchema>["rows"][number];
const storage = () => { try { return window.localStorage; } catch { return undefined; } };
const parseReference = (value: unknown) => { const parsed = reference.safeParse(value); return parsed.success ? parsed.data : null; };

export function CrmActivityAttachments({ activityId, tenantId, userId, readOnly, close }: {
  activityId: string; tenantId: string; userId: string; readOnly: boolean; close(): void;
}) {
  return <CrmObjectAttachments scope={{ objectType: "activity", objectId: activityId }}
    tenantId={tenantId} userId={userId} readOnly={readOnly} close={close} />;
}
export function CrmObjectAttachments({ scope, tenantId, userId, readOnly, close }: {
  scope: CrmAttachmentScope; tenantId: string; userId: string; readOnly: boolean; close(): void;
}) {
  const host = useCorePageHost(), { request, queryKey } = useCoreRequest();
  const can = (action: string) => host.canAccess(CRM_CORE_ID, [{ resource: "attachment", action }]);
  const key = JSON.stringify(["core-operation", tenantId, userId, CRM_CORE_ID, `${scope.objectType}-attachment`, scope.objectId]);
  const readJournal = () => readSettingsReference(storage(), key, parseReference);
  const [journal, setJournal] = useState(readJournal), [file, setFile] = useState<File>();
  const [history, setHistory] = useState(false), [after, setAfter] = useState<string>();
  const [message, setMessage] = useState<string>(), [working, setWorking] = useState(false);
  const [uploadSession, setUploadSession] = useState<{ sessionId: string; fileAssetId: string }>();
  const current = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const sync = (event: StorageEvent) => { if (event.key === null || event.key === key) setJournal(readJournal()); };
    window.addEventListener("storage", sync);
    return () => { window.removeEventListener("storage", sync); current.current?.abort(); };
  }, [key]);

  const base = `/attachments/${scope.objectType}/${encodeURIComponent(scope.objectId)}`;
  const query = useQuery({ queryKey: [...queryKey, `${scope.objectType}-attachments`, scope.objectId, history, after], enabled: can("read"),
    retry: false, refetchOnWindowFocus: false, queryFn: async ({ signal }) => {
      const path = history ? "history/query" : "query";
      const value = await request(`${base}/${path}`, { method: "post", data: { after }, signal, retryAuthentication: false });
      if (history) return CrmActivityAttachmentHistorySchema.parse(value);
      const list = CrmAttachmentListSchema.parse(value);
      return { ...list, rows: list.rows.map(row => ({ ...row, attachedAt: row.createdAt, detachedAt: undefined })) };
    } });
  const finish = (value: Reference) => {
    clearSettingsReference(storage(), key, value);
    setJournal(readJournal()); setFile(undefined); setUploadSession(undefined);
  };
  const run = async (work: (signal: AbortSignal) => Promise<void>) => {
    if (current.current) throw Error("attachment operation already in flight");
    const controller = new AbortController(); current.current = controller; setWorking(true); setMessage(undefined);
    try {
      if (!navigator.locks) throw Error("attachment operation lock unavailable");
      await navigator.locks.request(key, { ifAvailable: true }, async lock => {
        if (!lock || controller.signal.aborted) throw Error("attachment operation unavailable");
        await work(controller.signal);
      });
      if (!controller.signal.aborted) await query.refetch();
    } catch (error) {
      if (!controller.signal.aborted) {
        const status = (error as { response?: { status?: number } })?.response?.status;
        setMessage(status === 503 ? "附件服务暂不可用。" : "操作未确认，请核对原上传或解绑结果。");
      }
      throw error;
    }
    finally { current.current = undefined; if (!controller.signal.aborted) setWorking(false); }
  };
  const complete = async (signal: AbortSignal, value: Reference, expected: { sessionId: string; fileAssetId: string }) => {
    const result = CrmAttachmentSchema.parse(await request(`${base}/upload/${encodeURIComponent(expected.sessionId)}/complete`, {
      method: "post", data: {}, signal, retryAuthentication: false, timeout: 60_000
    }));
    if (result.fileAssetId !== expected.fileAssetId || signal.aborted) throw Error("attachment result mismatch");
    finish(value);
  };
  const upload = (selected: File, resume: boolean) => run(async signal => {
    const loaded = readJournal();
    if (readOnly || loaded.blocked || (resume ? loaded.pending?.kind !== "upload" || loaded.pending.phase !== "prepared" : loaded.pending))
      throw Error("attachment operation unavailable");
    const value: UploadReference = resume && loaded.pending?.kind === "upload" ? loaded.pending
      : { kind: "upload", operationId: crypto.randomUUID(), phase: "prepared" };
    const metadata = BeginCrmAttachmentSchema.parse({ operationId: value.operationId, fileName: selected.name, mimeType: selected.type, sizeBytes: selected.size });
    retainSettingsReference(storage(), key, value); setJournal(readJournal());
    const session = CrmAttachmentSessionSchema.parse(await request(`${base}/upload`, { method: "post", data: metadata, signal, retryAuthentication: false }));
    if (session.status !== "pending_upload" || !session.uploadUrl || Date.parse(session.expiresAt) <= Date.now()) throw Error("original upload is unavailable");
    const target = new URL(session.uploadUrl);
    if (target.protocol !== "https:" || target.username || target.password) throw Error("invalid upload target");
    const headers = new Headers(session.uploadHeaders);
    if (headers.has("authorization") || headers.has("cookie")) throw Error("invalid upload headers");
    // 仍持原浏览器锁。PUT 一旦可能派发，后续进入只核对/完成原会话。
    const saved = storage(), dispatched: UploadReference = { ...value, phase: "put_pending" };
    if (!saved || saved.getItem(key) !== JSON.stringify(value) || signal.aborted) throw Error("attachment journal changed");
    saved.setItem(key, JSON.stringify(dispatched));
    if (saved.getItem(key) !== JSON.stringify(dispatched)) throw Error("attachment dispatch not recorded");
    setJournal(readJournal());
    const result = await fetch(target, { method: "PUT", headers, body: selected, signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
    if (!result.ok) throw Error("original upload not confirmed");
    await complete(signal, dispatched, session);
  });
  const detach = async (signal: AbortSignal, value: Extract<Reference, { kind: "detach" }>) => {
    const result = CrmAttachmentDetachReceiptSchema.parse(await request(`${base}/file/${encodeURIComponent(value.fileId)}/detach`, {
      method: "post", data: { operationId: value.operationId }, signal, retryAuthentication: false
    }));
    if (result.fileAssetId !== value.fileId || result.operationId !== value.operationId || signal.aborted) throw Error("detach result mismatch");
    finish(value);
  };
  const recover = () => run(async signal => {
    const value = readJournal().pending;
    if (!value || readOnly) throw Error("original attachment operation unavailable");
    if (value.kind === "detach") return detach(signal, value);
    const session = CrmAttachmentSessionSchema.parse(await request(`${base}/upload/operation`, {
      method: "post", data: { operationId: value.operationId }, signal, retryAuthentication: false
    }));
    if (signal.aborted) return;
    if (["completed", "failed", "expired", "cancelled"].includes(session.status)) finish(value);
    else if (value.phase === "put_pending" && (session.status === "pending_upload" || session.status === "freeze_pending"))
      setUploadSession({ sessionId: session.sessionId, fileAssetId: session.fileAssetId });
    else if (session.status === "pending_upload" && value.phase === "prepared") setMessage("已找到原会话，请选择原文件继续。");
    else throw Error("original upload status unavailable");
  });
  const download = (id: string) => run(async signal => {
    const path = `${base}${history ? "/history" : ""}/file/${encodeURIComponent(id)}/content`;
    const file = CrmAttachmentContentSchema.parse(await request(path, { method: "post", signal, timeout: 60_000, retryAuthentication: false }));
    const content = Uint8Array.from(atob(file.base64), char => char.charCodeAt(0));
    if (signal.aborted || id !== file.fileAssetId || content.length !== file.sizeBytes) throw Error("attachment content unavailable");
    const url = URL.createObjectURL(new Blob([content], { type: "application/octet-stream" }));
    const link = document.createElement("a"); link.href = url; link.download = file.fileName;
    try { document.body.append(link); link.click(); }
    finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
  });
  const locked = working || readOnly || query.isError || !query.isSuccess || journal.blocked || Boolean(journal.pending);
  const resumeUpload = journal.pending?.kind === "upload" && journal.pending.phase === "prepared";
  const showFile = !history && !readOnly && can("upload") && (!journal.pending || resumeUpload);
  const disableFile = working || journal.blocked || query.isError || !query.isSuccess;

  return <ListSection title={history ? "活动附件历史" : scope.objectType === "lead" ? "线索附件" : "活动附件"}>
    {scope.objectType === "activity" && <Button disabled={working} onClick={() => { setHistory(!history); setAfter(undefined); }}>{history ? "当前附件" : "附件历史"}</Button>}
    <Button disabled={working} onClick={close}>关闭附件</Button>
    {message && <Alert type="warning" title={message} />}
    {journal.blocked && <Alert type="warning" title="无法保存附件原操作编号" />}
    {journal.pending && <>
      <Alert type="warning" title="附件操作待核对" />
      <ActionButton disabled={working || readOnly} label="核对原操作" onAction={recover} />
    </>}
    {uploadSession && journal.pending?.kind === "upload" &&
      <ActionButton disabled={working || readOnly} label="完成原上传" onAction={() => run(signal => complete(signal, journal.pending!, uploadSession))} />}
    {showFile && <>
      <Input type="file" aria-label="选择附件" accept="application/pdf,image/jpeg,image/png,text/plain"
        disabled={disableFile} onChange={event => setFile(event.target.files?.[0])} />
      <ActionButton disabled={disableFile || !file} label={resumeUpload ? "选择原文件继续上传" : "上传附件"}
        onAction={async () => { if (!file) throw Error("attachment file unavailable"); await upload(file, resumeUpload); }} />
    </>}
    <QueryState loading={query.isPending} error={query.error} onRetry={() => query.refetch()}>
      {!query.error && <Table<Row> rowKey="fileAssetId" dataSource={query.data?.rows ?? []} pagination={false} columns={[
        { title: "文件", dataIndex: "fileName" },
        { title: "状态", render: (_, row) => row.detachedAt ? "已解除关联" : "已关联" },
        { title: "操作", render: (_, row) => <>
          {can("download") && <ActionButton disabled={working} label="下载" onAction={() => download(row.fileAssetId)} />}
          {!history && !readOnly && can("detach") && <ConfirmAction disabled={locked} label="解除关联" prompt="确认解除此附件的普通关联？"
            onConfirm={() => run(async signal => {
              const loaded = readJournal();
              if (loaded.pending || loaded.blocked) throw Error("attachment operation unavailable");
              const value = { kind: "detach", operationId: crypto.randomUUID(), fileId: row.fileAssetId } as const;
              retainSettingsReference(storage(), key, value); setJournal(readJournal()); await detach(signal, value);
            })} />}
        </> }
      ]} />}
    </QueryState>
    {after && <Button disabled={working} onClick={() => setAfter(undefined)}>第一页</Button>}
    {query.data?.next && !query.error && <Button disabled={working} onClick={() => setAfter(query.data?.next)}>下一页</Button>}
  </ListSection>;
}
