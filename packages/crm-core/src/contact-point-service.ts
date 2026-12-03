/** 关系授权、联系点修订和原收据共用一个事务。联系资格保留可核验证据。 */
import { createHash, randomUUID } from "node:crypto";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { CrmError, CrmIdSchema } from "./contracts";
import type { CrmCustomer } from "./customer-contracts";
import type { CrmContact } from "./contact-contracts";
import type { CrmCustomerAccess, CrmCustomerExecutionRequest } from "./customer-ports";
import {
  ChangeCrmContactPointSchema, CreateCrmContactPointSchema, CrmContactBasisQuerySchema, CrmContactPointPageSchema, CrmContactPointQuerySchema,
  CrmContactPointReceiptQuerySchema, CrmContactPointReceiptSchema, CrmContactPointSchema, CrmContactPreferenceSchema,
  type CrmContactPoint, type CrmContactPointQuery, type CrmContactPointReceipt, type CrmContactPointReceiptLookup,
  type CrmContactPreference, type CrmContactPreferenceInput
} from "./contact-point-contracts";

export interface CrmContactPointRelation { customerId: string; contactId?: string }
export interface CrmStoredContactPoint { point: CrmContactPoint; normalized: string }
export interface CrmStoredContactPointReceipt { actorId: string; fingerprint: string; result: CrmContactPointReceipt }
export interface CrmContactPointStore {
  customer(customerId: string, ownerId: string): Promise<CrmCustomer | undefined>;
  contact(customerId: string, contactId: string): Promise<CrmContact | undefined>;
  list(relation: CrmContactPointRelation, query: CrmContactPointQuery): Promise<{ rows: CrmContactPoint[]; total: number }>;
  point(relation: CrmContactPointRelation, pointId: string): Promise<CrmStoredContactPoint | undefined>;
  exists(relation: CrmContactPointRelation, kind: CrmContactPoint["kind"], normalized: string): Promise<boolean>;
  hasDestinationHold(value: CrmStoredContactPoint, channel: CrmContactPreference["channel"], purpose: CrmContactPreference["purpose"]): Promise<boolean>;
  insert(value: CrmStoredContactPoint): Promise<void>;
  update(value: CrmStoredContactPoint, expectedRevision: number, evidence?: CrmContactPreference): Promise<void>;
  receipt(operationId: string): Promise<CrmStoredContactPointReceipt | undefined>;
  saveReceipt(value: CrmStoredContactPointReceipt): Promise<void>;
}
export interface CrmContactPointRequest extends CrmCustomerExecutionRequest { contact: boolean; wideDenial: boolean }
export interface CrmContactPointExecution {
  run<T>(request: CrmContactPointRequest, work: (store: CrmContactPointStore, access: CrmCustomerAccess) => Promise<T>): Promise<T>;
}

export function normalizeCrmContactPoint(kind: CrmContactPoint["kind"], value: string): string {
  if (kind === "phone") {
    if (/^\+[1-9]\d*(?:[ ().-]+\d+)*[ )]*$/.test(value)) {
      const number = value.replace(/[ ().-]/g, "");
      if (/^\+[1-9]\d{7,14}$/.test(number)) return number;
    }
    throw new CrmError("state_conflict", "请输入带国家或地区代码的电话号码");
  }
  const parts = value.split("@"), [local, domain] = parts;
  if (parts.length !== 2 || local.length > 64
    || !/^[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+)*$/.test(local)
    || !/^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(domain))
    throw new CrmError("state_conflict", "请输入有效的电子邮箱地址");
  return `${local}@${domain.toLowerCase()}`;
}

export const sameContactPointRelation = (left: CrmContactPointRelation, right: CrmContactPointRelation) =>
  left.customerId === right.customerId && left.contactId === right.contactId;

/** 客户和线索沿同一确定规则核联系证据；地址相同不授同意，普通编辑不能解除拒绝。 */
export function nextCrmContactPreference(point: Pick<CrmContactPoint, "kind" | "revision" | "preferences">,
  evidence: CrmContactPreferenceInput, recordedBy: string, now: string): CrmContactPreference {
  const at = new Date(evidence.observedAt), last = point.preferences.find(p => p.channel === evidence.channel && p.purpose === evidence.purpose);
  if (!Number.isFinite(at.getTime()) || at.toISOString().slice(0, 19) !== evidence.observedAt.slice(0, 19) || at.getTime() > Date.parse(now)
    || (point.kind === "email") !== (evidence.channel === "email") || evidence.decision !== "denied" && evidence.scope !== "relationship")
    throw new CrmError("state_conflict", "联系依据的渠道、范围或发生时间不符合要求");
  if (last && evidence.decision !== "denied" && at.getTime() < Date.parse(last.observedAt))
    throw new CrmError("state_conflict", "已有更晚的联系依据");
  if (last?.decision === "denied" && evidence.decision !== "denied")
    throw new CrmError("state_conflict", "已有明确拒绝，普通编辑不能解除");
  return CrmContactPreferenceSchema.parse({ ...evidence, observedAt: at.toISOString(), revision: point.revision + 1, recordedBy, recordedAt: now });
}

