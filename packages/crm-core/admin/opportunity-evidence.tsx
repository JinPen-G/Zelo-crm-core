/** 成交依据选择来自本人商机附件。历史下载走原会话授权的关闭结果。 */
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Alert, Button, QueryState, Select, useCoreRequest } from "@rental-os/platform-admin/core";
import { CrmAttachmentListSchema, CrmOpportunityEvidenceContentSchema, CrmOpportunityEvidenceListSchema } from "@rental-os/crm-core/contracts";

const attachmentsPath = (opportunityId: string) => `/attachments/opportunity/${encodeURIComponent(opportunityId)}`;

export function CrmEvidencePicker({ opportunityId, fileIds, disabled, onChange }: {
  opportunityId: string; fileIds: string[]; disabled: boolean; onChange(ids: string[]): void;
}) {
  const { request, queryKey } = useCoreRequest();
  const [after, setAfter] = useState<string>(), [selected, setSelected] = useState<Array<{ value: string; label: string }>>([]);
  const attachments = useQuery({ queryKey: [...queryKey, "opportunity-attachment-choices", opportunityId, after], retry: false,
    queryFn: async ({ signal }) => CrmAttachmentListSchema.parse(await request(`${attachmentsPath(opportunityId)}/query`, {
      method: "post", data: { after }, signal
    })) });
  const options = [...new Map([
    ...selected.map(option => [option.value, option] as const),
    ...(attachments.data?.rows ?? []).map(row => [row.fileAssetId, { value: row.fileAssetId, label: row.fileName }] as const)
  ]).values()];
  return <div>
    <Select<string[]> aria-label="成交附件" placeholder="选取已上传的成交附件（可选）" mode="multiple" maxCount={10}
      value={fileIds} options={options} disabled={disabled || Boolean(attachments.error)} loading={attachments.isFetching}
      onChange={ids => { setSelected(options.filter(option => ids.includes(option.value))); onChange(ids); }} />
    {attachments.error && <Button disabled={disabled} onClick={() => void attachments.refetch()}>重新读取附件</Button>}
    {attachments.data?.next && <Button disabled={disabled} onClick={() => setAfter(attachments.data?.next)}>下一页附件</Button>}
    {after && <Button disabled={disabled} onClick={() => setAfter(undefined)}>第一页附件</Button>}
  </div>;
}

export function CrmEvidenceHistory({ opportunityId, closeId, canDownload }: { opportunityId: string; closeId: string; canDownload: boolean }) {
  const { request, queryKey } = useCoreRequest();
  const [visible, setVisible] = useState(false);
  const base = `${attachmentsPath(opportunityId)}/close-results/${encodeURIComponent(closeId)}`;
  const evidence = useQuery({ queryKey: [...queryKey, "opportunity-evidence", opportunityId, closeId], enabled: visible, retry: false,
    queryFn: async ({ signal }) => CrmOpportunityEvidenceListSchema.parse(await request(base, { signal })) });
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => controller.current?.abort(), [controller]);
  const download = useMutation({ retry: false, mutationFn: async (fileId: string) => {
    if (controller.current) throw Error("Evidence download is in progress");
    const active = new AbortController();
    controller.current = active;
    try {
      const file = CrmOpportunityEvidenceContentSchema.parse(await request(`${base}/file/${encodeURIComponent(fileId)}/content`, {
        method: "post", signal: active.signal, timeout: 60_000, retryAuthentication: false
      }));
      const content = Uint8Array.from(atob(file.base64), char => char.charCodeAt(0));
      if (active.signal.aborted || file.fileAssetId !== fileId || content.length !== file.sizeBytes)
        throw Error("Evidence bytes unavailable");
      const downloadUrl = URL.createObjectURL(new Blob([content], { type: "application/octet-stream" }));
      const link = document.createElement("a");
      link.href = downloadUrl; link.download = file.fileName;
      try { document.body.append(link); link.click(); }
      finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000); }
    } finally {
      controller.current = undefined;
    }
  } });
  return <div>
    {!visible && <Button onClick={() => setVisible(true)}>查看成交附件</Button>}
    {visible && <QueryState loading={evidence.isPending} error={evidence.error} onRetry={() => evidence.refetch()}>
      {evidence.data?.rows.length ? <ul>{evidence.data.rows.map(row => <li key={row.fileAssetId}>
        <span>{row.fileName} · {Math.ceil(row.sizeBytes / 1024)} KB</span>
        {canDownload && <Button disabled={download.isPending} onClick={() => download.mutate(row.fileAssetId)}>下载</Button>}
      </li>)}</ul> : <p>此关闭结果无附件。</p>}
      {download.isError && <Alert type="error" title="无法下载原成交附件" />}
    </QueryState>}
  </div>;
}
