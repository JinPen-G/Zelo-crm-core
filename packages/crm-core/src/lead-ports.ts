/** 线索用例只消费当前授权和同事务仓储，不签发用户或后台身份。 */
import type { CorePrincipal } from "@rental-os/core-contracts";
import type { CrmLead, CrmLeadQuery, CrmLeadPoolQuery, CrmLeadPoolEntry, CrmLeadReceipt, CrmLeadVersion } from "./lead-contracts";
import type { CrmCustomerAccessCandidateQuerySchema, CrmCustomerAccessCandidatesSchema } from "./customer-access-contracts";
import type { z } from "zod";
import type { CrmLeadContactPointUnit } from "./lead-contact-point-service";
import type { CrmContactPreference } from "./contact-point-contracts";
import type { CrmLeadConversionParticipant } from "./lead-conversion-service";
import type { CrmLeadTaskAction, CrmLeadTaskUnit } from "./lead-task-service";

export type CrmLeadOperation = "read" | "create" | "update" | "follow" | "invalidate" | "restore" | "assign" | "return-pool" | "pool-read" | "claim" | "convert";
export type CrmLeadRequest = { principal: CorePrincipal; action: CrmLeadOperation; purpose: "business" | "original_receipt";
  contactPoint?: { action: "read" | "create" | "update"; wideDenial: boolean };
  contactPath?: { pointId: string; channel: CrmContactPreference["channel"] }; conversion?: true;
  task?: { action: CrmLeadTaskAction }; activity?: { action: "read" | "create" | "update" };
  taskDisposition?: true;
  attachment?: { action: "read" | "upload" | "download" | "detach" } };
export type CrmLeadAccess = { tenantId: string; userId: string; readTenant: boolean; assignTenant: boolean;
  assign: boolean; readPool: boolean; claim: boolean; returnPool: boolean; contactPointsAvailable?: boolean; leadTasksAvailable?: boolean;
  leadTaskDispositionAvailable?: boolean };
export type CrmOriginalLead = { actorId: string; fingerprint: string; receipt: CrmLeadReceipt };
export interface CrmLeadUnit {
  conversion?: CrmLeadConversionParticipant;
  tasks?(leadId: string, receiverId?: string): CrmLeadTaskUnit;
  hasPendingTasks?(leadId: string): Promise<boolean>;
  contactPoints?(leadId: string): CrmLeadContactPointUnit;
  qualifyContactPath?(leadId: string, pointId: string, channel: CrmContactPreference["channel"]): Promise<{ pointRevision: number } | undefined>;
  options(): Promise<{ timeZone: string; sources: Array<{ id: string; name: string }> }>;
  sourceActive(id: string): Promise<boolean>;
  list(query: CrmLeadQuery): Promise<{ rows: CrmLead[]; total: number }>;
  pool(query: CrmLeadPoolQuery): Promise<{ rows: CrmLeadPoolEntry[]; total: number }>;
  read(id: string): Promise<CrmLead | undefined>;
  insert(value: CrmLead): Promise<void>;
  update(value: CrmLead, previous: CrmLead): Promise<void>;
  append(version: CrmLeadVersion): Promise<void>;
  history(id: string, before: number | undefined, limit: number): Promise<CrmLeadVersion[]>;
  member(id: string, receiveTasks?: boolean): Promise<void>;
  candidates(query: z.infer<typeof CrmCustomerAccessCandidateQuerySchema>): Promise<z.infer<typeof CrmCustomerAccessCandidatesSchema>>;
  original(operationId: string): Promise<CrmOriginalLead | undefined>;
  save(original: CrmOriginalLead): Promise<void>;
}
export interface CrmLeadExecution {
  run<T>(request: CrmLeadRequest, work: (unit: CrmLeadUnit, access: CrmLeadAccess) => Promise<T>): Promise<T>;
}