export class CrmContactPointService {
  constructor(private readonly execution: CrmContactPointExecution, private readonly clock: () => Date = () => new Date(),
    private readonly id: () => string = randomUUID) {}

  list(principal: CorePrincipal, customerId: string, input: unknown) {
    const query = CrmContactPointQuerySchema.parse(input), relation = this.relation(customerId, query.contactId);
    return this.run(principal, relation, "read", async (store, access) => {
      await this.requireRelation(store, access, relation);
      const page = CrmContactPointPageSchema.parse(await store.list(relation, query));
      if (page.rows.some(point => !sameContactPointRelation(point, relation))) throw new CrmError("denied", "联系点不属于当前关系");
      return page;
    });
  }

  create(principal: CorePrincipal, customerId: string, input: unknown) {
    const command = CreateCrmContactPointSchema.parse(input), relation = this.relation(customerId, command.contactId);
    return this.run(principal, relation, "create", async (store, access) => {
      const currentRelation = await this.requireRelation(store, access, relation);
      const fingerprint = this.fingerprint(access, relation, "create", command);
      const previous = await this.previous(store, access, relation, command.operationId, fingerprint);
      if (previous) return previous;
      this.assertActive(currentRelation);
      const normalized = normalizeCrmContactPoint(command.kind, command.value);
      if (await store.exists(relation, command.kind, normalized))
        throw new CrmError("state_conflict", "当前关系已保存该联系方式，请查阅有效和已停用记录");
      const point = CrmContactPointSchema.parse({ ...relation, id: this.id(), kind: command.kind, value: command.value,
        source: command.source, createdBy: access.userId, createdAt: this.clock().toISOString(), revision: 1, preferences: [] });
      await store.insert({ point, normalized });
      return this.record(store, access, point, command.operationId, "created", fingerprint);
    });
  }

  change(principal: CorePrincipal, customerId: string, pointId: string, input: unknown) {
    CrmIdSchema.parse(pointId);
    const command = ChangeCrmContactPointSchema.parse(input), relation = this.relation(customerId, command.contactId);
    const wideDenial = command.action === "preference" && command.evidence.decision === "denied" && command.evidence.scope !== "relationship";
    return this.run(principal, relation, "update", async (store, access) => {
      const currentRelation = await this.requireRelation(store, access, relation);
      const fingerprint = this.fingerprint(access, relation, "change", [pointId, command]);
      const previous = await this.previous(store, access, relation, command.operationId, fingerprint);
      if (previous) return previous;
      const current = await this.requirePoint(store, relation, pointId);
      const point = current.point;
      if (point.revision !== command.expectedRevision || point.revision === Number.MAX_SAFE_INTEGER)
        throw new CrmError("revision_conflict", "联系方式已变化，请重新读取");
      const now = this.clock().toISOString(), revision = point.revision + 1;

      if (command.action === "retire") {
        this.assertActive(currentRelation);
        if (point.retiredAt) throw new CrmError("state_conflict", "该联系方式已停用");
        const changed = { ...point, revision, retiredAt: now };
        await store.update({ ...current, point: changed }, point.revision);
        return this.record(store, access, changed, command.operationId, "retired", fingerprint);
      }

      const evidence = command.evidence;
      if (evidence.decision !== "denied") {
        this.assertActive(currentRelation);
        if (point.retiredAt) throw new CrmError("state_conflict", "已停用的联系方式只能补录明确拒绝");
      }
      const match = (item: CrmContactPreference) => item.channel === evidence.channel && item.purpose === evidence.purpose;
      const event = nextCrmContactPreference(point, evidence, access.userId, now);
      const changed = CrmContactPointSchema.parse({ ...point, revision, preferences: [...point.preferences.filter(item => !match(item)), event] });
      await store.update({ ...current, point: changed }, point.revision, event);
      return this.record(store, access, changed, command.operationId, "preference_recorded", fingerprint);
    }, "business", wideDenial);
  }

