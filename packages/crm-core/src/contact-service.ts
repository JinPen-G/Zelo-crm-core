/** 用已获权的客户或联系人关系显式引用自然人。姓名相同不会自动串联关系。 */
import { createHash, randomUUID } from "node:crypto";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { CrmError, CrmIdSchema } from "./contracts";
import type { CrmCustomer, CrmParty } from "./customer-contracts";
import type { CrmCustomerAccess, CrmCustomerExecutionRequest } from "./customer-ports";
import { CreateCrmContactSchema, CrmContactPageSchema, CrmContactQuerySchema, CrmContactReceiptSchema,
  CrmContactSchema, UpdateCrmContactSchema, type CrmContact, type CrmContactQuery, type CrmContactReceipt,
  type CrmContactReceiptLookup } from "./contact-contracts";

export interface CrmContactRecord { personId: string; relation: CrmContact }
export interface CrmStoredContactReceipt {
  actorId: string;
  fingerprint: string;
  result: CrmContactReceipt;
}
export interface CrmContactRepository {
  customer(id: string, ownerId: string): Promise<CrmCustomer | undefined>;
  contact(customerId: string, contactId: string): Promise<CrmContactRecord | undefined>;
  list(customerId: string, query: CrmContactQuery): Promise<{ rows: CrmContact[]; total: number }>;
  hasActiveContact(customerId: string, personId: string): Promise<boolean>;
  create(record: CrmContactRecord, person: CrmParty | undefined): Promise<void>;
  update(relation: CrmContact, expectedRevision: number): Promise<void>;
  receipt(operationId: string): Promise<CrmStoredContactReceipt | undefined>;
  saveReceipt(receipt: CrmStoredContactReceipt): Promise<void>;
}
export interface CrmContactExecution {
  run<T>(request: CrmCustomerExecutionRequest, work: (store: CrmContactRepository, access: CrmCustomerAccess) => Promise<T>): Promise<T>;
}

export class CrmContactService {
  constructor(private readonly execution: CrmContactExecution, private readonly clock: () => Date = () => new Date(),
    private readonly id: () => string = randomUUID) {}

  list(principal: CorePrincipal, customerId: string, input: unknown) {
    CrmIdSchema.parse(customerId);
    const query = CrmContactQuerySchema.parse(input);
    return this.run(principal, "read", async (store, access) => {
      await this.company(store, access, customerId);
      return CrmContactPageSchema.parse(await store.list(customerId, query));
    });
  }

  create(principal: CorePrincipal, customerId: string, input: unknown) {
    CrmIdSchema.parse(customerId);
    const { operationId, identity, ...fields } = CreateCrmContactSchema.parse(input);
    return this.run(principal, "create", async (store, access) => {
      const company = await this.company(store, access, customerId);
      const fingerprint = this.fingerprint(access, "create", [customerId, identity, fields]);
      const previous = await this.previous(store, access, customerId, operationId, fingerprint);
      if (previous) return previous;
      this.requireActive(company);

      const now = this.clock().toISOString();
      const metadata = { createdBy: access.userId, updatedBy: access.userId, createdAt: now, updatedAt: now, revision: 1 };
      let person: CrmParty | undefined;
      let personId: string;
      if (identity.kind === "new") {
        personId = CrmIdSchema.parse(this.id());
        person = { ...metadata, tenantId: access.tenantId, id: personId, kind: "person", name: fields.displayName };
      } else if (identity.kind === "personalCustomer") {
        const source = await this.ownedCustomer(store, access, identity.customerId, "person");
        this.requireActive(source);
        personId = source.partyId;
      } else {
        const source = await this.company(store, access, identity.customerId);
        this.requireActive(source);
        personId = (await this.contact(store, source.id, identity.contactId)).personId;
      }
      if (await store.hasActiveContact(customerId, personId))
        throw new CrmError("state_conflict", "该自然人已有有效的企业联系人关系");
      const relation = CrmContactSchema.parse({ ...fields, ...metadata, id: this.id(), customerId });
      await store.create({ relation, personId }, person);
      return this.record(store, access, relation, operationId, "created", fingerprint);
    });
  }

