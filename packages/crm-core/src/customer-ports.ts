/** 客户原事务边界。当前基础切片仅提供本人范围；团队/租户范围必须由后续明确授权参加者扩展。 */
import type { CorePrincipal } from "@rental-os/core-contracts";
import type { CrmAccess } from "./ports";
import type { CrmCustomer, CrmCustomerPage, CrmCustomerQuery, CrmCustomerReceipt, CrmParty } from "./customer-contracts";

export interface CrmCustomerAccess extends CrmAccess { readonly scope: "own" }
export interface CrmStoredCustomerReceipt extends CrmCustomerReceipt { tenantId: string; actorId: string; fingerprint: string }
export interface CrmCustomerRepository {
  /** 列表与总数共用本人谓词，读取在同一授权/对象观察锁内完成。 */
  list(query: CrmCustomerQuery, ownerId: string): Promise<CrmCustomerPage>;
  customer(id: string, ownerId: string): Promise<CrmCustomer | undefined>;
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
}
export interface CrmCustomerExecution {
  run<T>(request: CrmCustomerExecutionRequest, work: (store: CrmCustomerRepository, access: CrmCustomerAccess) => Promise<T>): Promise<T>;
}
