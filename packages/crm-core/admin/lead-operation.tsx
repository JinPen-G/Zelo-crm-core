/** 线索各页面只保存原操作编号。刷新或失应答先核原收据，不自动换键或保存业务正文。 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useCorePageHost, useCoreRequest, useLocale } from "@rental-os/platform-admin/core";
import { useAdminSession } from "@rental-os/platform-admin/runtime";
import { clearSettingsReference, readSettingsReference, retainSettingsReference } from "@rental-os/platform-admin/forms";
import { ActionButton, Alert } from "@rental-os/platform-admin/ui";
import { CRM_CORE_ID, CrmIdSchema, CrmLeadReceiptLookupSchema, CrmLeadReceiptSchema,
  CrmLeadContactPointReceiptLookupSchema, CrmLeadContactPointReceiptSchema,
  CrmLeadConversionLookupSchema, CrmLeadConversionResultSchema,
  type CrmLeadReceipt, type CrmLeadContactPointReceipt, type CrmLeadConversionResult } from "@rental-os/crm-core/contracts";
import type { z } from "zod";

type Reference = { operationId: string };
const storage = () => { try { return window.localStorage; } catch { return undefined; } };
const reference = (input: unknown): Reference | null => {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 1 || !("operationId" in input)) return null;
  const id = CrmIdSchema.safeParse(input.operationId); return id.success ? { operationId: id.data } : null;
};
function rejected(error: unknown) {
  const response = (error as { response?: { status?: number; data?: { code?: string } } })?.response;
  return response?.status === 400 && response.data?.code === "input_invalid"
    || response?.status === 403 && response.data?.code === "denied"
    || response?.status === 404 && response.data?.code === "not_found"
    || response?.status === 409 && ["state_conflict", "revision_conflict"].includes(response.data?.code ?? "");
}
type Receipt = { operationId: string; leadId: string; revision: number; action: string };
function useLeadJournal<R extends Receipt>(input: { resource: string; scope: string; leadId?: string; defaultTarget?: string;
  receipt: z.ZodType<R, z.ZodTypeDef, unknown>; lookup: z.ZodType<{ status: "recorded"; receipt: R } | { status: "unavailable" }, z.ZodTypeDef, unknown>;
  originalPath(operationId: string): string; target(receipt: R): string; recoveryAction?: R["action"] }) {
  const { request, queryKey } = useCoreRequest(), session = useAdminSession(), host = useCorePageHost(), client = useQueryClient();
  const inputSchema = input.receipt;
  const journalKey = JSON.stringify(["core-operation", session.tenant?.tenantId, session.user?.id, CRM_CORE_ID, input.resource, input.scope, input.leadId]);
  const read = () => readSettingsReference(storage(), journalKey, reference);
  const [journal, setJournal] = useState(read), [busy, setBusy] = useState(false), [failure, setFailure] = useState(false);
  const [confirmed, setConfirmed] = useState<R>(), [accessDenied, setAccessDenied] = useState(false);
  const active = useRef(false);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, [host.lifetimeKey]);
  useEffect(() => {
    const changed = (event: StorageEvent) => { if (event.key === null || event.key === journalKey) setJournal(read()); };
    window.addEventListener("storage", changed); return () => window.removeEventListener("storage", changed);
  }, [journalKey]);
  const run = async <T,>(work: () => Promise<T>): Promise<T> => {
    setBusy(true); setFailure(false);
    try {
      if (!navigator.locks || !session.tenant?.tenantId || !session.user?.id) throw Error("CRM lead operation context unavailable");
      return await navigator.locks.request(journalKey, { ifAvailable: true }, async lock => {
        if (!lock || !active.current) throw Error("CRM lead operation busy"); return work();
      });
    } catch (error) { if (active.current) setFailure(true); throw error; }
    finally { if (active.current) setBusy(false); }
  };
  const confirm = async (original: Reference, receipt: R, action?: R["action"], targetId = input.defaultTarget) => {
    if (receipt.operationId !== original.operationId || input.leadId && receipt.leadId !== input.leadId
      || targetId && input.target(receipt) !== targetId || action && receipt.action !== action)
      throw Error("CRM lead receipt mismatch");
    if (!active.current) return;
    clearSettingsReference(storage(), journalKey, original); setJournal(read()); setConfirmed(receipt);
    await client.invalidateQueries({ queryKey, refetchType: "none" });
  };
  return {
    journal, busy, failure, confirmed, accessDenied, locked: busy || Boolean(journal.pending) || journal.blocked || Boolean(confirmed) || accessDenied,
    resetConfirmed: () => { setConfirmed(undefined); setAccessDenied(false); },
    dispatch: (path: string, action: R["action"], build: (operationId: string) => unknown, targetId = input.defaultTarget) => run(async () => {
      const old = read(); if (old.pending || old.blocked || confirmed || accessDenied) throw Error("CRM original lead operation unresolved");
      const original = { operationId: crypto.randomUUID() }, command = build(original.operationId);
      retainSettingsReference(storage(), journalKey, original); const saved = read(); setJournal(saved);
      if (saved.blocked || saved.pending?.operationId !== original.operationId) throw Error("CRM lead operation storage unavailable");
      let receipt: R;
      try { receipt = inputSchema.parse(await request(path, { method: "post", data: command, retryAuthentication: false })); }
      catch (error) {
        if (active.current && rejected(error)) {
          clearSettingsReference(storage(), journalKey, original); setJournal(read());
          const status = (error as { response?: { status?: number } })?.response?.status;
          if (status === 403 || status === 404) { setAccessDenied(true); client.removeQueries({ queryKey }); }
        }
        throw error;
      }
      await confirm(original, receipt, action, targetId); return receipt;
    }),
    reconcile: () => run(async () => {
      const original = read().pending; if (!original) throw Error("CRM original lead operation missing");
      const found = input.lookup.parse(await request(input.originalPath(original.operationId), { retryAuthentication: false }));
      if (found.status !== "recorded") throw Error("CRM lead result remains unknown");
      await confirm(original, found.receipt, input.recoveryAction); return found.receipt;
    })
  };
}
export function useLeadOperation(scope: "create" | "record" | "claim", leadId?: string) {
  return useLeadJournal<CrmLeadReceipt>({ resource: "lead", scope, leadId, defaultTarget: leadId,
    receipt: CrmLeadReceiptSchema, lookup: CrmLeadReceiptLookupSchema,
    originalPath: id => `/lead-operations/${encodeURIComponent(id)}`, target: receipt => receipt.leadId,
    recoveryAction: scope === "claim" ? "claimed" : scope === "create" ? "created" : undefined });
}
export function useLeadContactPointOperation(leadId: string) {
  return useLeadJournal<CrmLeadContactPointReceipt>({ resource: "lead-contact-point", scope: "record", leadId,
    receipt: CrmLeadContactPointReceiptSchema, lookup: CrmLeadContactPointReceiptLookupSchema,
    originalPath: id => `/leads/${encodeURIComponent(leadId)}/contact-points/operations/${encodeURIComponent(id)}`,
    target: receipt => receipt.pointId });
}
export function useLeadConversionOperation(leadId: string) {
  return useLeadJournal<CrmLeadConversionResult>({ resource: "lead-conversion", scope: "record", leadId, defaultTarget: leadId,
    receipt: CrmLeadConversionResultSchema, lookup: CrmLeadConversionLookupSchema.transform(value => value.status === "recorded"
      ? { status: "recorded" as const, receipt: value.result } : value),
    originalPath: id => `/leads/${encodeURIComponent(leadId)}/conversion/operations/${encodeURIComponent(id)}`,
    target: receipt => receipt.leadId, recoveryAction: "converted" });
}
export function LeadOperationNotice({ operation }: { operation: { journal: { blocked: boolean; pending?: Reference | null };
  busy: boolean; failure: boolean; accessDenied: boolean; confirmed?: Receipt; reconcile(): Promise<unknown> } }) {
  const { locale } = useLocale(), text = (zh: string, en: string) => locale === "en-US" ? en : zh;
  return <>
    {operation.journal.blocked && <Alert type="error" title={text("无法读取原操作记录，已暂停提交", "Original operation storage is unavailable")} />}
    {operation.journal.pending && <Alert type="warning" title={text("线索操作结果待核对", "Lead operation result needs confirmation")} description={<>
      <p>{operation.journal.pending.operationId}</p><ActionButton label={text("核对原操作", "Check original operation")}
        disabled={operation.busy} onAction={operation.reconcile} />
    </>} />}
    {operation.failure && <Alert type="error" title={text("操作未确认，请核对输入、当前修订和权限；未知结果先核原操作。", "Check input, revisions and access. Reconcile an unknown result first.")} />}
    {operation.accessDenied && <Alert type="error" title={text("当前归属或权限已变化，请重新打开获权入口。", "Ownership or access changed. Reopen an authorized entry.")} />}
    {operation.confirmed && <Alert type="success" title={text("原操作已确认", "Original operation confirmed")}
      description={`${operation.confirmed.operationId} · ${text("线索", "Lead")} ${operation.confirmed.leadId} · ${text("修订", "Revision")} ${operation.confirmed.revision}`} />}
  </>;
}