  basis(principal: CorePrincipal, customerId: string, pointId: string, input: unknown) {
    CrmIdSchema.parse(pointId);
    const { contactId, channel, purpose } = CrmContactBasisQuerySchema.parse(input), relation = this.relation(customerId, contactId);
    return this.run(principal, relation, "read", async (store, access) => {
      const { customer, contact } = await this.requireRelation(store, access, relation);
      const value = await this.requirePoint(store, relation, pointId);
      const { point } = value;
      if ((point.kind === "email") !== (channel === "email"))
        throw new CrmError("state_conflict", "联系渠道与联系方式不匹配");
      if (customer.archived || contact?.endedAt || point.retiredAt || await store.hasDestinationHold(value, channel, purpose))
        return { decision: "denied" as const };
      const decision = point.preferences.find(item => item.channel === channel && item.purpose === purpose)?.decision ?? "unknown";
      return { decision };
    });
  }

  receipt(principal: CorePrincipal, customerId: string, input: unknown): Promise<CrmContactPointReceiptLookup> {
    const { contactId, operationId } = CrmContactPointReceiptQuerySchema.parse(input), relation = this.relation(customerId, contactId);
    return this.run(principal, relation, "read", async (store, access) => {
      await this.requireRelation(store, access, relation);
      const stored = await store.receipt(operationId);
      if (!stored || stored.actorId !== access.userId || !sameContactPointRelation(stored.result, relation))
        return { status: "unavailable" };
      await this.requirePoint(store, relation, stored.result.pointId);
      return { status: "recorded", receipt: stored.result };
    }, "original_receipt");
  }

  private relation(customerId: string, contactId?: string): CrmContactPointRelation {
    return { customerId: CrmIdSchema.parse(customerId), ...(contactId && { contactId }) };
  }

  private run<T>(principal: CorePrincipal, relation: CrmContactPointRelation, action: CrmContactPointRequest["action"],
    work: (store: CrmContactPointStore, access: CrmCustomerAccess) => Promise<T>,
    purpose: CrmContactPointRequest["purpose"] = "business", wideDenial = false) {
    if (principal.audience !== "operator") return Promise.reject(new CrmError("denied", "联系方式操作需要租户后台身份"));
    return this.execution.run({ principal, action, mutation: action !== "read", purpose, contact: relation.contactId !== undefined, wideDenial },
      (store, access) => {
        if (access.tenantId !== principal.tenantId || access.userId !== principal.subjectId || access.scope !== "own")
          throw new CrmError("denied", "联系方式操作与当前授权范围不一致");
        return work(store, access);
      });
  }

  private async requireRelation(store: CrmContactPointStore, access: CrmCustomerAccess, relation: CrmContactPointRelation) {
    const customer = await store.customer(relation.customerId, access.userId);
    if (!customer || customer.id !== relation.customerId || customer.tenantId !== access.tenantId || customer.ownerId !== access.userId)
      throw new CrmError("not_found", "客户不存在或不在当前关系范围");
    const contact = relation.contactId && customer.kind === "organization" ? await store.contact(customer.id, relation.contactId) : undefined;
    if (relation.contactId && (!contact || contact.id !== relation.contactId || contact.customerId !== customer.id))
      throw new CrmError("not_found", "联系人不存在或不在当前关系范围");
    return { customer, contact };
  }

  private assertActive({ customer, contact }: { customer: CrmCustomer; contact?: CrmContact }) {
    if (customer.archived || contact?.endedAt) throw new CrmError("state_conflict", "客户已归档或联系人关系已结束");
  }

  private async requirePoint(store: CrmContactPointStore, relation: CrmContactPointRelation, pointId: string) {
    const current = await store.point(relation, pointId);
    if (!current || current.point.id !== pointId || !sameContactPointRelation(current.point, relation))
      throw new CrmError("not_found", "联系方式不存在或不在当前关系范围");
    return current;
  }

  private fingerprint(access: CrmCustomerAccess, relation: CrmContactPointRelation, action: string, input: unknown) {
    return createHash("sha256").update(JSON.stringify([access.tenantId, access.userId, "contact-point", relation, action, input])).digest("hex");
  }

  private async previous(store: CrmContactPointStore, access: CrmCustomerAccess, relation: CrmContactPointRelation,
    operationId: string, fingerprint: string) {
    const previous = await store.receipt(operationId);
    if (!previous) return;
    if (previous.actorId !== access.userId || previous.fingerprint !== fingerprint || !sameContactPointRelation(previous.result, relation))
      throw new CrmError("operation_conflict", "原操作键已用于其他请求，请核对原操作");
    await this.requirePoint(store, relation, previous.result.pointId);
    return previous.result;
  }

  private async record(store: CrmContactPointStore, access: CrmCustomerAccess, point: CrmContactPoint,
    operationId: string, action: CrmContactPointReceipt["action"], fingerprint: string) {
    const result = CrmContactPointReceiptSchema.parse({ operationId, pointId: point.id, customerId: point.customerId,
      contactId: point.contactId, revision: point.revision, action });
    await store.saveReceipt({ actorId: access.userId, fingerprint, result });
    return result;
  }
}
