/** 线索用例只消费当前授权和同事务仓储，不签发用户或后台身份。 */
import type { CorePrincipal } from "@rental-os/core-contracts";
import type { CrmLead, CrmLeadQuery, CrmLeadPoolQuery, CrmLeadPoolEntry, CrmLeadReceipt, CrmLeadVersion } from "./lead-contracts";
import type { CrmCustomerAccessCandidateQuerySchema, CrmCustomerAccessCandidatesSchema } from "./customer-access-contracts";
import type { z } from "zod";

export type CrmLeadOperation = "read" | "create" | "update" | "follow" | "invalidate" | "restore" | "assign" | "return-pool" | "pool-read" | "claim";
export type CrmLeadRequest = { principal: CorePrincipal; action: CrmLeadOperation; purpose: "business" | "original_receipt" };
export type CrmLeadAccess = { tenantId: string; userId: string; readTenant: boolean; assignTenant: boolean;
  assign: boolean; readPool: boolean; claim: boolean; returnPool: boolean };
export type CrmOriginalLead = { actorId: string; fingerprint: string; receipt: CrmLeadReceipt };
export interface CrmLeadUnit {
  options(): Promise<{ timeZone: string; sources: Array<{ id: string; name: string }> }>;
  sourceActive(id: string): Promise<boolean>;
  list(query: CrmLeadQuery): Promise<{ rows: CrmLead[]; total: number }>;
  pool(query: CrmLeadPoolQuery): Promise<{ rows: CrmLeadPoolEntry[]; total: number }>;
  read(id: string): Promise<CrmLead | undefined>;
  insert(value: CrmLead): Promise<void>;
  update(value: CrmLead, previous: CrmLead): Promise<void>;
  append(version: CrmLeadVersion): Promise<void>;
  history(id: string, before: number | undefined, limit: number): Promise<CrmLeadVersion[]>;
  member(id: string): Promise<void>;
  candidates(query: z.infer<typeof CrmCustomerAccessCandidateQuerySchema>): Promise<z.infer<typeof CrmCustomerAccessCandidatesSchema>>;
  original(operationId: string): Promise<CrmOriginalLead | undefined>;
  save(original: CrmOriginalLead): Promise<void>;
}
export interface CrmLeadExecution {
  run<T>(request: CrmLeadRequest, work: (unit: CrmLeadUnit, access: CrmLeadAccess) => Promise<T>): Promise<T>;
}
