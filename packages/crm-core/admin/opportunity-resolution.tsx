/** 赢单、失单与重开表单。提交及原操作恢复沿商机工作页。 */
import { useState } from "react";
import { Button, Input, Select } from "@rental-os/platform-admin/core";
import { CrmCurrencySchema } from "@rental-os/crm-core/contracts";
import { CloseCrmOpportunitySchema, ReopenCrmOpportunitySchema,
  type CrmOpportunityDetailSchema } from "@rental-os/crm-core/opportunity-contracts";
import type { z } from "zod";
import { CrmCloseTasks } from "./opportunity-tasks";
import type { CrmOpportunityTaskPlanItem } from "@rental-os/crm-core/opportunity-contracts";
import { CrmEvidencePicker } from "./opportunity-evidence";

type Detail = z.infer<typeof CrmOpportunityDetailSchema>;
type Currency = z.infer<typeof CrmCurrencySchema>;
export type CrmResolutionDraft = { kind: "won" | "lost" | "reopen"; detail: Detail };
export type SubmitCrmResolution = (action: "closed" | "reopened", parse: (operationId: string) => unknown, id: string) => Promise<void>;

export function CrmOpportunityResolution({ draft, disabled, initialCurrency, canReadAttachments, canReadTasks, canProcessTasks, recordPath, submit, cancel }: {
  draft: CrmResolutionDraft; disabled: boolean; initialCurrency?: Currency; canReadAttachments: boolean; canReadTasks: boolean; canProcessTasks: boolean; recordPath: string;
  submit: SubmitCrmResolution; cancel(): void;
}) {
  const record = draft.detail.opportunity;
  const [taskPlan, setTaskPlan] = useState<CrmOpportunityTaskPlanItem[]>();
  const [fileIds, setFileIds] = useState<string[]>([]);
  const [date, setDate] = useState(draft.detail.today), [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState(record.expectedAmount?.currency ?? initialCurrency);
  const [reason, setReason] = useState(""), [source, setSource] = useState(""), [description, setDescription] = useState("");
  const [competitor, setCompetitor] = useState(""), [note, setNote] = useState("");
  const [verification, setVerification] = useState<"reported" | "verified">("reported");
  const [stageId, setStageId] = useState<string>(), [basis, setBasis] = useState<"correction" | "resumed_purchase">();
  const zero = /^0(?:\.0{1,2})?$/.test(amount.trim());
  const common = { expectedRevision: record.revision };
  const closing = { ...common, taskPlan: taskPlan?.length ? taskPlan : undefined };
  const action = draft.kind === "reopen" ? "reopened" : "closed";
  const schema = draft.kind === "reopen" ? ReopenCrmOpportunitySchema : CloseCrmOpportunitySchema;
  const payload = draft.kind === "reopen" ? { ...common, closeId: record.currentCloseId, stageId, basis, reason,
    expectedPipelineVersion: draft.detail.currentPipeline.version }
    : draft.kind === "won" ? { ...closing, date, outcome: "won", amount: { value: amount.trim(), currency },
      zeroReason: zero ? reason : undefined, evidence: { source, description, verification, fileIds: fileIds.length ? fileIds : undefined } }
      : { ...closing, date, outcome: "lost", reason, competitor: competitor.trim() || undefined, note: note.trim() || undefined };
  const valid = schema.safeParse({ ...payload, operationId: "check" }).success;
  return <section>
    <h2>{draft.kind === "won" ? "标记赢单" : draft.kind === "lost" ? "标记失单" : "重开商机"}</h2>
    {draft.kind !== "reopen" && <label>关闭日期<Input type="date" value={date} min={record.createdLocalDate}
      max={draft.detail.today} disabled={disabled} onChange={event => setDate(event.target.value)} /></label>}
    {draft.kind === "won" && <>
      <label>成交总额（含适用税费）<Input value={amount} inputMode="decimal" disabled={disabled} onChange={event => setAmount(event.target.value)} /></label>
      <Select aria-label="成交金额币种" placeholder="选择币种" value={currency}
        options={CrmCurrencySchema.options.map(value => ({ value, label: value }))} disabled={disabled} onChange={setCurrency} />
      <label>成交依据来源<Input value={source} maxLength={120} disabled={disabled} onChange={event => setSource(event.target.value)} /></label>
      <label>成交依据说明<Input value={description} maxLength={240} disabled={disabled} onChange={event => setDescription(event.target.value)} /></label>
      <Select aria-label="依据核验状态" value={verification} options={[
        { value: "reported", label: "已报告，待核验" }, { value: "verified", label: "已人工核验" }
      ]} disabled={disabled} onChange={setVerification} />
      {canReadAttachments && <CrmEvidencePicker opportunityId={record.id} fileIds={fileIds} disabled={disabled} onChange={setFileIds} />}
    </>}
    {draft.kind === "lost" && <>
      <label>竞争对手（可选）<Input value={competitor} maxLength={120} disabled={disabled} onChange={event => setCompetitor(event.target.value)} /></label>
      <label>补充说明（可选）<Input value={note} maxLength={240} disabled={disabled} onChange={event => setNote(event.target.value)} /></label>
    </>}
    {draft.kind === "reopen" && <>
      <p>将使用当前流程 v{draft.detail.currentPipeline.version}，并保留原预计金额。</p>
      <Select aria-label="重开类型" placeholder="选择重开类型" value={basis} options={[
        { value: "correction", label: "纠正误关闭" }, { value: "resumed_purchase", label: "恢复原购买计划" }
      ]} disabled={disabled} onChange={setBasis} />
      <Select aria-label="重开阶段" placeholder="选择开放阶段" value={stageId}
        options={draft.detail.currentPipeline.stages.map(stage => ({ value: stage.id, label: stage.name }))}
        disabled={disabled} onChange={setStageId} />
    </>}
    {(draft.kind !== "won" || zero) && <label>{draft.kind === "lost" ? "失单原因" : draft.kind === "reopen" ? "重开原因" : "零金额成交原因"}
      <Input value={reason} maxLength={240} disabled={disabled} onChange={event => setReason(event.target.value)} /></label>}
    {draft.kind !== "reopen" && canReadTasks && <CrmCloseTasks recordPath={recordPath} revision={record.revision}
      canProcess={canProcessTasks} disabled={disabled} onPlan={setTaskPlan} />}
    <Button type="primary" disabled={disabled || !valid || (!canReadAttachments && fileIds.length > 0)
      || (draft.kind !== "reopen" && (canReadTasks && taskPlan === undefined || !canProcessTasks && Boolean(taskPlan?.length)))}
      onClick={() => void submit(action, operationId => schema.parse({ ...payload, operationId }), record.id)}>
      {draft.kind === "reopen" ? "确认重开" : "确认关闭"}
    </Button>
    <Button disabled={disabled} onClick={cancel}>取消</Button>
  </section>;
}
