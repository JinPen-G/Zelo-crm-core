/** 客户关系用例；原授权、客户变更、原操作及审计同事务，姓名相同不自动合并主体。 */
import { createHash, randomUUID } from "node:crypto";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { CrmError, CrmIdSchema } from "./contracts";
import { CreateCrmCustomerSchema, CrmCustomerQuerySchema, CrmCustomerReceiptSchema, CrmCustomerSchema,
  CrmPartySchema, UpdateCrmCustomerSchema, type CrmCustomer, type CrmCustomerPage,
  type CrmCustomerReceipt, type CrmCustomerReceiptLookup } from "./customer-contracts";
import type { CrmCustomerAccess, CrmCustomerExecution, CrmCustomerExecutionRequest, CrmCustomerRepository } from "./customer-ports";

export class CrmCustomerService {
  constructor(private readonly execution: CrmCustomerExecution, private readonly clock: () => Date = () => new Date(),
    private readonly id: () => string = randomUUID) {}

  options(principal: CorePrincipal): Promise<{ sources: Array<{ id: string; name: string }> }> {
    return this.run(principal, "read", false, async store => ({ sources: await store.sourceChoices() }));
  }

  list(principal: CorePrincipal, input: unknown): Promise<CrmCustomerPage> {
    const query = CrmCustomerQuerySchema.parse(input);
    return this.run(principal, "read", false, (store, access) => store.list(query, access.userId, access.profileRead));
  }
  read(principal: CorePrincipal, id: string): Promise<CrmCustomer> {
    CrmIdSchema.parse(id);
    return this.run(principal, "read", false, async (store, access) => {
      const visible = access.profileRead && store.visibleCustomer
        ? await store.visibleCustomer(id, access.userId, access.profileRead) : await store.customer(id, access.userId);
      if (!visible || visible.id !== id || visible.tenantId !== access.tenantId)
        throw new CrmError("not_found", "客户不存在或不在当前可读范围");
      return access.profileRead && store.visibleCustomer ? CrmCustomerSchema.parse(visible) : this.own(visible, access);
    });
  }
  create(principal: CorePrincipal, input: unknown): Promise<CrmCustomerReceipt> {
    const command = CreateCrmCustomerSchema.parse(input);
    return this.run(principal, "create", true, async (store, access) => {
      const fingerprint = this.fingerprint(principal, "customer.create", command);
      const previous = await this.previous(store, access, command.operationId, fingerprint);
      if (previous) return previous;
      await this.source(store, command.sourceId); this.tags(command.tags);
      const now = this.clock().toISOString(), customerId = CrmIdSchema.parse(this.id()), partyId = CrmIdSchema.parse(this.id());
      const metadata = { tenantId: access.tenantId, createdBy: access.userId, updatedBy: access.userId, createdAt: now, updatedAt: now, revision: 1 };
      const { operationId, ...fields } = command;
      const customer = CrmCustomerSchema.parse({ ...fields, ...metadata, id: customerId, partyId, ownerId: access.userId, archived: false });
      const party = CrmPartySchema.parse({ ...metadata, id: partyId, kind: command.kind, name: command.name });
      await store.create(party, customer);
      return this.record(store, access, { operationId, action: "created", customerId, revision: 1 }, fingerprint);
    });
  }
  update(principal: CorePrincipal, id: string, input: unknown): Promise<CrmCustomerReceipt> {
    CrmIdSchema.parse(id); const command = UpdateCrmCustomerSchema.parse(input);
    return this.run(principal, "update", true, async (store, access) => {
      const fingerprint = this.fingerprint(principal, "customer.update", [id, command]);
      const previous = await this.previous(store, access, command.operationId, fingerprint);
      if (previous) return previous;
      const current = this.own(await store.customer(id, access.userId), access);
      if (current.archived) throw new CrmError("state_conflict", "已归档客户不能修改销售资料");
      if (current.revision !== command.expectedRevision || current.revision >= Number.MAX_SAFE_INTEGER)
        throw new CrmError("revision_conflict", "客户资料已变化，请重新读取后操作");
      // 停用来源仍可作为历史来源保留；只有显式换来源才要求目标当前有效。
      if (command.sourceId !== current.sourceId) await this.source(store, command.sourceId);
      this.tags(command.tags);
      const { operationId, expectedRevision, ...fields } = command;
      const changed = CrmCustomerSchema.parse({ ...current, ...fields, revision: current.revision + 1,
        updatedBy: access.userId, updatedAt: this.clock().toISOString() });
      await store.update(changed, expectedRevision);
      return this.record(store, access, { operationId, action: "updated", customerId: id, revision: changed.revision }, fingerprint);
    });
  }
  receipt(principal: CorePrincipal, operationId: string): Promise<CrmCustomerReceiptLookup> {
    CrmIdSchema.parse(operationId);
    return this.run(principal, "read", false, async (store, access) => {
      const receipt = await store.receipt(operationId);
      if (!receipt || receipt.actorId !== access.userId || receipt.tenantId !== access.tenantId) return { status: "unavailable" };
      if (!await store.customer(receipt.customerId, access.userId)) return { status: "unavailable" };
      return { status: "recorded", receipt: this.publicReceipt(receipt) };
    }, "original_receipt");
  }
  private run<T>(principal: CorePrincipal, action: CrmCustomerExecutionRequest["action"], mutation: boolean,
    work: (store: CrmCustomerRepository, access: CrmCustomerAccess) => Promise<T>, purpose: "business" | "original_receipt" = "business"): Promise<T> {
    if (principal.audience !== "operator") return Promise.reject(new CrmError("denied", "CRM 仅接受租户后台身份"));
    return this.execution.run({ principal, action, mutation, purpose }, (store, access) => {
      if (access.tenantId !== principal.tenantId || access.userId !== principal.subjectId || access.scope !== "own")
        throw new CrmError("denied", "CRM 客户操作与当前授权范围不一致");
      return work(store, access);
    });
  }
  private own(value: CrmCustomer | undefined, access: CrmCustomerAccess): CrmCustomer {
    if (!value || value.tenantId !== access.tenantId || value.ownerId !== access.userId)
      throw new CrmError("not_found", "客户不存在或不在当前可读范围");
    return CrmCustomerSchema.parse(value);
  }
  private async source(store: CrmCustomerRepository, id: string) {
    if (!await store.sourceActive(id)) throw new CrmError("state_conflict", "请选择当前有效的客户来源");
  }
  private tags(tags: string[]) {
    if (new Set(tags).size !== tags.length) throw new CrmError("state_conflict", "客户标签不能重复");
  }
  private fingerprint(principal: CorePrincipal, action: string, value: unknown): string {
    return createHash("sha256").update(JSON.stringify([principal.tenantId, principal.subjectId, action, value])).digest("hex");
  }
  private publicReceipt(value: CrmCustomerReceipt): CrmCustomerReceipt {
    return CrmCustomerReceiptSchema.parse({ operationId: value.operationId, action: value.action, customerId: value.customerId, revision: value.revision });
  }
  private async previous(store: CrmCustomerRepository, access: CrmCustomerAccess, operationId: string, fingerprint: string) {
    const previous = await store.receipt(operationId);
    if (!previous) return;
    if (previous.tenantId !== access.tenantId || previous.actorId !== access.userId || previous.fingerprint !== fingerprint)
      throw new CrmError("operation_conflict", "原操作键已用于其他请求，请核对原操作");
    this.own(await store.customer(previous.customerId, access.userId), access);
    return this.publicReceipt(previous);
  }
  private async record(store: CrmCustomerRepository, access: CrmCustomerAccess, receipt: CrmCustomerReceipt, fingerprint: string) {
    const value = this.publicReceipt(receipt);
    await store.saveReceipt({ ...value, tenantId: access.tenantId, actorId: access.userId, fingerprint });
    return value;
  }
}