  update(principal: CorePrincipal, customerId: string, contactId: string, input: unknown) {
    CrmIdSchema.parse(customerId);
    CrmIdSchema.parse(contactId);
    const { operationId, expectedRevision, endRelationship, ...fields } = UpdateCrmContactSchema.parse(input);
    return this.run(principal, "update", async (store, access) => {
      const company = await this.company(store, access, customerId);
      const fingerprint = this.fingerprint(access, "update", [customerId, contactId, expectedRevision, endRelationship, fields]);
      const previous = await this.previous(store, access, customerId, operationId, fingerprint);
      if (previous) return previous;
      this.requireActive(company);
      const { relation } = await this.contact(store, customerId, contactId);
      if (relation.endedAt) throw new CrmError("state_conflict", "已结束的联系人关系仅可查阅");
      if (relation.revision !== expectedRevision || expectedRevision === Number.MAX_SAFE_INTEGER)
        throw new CrmError("revision_conflict", "联系人关系已变动，请重新读取");
      const now = this.clock().toISOString();
      const changed = CrmContactSchema.parse({ ...relation, ...fields, revision: expectedRevision + 1,
        updatedAt: now, updatedBy: access.userId, endedAt: endRelationship ? now : undefined });
      await store.update(changed, expectedRevision);
      return this.record(store, access, changed, operationId, endRelationship ? "ended" : "updated", fingerprint);
    });
  }

  receipt(principal: CorePrincipal, operationId: string): Promise<CrmContactReceiptLookup> {
    CrmIdSchema.parse(operationId);
    return this.run(principal, "read", async (store, access) => {
      const stored = await store.receipt(operationId);
      if (!stored || stored.actorId !== access.userId) return { status: "unavailable" };
      const { customerId, contactId } = stored.result;
      const owner = await store.customer(customerId, access.userId);
      if (!owner || owner.id !== customerId || owner.kind !== "organization"
        || owner.tenantId !== access.tenantId || owner.ownerId !== access.userId
        || !await store.contact(customerId, contactId)) return { status: "unavailable" };
      return { status: "recorded", receipt: stored.result };
    }, "original_receipt");
  }

  private run<T>(principal: CorePrincipal, action: CrmCustomerExecutionRequest["action"],
    work: (store: CrmContactRepository, access: CrmCustomerAccess) => Promise<T>,
    purpose: CrmCustomerExecutionRequest["purpose"] = "business"): Promise<T> {
    if (principal.audience !== "operator") return Promise.reject(new CrmError("denied", "联系人操作需要租户后台身份"));
    return this.execution.run({ principal, action, purpose, mutation: action !== "read" }, (store, access) => {
      if (access.tenantId !== principal.tenantId || access.userId !== principal.subjectId || access.scope !== "own")
        throw new CrmError("denied", "联系人操作与当前授权范围不一致");
      return work(store, access);
    });
  }

  private company(store: CrmContactRepository, access: CrmCustomerAccess, id: string) {
    return this.ownedCustomer(store, access, id, "organization");
  }

  private async ownedCustomer(store: CrmContactRepository, access: CrmCustomerAccess, id: string, kind: CrmCustomer["kind"]) {
    const customer = await store.customer(id, access.userId);
    if (!customer || customer.id !== id || customer.tenantId !== access.tenantId || customer.ownerId !== access.userId || customer.kind !== kind)
      throw new CrmError("not_found", "客户不存在或不在当前关系范围");
    return customer;
  }

  private requireActive(customer: CrmCustomer) {
    if (customer.archived) throw new CrmError("state_conflict", "已归档客户不能新增、引用或修改联系人关系");
  }

  private async contact(store: CrmContactRepository, customerId: string, contactId: string) {
    const value = await store.contact(customerId, contactId);
    if (!value || value.relation.customerId !== customerId || value.relation.id !== contactId)
      throw new CrmError("not_found", "联系人关系不存在或不在当前客户范围");
    return value;
  }

  private fingerprint(access: CrmCustomerAccess, action: string, value: unknown) {
    return createHash("sha256").update(JSON.stringify([access.tenantId, access.userId, action, value])).digest("hex");
  }

  private async previous(store: CrmContactRepository, access: CrmCustomerAccess, customerId: string, operationId: string, fingerprint: string) {
    const previous = await store.receipt(operationId);
    if (!previous) return;
    if (previous.actorId !== access.userId || previous.result.customerId !== customerId || previous.fingerprint !== fingerprint)
      throw new CrmError("operation_conflict", "原操作键已用于其他请求，请核对原操作");
    await this.contact(store, customerId, previous.result.contactId);
    return previous.result;
  }

  private async record(store: CrmContactRepository, access: CrmCustomerAccess, relation: CrmContact,
    operationId: string, action: CrmContactReceipt["action"], fingerprint: string) {
    const result = CrmContactReceiptSchema.parse({ operationId, action, customerId: relation.customerId,
      contactId: relation.id, revision: relation.revision });
    await store.saveReceipt({ actorId: access.userId, fingerprint, result });
    return result;
  }
}
