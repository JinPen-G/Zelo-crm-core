/** 公共文件会话及冻结由平台处理。CRM 只持对象授权、绑定、下载释放和解绑的业务权威。 */
import { createHash, randomUUID } from "node:crypto";
import type { CorePrincipal } from "@rental-os/core-contracts";
import type { CoreHostSqlTransaction } from "@rental-os/core-host/mysql";
import type { PlatformCoreBusinessAudit, PlatformCoreTransaction } from "@rental-os/platform-core-host";
import { frozenFileContentHash } from "@rental-os/platform-contracts/file-content-binding";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { FileStorageApplication, FileStoragePrimitives, FileStorageRepository, type FileStorageApplicationParticipants,
  type FileStorageApplicationTransaction, type FileStorageAuthority, type StoredFileAsset } from "@rental-os/platform-server/files";
import { ServiceUnavailableException } from "@nestjs/common";
import {
  BeginCrmAttachmentSchema, CompleteCrmAttachmentSchema, CrmAttachmentSchema, CrmAttachmentScopeSchema, CrmAttachmentSessionSchema,
  CrmAttachmentListQuerySchema, CrmAttachmentListSchema, CrmAttachmentDetachReceiptSchema, CrmFileIdSchema,
  CRM_ATTACHMENT_SCENES, DetachCrmAttachmentSchema, CrmOpportunityEvidenceScopeSchema, CrmOpportunityEvidenceListSchema, CrmActivityAttachmentHistorySchema,
  type CrmAttachmentScope, type CrmOpportunityEvidenceScope
} from "./attachment-contracts";
import { CRM_CORE_ID, CrmError, CrmIdSchema } from "./contracts";

export type CrmAttachmentPermission = "read" | "upload" | "download" | "detach";
type TxWithFiles = PlatformCoreTransaction & FileStorageApplicationTransaction;
type CrmFileOwner = {
  businessType: CrmAttachmentScope["objectType"]; businessId: string; uploadScene: string;
  principal: CorePrincipal; actorUserId?: string;
};
type Binding = { fileAssetId: string; objectType: string; objectId: string; contentHash: string; attachedAt: string; detachedAt: string | null };
type FileConfig = NonNullable<Awaited<ReturnType<FileStorageApplicationParticipants<TxWithFiles>["runtimeConfig"]>>>;
class CrmObjectBytes extends FileStoragePrimitives {
  read(config: FileConfig, asset: StoredFileAsset) {
    return this.readObjectContent(config, asset.storageKey, asset.mimeType, asset.sizeBytes);
  }
}

export interface CrmAttachmentRuntimeInput<Tx extends TxWithFiles> {
  files: Omit<FileStorageApplicationParticipants<Tx>, "allowSimulation" | "excludedUploadScene">;
  authorize(tx: Tx, principal: CorePrincipal, scope: CrmAttachmentScope, action: CrmAttachmentPermission): Promise<{
    revalidate(): Promise<void>;
  }>;
  audit: PlatformCoreBusinessAudit<Tx>;
}

async function binding(tx: CoreHostSqlTransaction, tenantId: string, scope: CrmAttachmentScope, fileId: string) {
  const rows = await tx.$queryRaw<Binding[]>`
    SELECT file_asset_id AS fileAssetId, object_type AS objectType, object_id AS objectId, content_hash AS contentHash,
      attached_at AS attachedAt, detached_at AS detachedAt FROM crm_attachment_bindings
    WHERE tenant_id=${tenantId} AND object_type=${scope.objectType} AND object_id=${scope.objectId} AND file_asset_id=${fileId} FOR UPDATE`;
  return rows[0];
}

function owner(principal: CorePrincipal, scope: CrmAttachmentScope, upload: boolean): CrmFileOwner {
  if (principal.audience !== "operator") throw new CrmError("denied", "附件需要租户后台身份");
  return { principal, businessType: scope.objectType, businessId: scope.objectId, uploadScene: CRM_ATTACHMENT_SCENES[scope.objectType],
    ...(upload ? { actorUserId: principal.subjectId } : {}) };
}

function requireOwner(tenantId: string, value: CrmFileOwner | undefined, target: {
  businessModule: string; businessType: string; businessId: string | null; uploadScene: string;
}) {
  if (!value || value.principal.tenantId !== tenantId || value.principal.audience !== "operator"
    || target.businessModule !== CRM_CORE_ID || value.businessType !== target.businessType
    || value.businessId !== target.businessId || value.uploadScene !== target.uploadScene)
    throw new CrmError("not_found", "附件不在当前业务对象范围");
  return { scope: CrmAttachmentScopeSchema.parse({ objectType: value.businessType, objectId: value.businessId }), principal: value.principal };
}

