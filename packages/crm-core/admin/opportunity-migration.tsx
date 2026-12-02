/** 逐笔迁移须先读取同一商机、阶段和当前版本的服务端预览。 */
import { useState } from "react";
import { Alert, Button, Input, Select } from "@rental-os/platform-admin/core";
import { CrmOpportunityMigrationPreviewSchema, MigrateCrmOpportunitySchema, type CrmOpportunityDetailSchema,
  type CrmOpportunityMigrationSelection } from "@rental-os/crm-core/opportunity-contracts";
import type { z } from "zod";

type Preview = z.infer<typeof CrmOpportunityMigrationPreviewSchema>;
type Detail = z.infer<typeof CrmOpportunityDetailSchema>;

export function CrmOpportunityMigration({ detail, disabled, load, submit, cancel }: {
  detail: Detail; disabled: boolean;
  load(selection: CrmOpportunityMigrationSelection): Promise<Preview>;
  submit(parse: (operationId: string) => unknown): Promise<void>; cancel(): void;
}) {
  const record = detail.opportunity, target = detail.currentPipeline;
  const sameStage = target.stages.find(stage => stage.id === record.stageId);
  const [stageId, setStageId] = useState(sameStage?.id), [reason, setReason] = useState("");
  const [preview, setPreview] = useState<Preview>(), [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const started = async () => {
    if (!stageId) return;
    setLoading(true); setError(undefined); setPreview(undefined);
    try {
      const selection = { expectedRevision: record.revision, sourceVersion: record.pipelineVersion, sourceStageId: record.stageId,
        targetVersion: target.version, targetStageId: stageId };
      const result = await load(selection);
      if ((Object.keys(selection) as Array<keyof typeof selection>).some(key => result.selection[key] !== selection[key])
        || result.sourceStage.id !== selection.sourceStageId || result.targetStage.id !== selection.targetStageId)
        throw Error("Wrong opportunity migration preview");
      setPreview(result);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "无法预览迁移，请重新读取商机。");
    } finally {
      setLoading(false);
    }
  };
  const locked = disabled || loading;
  return <section>
    <h2>迁移销售流程</h2>
    <p>v{record.pipelineVersion} · {detail.pipeline.stages.find(stage => stage.id === record.stageId)?.name} → v{target.version}</p>
    <Select aria-label="目标阶段" placeholder="选择目标阶段" disabled={locked} value={stageId}
      options={target.stages.map(stage => ({ value: stage.id, label: stage.name }))}
      onChange={next => { setStageId(next); setPreview(undefined); setError(undefined); }} />
    <Button disabled={locked || !stageId} loading={loading} onClick={() => void started()}>预览迁移</Button>
    {error && <Alert type="error" title={error} />}
    {preview && <>
      <p>{preview.sourceStage.name} → {preview.targetStage.name}</p>
      {preview.probability && <p>预测概率 {preview.probability.before.value}%{preview.probability.before.source === "manual" && "（手工）"}
        {" → "}{preview.probability.after}%（目标阶段默认值）</p>}
      {preview.conditions.some(item => item.status !== "met") && <ul>{preview.conditions.filter(item => item.status !== "met").map(item =>
        <li key={item.requirement}>{item.status === "restricted" ? "需有权限核对" : "待补"}
          {item.requirement === "expected_amount" ? "预计金额" : "预计成交日期"}</li>)}</ul>}
      <label>迁移原因<Input disabled={locked} value={reason} maxLength={240} onChange={event => setReason(event.target.value)} /></label>
      <Button type="primary" disabled={locked || !reason.trim() || preview.conditions.some(item => item.status !== "met")}
        onClick={() => void submit(operationId => MigrateCrmOpportunitySchema.parse({
          operationId, selection: preview.selection, previewFingerprint: preview.previewFingerprint, reason
        }))}>确认迁移</Button>
    </>}
    <Button disabled={locked} onClick={cancel}>取消</Button>
  </section>;
}
