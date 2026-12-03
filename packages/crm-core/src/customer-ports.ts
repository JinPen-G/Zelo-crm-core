/** 基础资料读取可由授权扩展；原写入和下游对象仍按本人范围执行。 */
import type { CorePrincipal } from "@rental-os/core-contracts";
import type { CrmAccess } from "./ports";
import type { CrmOpportunityFieldAccess } from "./opportunity-service";
import type { CrmHistoryCategory } from "./customer-history-contracts";
import type { CrmCustomer, CrmCustomerPage, CrmCustomerQuery, CrmCustomerReceipt, CrmParty } from "./customer-contracts";

export type CrmCustomerProfileRead = "shared" | "tenant";
export interface CrmCustomerAccess extends CrmAccess {
  readonly scope: "own";
  readonly profileRead?: CrmCustomerProfileRead;
  readonly opportunityFields?: CrmOpportunityFieldAccess;
  readonly historyCategories?: CrmHistoryCategory[];
  readonly opportunityProjections?: boolean;
  readonly handoffTenant?: boolean;
  readonly leadContactPoints?: boolean;
}
export interface CrmStoredCustomerReceipt extends CrmCustomerReceipt { tenantId: string; actorId: string; fingerprint: string }
export interface CrmCustomerRepository {
  /** 列表与总数共用当前授权谓词，读取在同一授权/对象观察锁内完成。 */
  list(query: CrmCustomerQuery, ownerId: string, profileRead?: CrmCustomerProfileRead): Promise<CrmCustomerPage>;
  customer(id: string, ownerId: string): Promise<CrmCustomer | undefined>;
  visibleCustomer?(id: string, ownerId: string, profileRead: CrmCustomerProfileRead): Promise<CrmCustomer | undefined>;
  sourceActive(id: string): Promise<boolean>;
  sourceChoices(): Promise<Array<{ id: string; name: string }>>;
  create(party: CrmParty, customer: CrmCustomer): Promise<void>;
  update(customer: CrmCustomer, expectedRevision: number): Promise<void>;
  receipt(operationId: string): Promise<CrmStoredCustomerReceipt | undefined>;
  saveReceipt(receipt: CrmStoredCustomerReceipt): Promise<void>;
}
export interface CrmCustomerExecutionRequest {
  principal: CorePrincipal; action: "read" | "create" | "update";
  purpose: "business" | "original_receipt"; mutation: boolean;
  opportunityLifecycle?: "close" | "reopen" | "history" | "migration-preview" | "migrate" | "stakeholders" | "stakeholder-edit" | "board" | "close-with-files" | "attachment-opportunity" | "tasks" | "task-create" | "task-process";
  opportunityTaskPlan?: boolean;
  taskProcess?: boolean;
  customerHistory?: boolean;
  taskReminderInbox?: boolean;
  activityAttachment?: boolean;
  customerHandoff?: boolean;
}
export interface CrmCustomerExecution {
  run<T>(request: CrmCustomerExecutionRequest, work: (store: CrmCustomerRepository, access: CrmCustomerAccess) => Promise<T>): Promise<T>;
}