function project(asset: StoredFileAsset) {
  return CrmAttachmentSchema.parse({ fileAssetId: asset.id, fileName: asset.fileName, mimeType: asset.mimeType,
    sizeBytes: asset.sizeBytes, createdAt: asset.createdAt.toISOString() });
}

function projectSession({ sessionId, fileAssetId, status, expiresAt, uploadUrl, uploadHeaders }: Awaited<ReturnType<FileStorageApplication<CrmFileOwner, TxWithFiles>["readUploadReceipt"]>>) {
  return CrmAttachmentSessionSchema.parse({ sessionId, fileAssetId, status, expiresAt, uploadUrl, uploadHeaders });
}

export type CrmFileAssetReader = Pick<FileStorageApplicationTransaction["fileAsset"], "findFirst">;

/** 普通关联要求未解绑。历史读取另传原关闭引用中的冻结摘要。 */
export async function readCrmFrozenAttachment(tx: CoreHostSqlTransaction, assets: CrmFileAssetReader, principal: CorePrincipal,
  scope: CrmAttachmentScope, fileId: string, historyHash?: string) {
  const fileOwner = owner(principal, scope, false);
  const row = await binding(tx, principal.tenantId, scope, fileId);
  if (!row || row.fileAssetId !== fileId || row.objectType !== scope.objectType || row.objectId !== scope.objectId
    || (historyHash === undefined ? Boolean(row.detachedAt) : historyHash !== row.contentHash))
    throw new CrmError("not_found", "附件不存在或原关联不可用");
  const asset = await assets.findFirst({ where: { id: fileId, tenantId: principal.tenantId, status: "active" } });
  if (!asset || asset.id !== fileId || asset.tenantId !== principal.tenantId || asset.status !== "active")
    throw new CrmError("not_found", "原附件不可读取");
  requireOwner(principal.tenantId, fileOwner, asset);
  if (frozenFileContentHash(asset) !== row.contentHash) throw new CrmError("state_conflict", "附件冻结依据已变化");
  return { row, asset, display: project(asset) };
}

function opportunityScope({ opportunityId }: CrmOpportunityEvidenceScope): CrmAttachmentScope {
  return { objectType: "opportunity", objectId: opportunityId };
}

async function readEvidence(tx: CoreHostSqlTransaction, tenantId: string, target: CrmOpportunityEvidenceScope, onlyFile?: string) {
  // 同一个关闭结果只能读取其自己的冻结引用，即使相同商机稍后再次赢单。
  const closures = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM crm_opportunity_close_results
    WHERE tenant_id=${tenantId} AND opportunity_id=${target.opportunityId} AND id=${target.closeId}
      AND JSON_UNQUOTE(JSON_EXTRACT(value,'$.outcome'))='won'`;
  if (closures[0]?.id !== target.closeId) throw new CrmError("not_found", "原关闭结果不可访问");
  const rows = await tx.$queryRaw<Array<{ fileId: string; contentHash: string }>>`
    SELECT file_asset_id AS fileId, content_hash AS contentHash FROM crm_opportunity_close_files
    WHERE tenant_id=${tenantId} AND opportunity_id=${target.opportunityId} AND close_id=${target.closeId}
    AND (${onlyFile ?? null} IS NULL OR file_asset_id=${onlyFile ?? null}) ORDER BY file_asset_id LIMIT 11`;
  if (rows.length > 10) throw new CrmError("state_conflict", "原关闭附件记录不一致");
  return rows;
}

export function createCrmAttachmentRuntime<Tx extends TxWithFiles>(input: CrmAttachmentRuntimeInput<Tx>) {
  const inTransaction = <T>(work: (tx: Tx) => Promise<T>, tx?: Tx) => tx ? work(tx) : input.files.transaction(work);
  const audit = (tx: Tx, principal: CorePrincipal, scope: CrmAttachmentScope, fileId: string, operationId: string, state: string, closeId?: string) =>
    input.audit.recordCoreBusinessReceipt(tx, { coreId: CRM_CORE_ID, tenantId: principal.tenantId, userId: principal.subjectId,
      targetType: "crm-attachment", targetId: fileId, operationId, revision: state === "detached" ? 2 : 1, state,
      fingerprint: requestFingerprint([scope.objectType, scope.objectId, fileId, state, ...(closeId ? [closeId] : [])]) });

  const readAsset = (tx: Tx, principal: CorePrincipal, scope: CrmAttachmentScope, fileId: string, historyHash?: string) =>
    readCrmFrozenAttachment(tx, tx.fileAsset, principal, scope, fileId, historyHash);

  const authorityFor = (objectType: CrmAttachmentScope["objectType"]): FileStorageAuthority<CrmFileOwner, Tx> => ({
    binding: { businessModule: CRM_CORE_ID, businessType: objectType, uploadScene: CRM_ATTACHMENT_SCENES[objectType] },
    authorityKey: () => { throw new Error("CRM files use authenticated byte delivery"); },
    isTenantSharedBinding: () => true,
    assertUpload: ({ tenantId, request, owner }, tx) => {
      const { principal, scope } = requireOwner(tenantId, owner, request);
      return inTransaction(async transaction => {
        const lease = await input.authorize(transaction, principal, scope, "upload");
        await lease.revalidate();
      }, tx);
    },
    assertAsset: ({ tenantId, asset, owner, operation }, tx) => {
      const { principal, scope } = requireOwner(tenantId, owner, asset);
      if ((operation !== "complete" && operation !== "receipt") || asset.uploadedBy !== principal.subjectId)
        throw new CrmError("denied", "只允许原上传人核对或完成该附件");
      return inTransaction(async transaction => {
        const lease = await input.authorize(transaction, principal, scope, "upload");
        if (asset.status === "active") await readAsset(transaction, principal, scope, asset.id);
        await lease.revalidate();
      }, tx);
    },
    afterActivate: async ({ tenantId, asset, owner, session, contentHash }, tx) => {
      const { principal, scope } = requireOwner(tenantId, owner, asset);
      if (!contentHash || contentHash !== frozenFileContentHash(asset))
        throw new CrmError("state_conflict", "附件未取得有效的字节冻结依据");
      const lease = await input.authorize(tx, principal, scope, "upload");
      const changed = await tx.$executeRaw`
        INSERT INTO crm_attachment_bindings (tenant_id, file_asset_id, object_type, object_id, content_hash, attached_at)
        VALUES (${tenantId},${asset.id},${scope.objectType},${scope.objectId},${contentHash},${new Date().toISOString()})`;
      if (changed !== 1) throw new CrmError("state_conflict", "附件关联未保存");
      await audit(tx, principal, scope, asset.id, session.id, "attached");
      await lease.revalidate();
    }
  });

  const files = new FileStorageApplication({ ...input.files, allowSimulation: false, excludedUploadScene: undefined },
    (Object.keys(CRM_ATTACHMENT_SCENES) as CrmAttachmentScope["objectType"][]).map(authorityFor));
  const fileRecords = new FileStorageRepository(input.files.store);
  const reader = new CrmObjectBytes();
  let reads = 0;

  async function download(principal: CorePrincipal, scope: CrmAttachmentScope, fileId: string,
    deliver: (bytes: Buffer, display: ReturnType<typeof project>) => Promise<void>, history?: CrmOpportunityEvidenceScope | "activity") {
    const checkedAsset = async (tx: Tx) => {
      if (!history) return readAsset(tx, principal, scope, fileId);
      if (history === "activity") {
        const original = await binding(tx, principal.tenantId, scope, fileId);
        if (scope.objectType !== "activity" || !original) throw new CrmError("not_found", "活动附件原关联不可读");
        return readAsset(tx, principal, scope, fileId, original.contentHash);
      }
      const rows = await readEvidence(tx, principal.tenantId, history, fileId);
      if (rows.length !== 1 || rows[0].fileId !== fileId) throw new CrmError("not_found", "附件并非该关闭结果的原依据");
      return readAsset(tx, principal, scope, fileId, rows[0].contentHash);
    };
    CrmFileIdSchema.parse(fileId);
    if (reads >= 4) throw new ServiceUnavailableException("附件读取繁忙，请稍后重试");
    ++reads;
    try {
      const original = await input.files.transaction(async tx => {
        const lease = await input.authorize(tx, principal, scope, "download");
        const result = await checkedAsset(tx);
        await lease.revalidate();
        return result;
      });
      const config = await input.files.runtimeConfig(principal.tenantId, original.asset.storageProvider);
      if (!config || frozenFileContentHash(original.asset, config) !== original.row.contentHash)
        throw new ServiceUnavailableException("原附件存储配置不可用");
      let bytes: Buffer;
      try { bytes = await reader.read(config, original.asset); }
      catch { throw new ServiceUnavailableException("暂时无法读取原附件"); }
      if (bytes.length !== original.display.sizeBytes || createHash("sha256").update(bytes).digest("hex") !== original.row.contentHash)
        throw new CrmError("state_conflict", "原附件的字节长度或摘要不一致");
      const display = await input.files.transaction(async tx => {
        await input.files.assertEnabled(tx, principal.tenantId, config);
        const lease = await input.authorize(tx, principal, scope, "download");
        const current = await checkedAsset(tx);
        if (current.asset.storageKey !== original.asset.storageKey || current.row.contentHash !== original.row.contentHash
          || current.asset.updatedAt.getTime() !== original.asset.updatedAt.getTime()
          || requestFingerprint(current.display) !== requestFingerprint(original.display)
          || frozenFileContentHash(current.asset, config) !== original.row.contentHash)
          throw new CrmError("state_conflict", "读取期间附件依据已变化");
        await audit(tx, principal, scope, fileId, randomUUID(), history ? "evidence_downloaded" : "downloaded",
          typeof history === "object" ? history.closeId : undefined);
        await lease.revalidate();
        return current.display;
      });
      await deliver(bytes, display);
    } finally {
      --reads;
    }
  }

  return {
    async begin(principal: CorePrincipal, target: unknown, value: unknown) {
      const scope = CrmAttachmentScopeSchema.parse(target), { operationId, ...metadata } = BeginCrmAttachmentSchema.parse(value);
      const uploadOwner = owner(principal, scope, true);
      const session = await files.createUploadSession(principal.tenantId, { ...metadata, businessModule: CRM_CORE_ID,
        businessType: scope.objectType, businessId: scope.objectId, uploadScene: uploadOwner.uploadScene, idempotencyKey: operationId }, uploadOwner);
      return projectSession(session);
    },
    async receipt(principal: CorePrincipal, target: unknown, sessionId: string) {
      const scope = CrmAttachmentScopeSchema.parse(target);
      return projectSession(await files.readUploadReceipt(principal.tenantId, CrmIdSchema.parse(sessionId), owner(principal, scope, true)));
    },
    async receiptByOperation(principal: CorePrincipal, target: unknown, value: unknown) {
      const scope = CrmAttachmentScopeSchema.parse(target), { operationId } = DetachCrmAttachmentSchema.parse(value);
      const uploadOwner = owner(principal, scope, true);
      await input.files.transaction(async tx => {
        const lease = await input.authorize(tx, principal, scope, "upload");
        await lease.revalidate();
      });
      const session = await fileRecords.findUploadSession(principal.tenantId, { idempotencyKey: operationId });
      if (!session) throw new CrmError("not_found", "原上传会话尚不可核对");
      return projectSession(await files.readUploadReceipt(principal.tenantId, session.id, uploadOwner));
    },
    async complete(principal: CorePrincipal, target: unknown, sessionId: string, value: unknown) {
      const scope = CrmAttachmentScopeSchema.parse(target);
      const asset = await files.completeUpload(principal.tenantId, CrmIdSchema.parse(sessionId), CompleteCrmAttachmentSchema.parse(value),
        owner(principal, scope, true));
      return input.files.transaction(async tx => {
        const lease = await input.authorize(tx, principal, scope, "upload");
        const result = await readAsset(tx, principal, scope, asset.id);
        await lease.revalidate();
        return result.display;
      });
    },
    async list(principal: CorePrincipal, target: unknown, value: unknown) {
      const scope = CrmAttachmentScopeSchema.parse(target), query = CrmAttachmentListQuerySchema.parse(value);
      return input.files.transaction(async tx => {
        const lease = await input.authorize(tx, principal, scope, "read");
        const ids = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT file_asset_id AS id FROM crm_attachment_bindings
          WHERE tenant_id=${principal.tenantId} AND object_type=${scope.objectType} AND object_id=${scope.objectId}
            AND detached_at IS NULL AND file_asset_id>${query.after ?? ""} ORDER BY file_asset_id LIMIT ${query.limit + 1}`;
        const rows = [];
        for (const { id } of ids.slice(0, query.limit)) rows.push((await readAsset(tx, principal, scope, id)).display);
        await lease.revalidate();
        return CrmAttachmentListSchema.parse({ rows, next: ids.length > query.limit ? rows.at(-1)?.fileAssetId : undefined });
      });
    },
    async detach(principal: CorePrincipal, target: unknown, fileId: string, value: unknown) {
      const scope = CrmAttachmentScopeSchema.parse(target), { operationId } = DetachCrmAttachmentSchema.parse(value);
      CrmFileIdSchema.parse(fileId);
      return input.files.transaction(async tx => {
        const lease = await input.authorize(tx, principal, scope, "detach");
        const row = await binding(tx, principal.tenantId, scope, fileId);
        if (!row) throw new CrmError("not_found", "附件不存在或不在当前业务对象范围");
        const records = await tx.$queryRaw<Array<{ fileId: string; actorId: string }>>`
          SELECT file_asset_id AS fileId, actor_id AS actorId FROM crm_attachment_detach_operations
           WHERE tenant_id=${principal.tenantId} AND operation_id=${operationId}`;
        if (records[0]) {
          if (records[0].fileId !== fileId || records[0].actorId !== principal.subjectId || !row.detachedAt)
            throw new CrmError("operation_conflict", "原操作键已用于其他附件或操作人");
        } else {
          if (row.detachedAt) throw new CrmError("state_conflict", "该附件关联已经解除");
          const changed = await tx.$executeRaw`
            UPDATE crm_attachment_bindings SET detached_at=${new Date().toISOString()}
            WHERE tenant_id=${principal.tenantId} AND file_asset_id=${fileId} AND detached_at IS NULL`;
          if (changed !== 1) throw new CrmError("state_conflict", "附件关联已变化");
          await tx.$executeRaw`
            INSERT INTO crm_attachment_detach_operations (tenant_id,operation_id,file_asset_id,actor_id)
            VALUES (${principal.tenantId},${operationId},${fileId},${principal.subjectId})`;
          await audit(tx, principal, scope, fileId, operationId, "detached");
        }
        await lease.revalidate();
        return CrmAttachmentDetachReceiptSchema.parse({ fileAssetId: fileId, operationId, detached: true });
      });
    },
    async closeEvidence(principal: CorePrincipal, value: unknown) {
      const target = CrmOpportunityEvidenceScopeSchema.parse(value), scope = opportunityScope(target);
      return input.files.transaction(async tx => {
        const lease = await input.authorize(tx, principal, scope, "read");
        const references = await readEvidence(tx, principal.tenantId, target), rows = [];
        for (const { fileId, contentHash } of references) {
          rows.push((await readAsset(tx, principal, scope, fileId, contentHash)).display);
        }
        await lease.revalidate();
        return CrmOpportunityEvidenceListSchema.parse({ rows });
      });
    },
    activityHistory(principal: CorePrincipal, activityId: string, value: unknown) {
      const scope = { objectType: "activity" as const, objectId: CrmIdSchema.parse(activityId) };
      const query = CrmAttachmentListQuerySchema.parse(value);
      return input.files.transaction(async tx => {
        const lease = await input.authorize(tx, principal, scope, "read");
        const references = await tx.$queryRaw<Array<{ fileId: string; contentHash: string }>>`
          SELECT file_asset_id AS fileId,content_hash AS contentHash FROM crm_attachment_bindings
          WHERE tenant_id=${principal.tenantId} AND object_type='activity' AND object_id=${scope.objectId}
            AND file_asset_id>${query.after ?? ""} ORDER BY file_asset_id LIMIT ${query.limit + 1}`;
        const rows = [];
        for (const { fileId, contentHash } of references.slice(0, query.limit)) {
          const { row, display } = await readAsset(tx, principal, scope, fileId, contentHash);
          rows.push({ ...display, attachedAt: row.attachedAt, detachedAt: row.detachedAt ?? undefined });
        }
        await lease.revalidate();
        return CrmActivityAttachmentHistorySchema.parse({ rows, next: references.length > query.limit ? rows.at(-1)?.fileAssetId : undefined });
      });
    },
    download(principal: CorePrincipal, target: unknown, fileId: string, deliver: Parameters<typeof download>[3]) {
      return download(principal, CrmAttachmentScopeSchema.parse(target), fileId, deliver);
    },
    downloadEvidence(principal: CorePrincipal, value: unknown, fileId: string, deliver: Parameters<typeof download>[3]) {
      const target = CrmOpportunityEvidenceScopeSchema.parse(value);
      return download(principal, opportunityScope(target), fileId, deliver, target);
    },
    downloadActivityHistory(principal: CorePrincipal, activityId: string, fileId: string, deliver: Parameters<typeof download>[3]) {
      return download(principal, { objectType: "activity", objectId: CrmIdSchema.parse(activityId) }, fileId, deliver, "activity");
    }
  };
}

export type CrmAttachmentRuntime = ReturnType<typeof createCrmAttachmentRuntime>;
