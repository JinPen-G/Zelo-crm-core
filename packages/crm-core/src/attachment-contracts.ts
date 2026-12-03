/** CRM 附件只接受经登记的对象和文件格式。文件元数据由公共文件表持有。 */
import { z } from "zod";
import { CrmIdSchema } from "./contract-values";

export const CRM_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const CrmAttachmentObjectTypeSchema = z.enum(["customer", "lead", "opportunity", "activity"]);
export type CrmAttachmentObjectType = z.infer<typeof CrmAttachmentObjectTypeSchema>;
export const CrmAttachmentScopeSchema = z.object({
  objectType: CrmAttachmentObjectTypeSchema, objectId: CrmIdSchema
}).strict();
export type CrmAttachmentScope = z.infer<typeof CrmAttachmentScopeSchema>;
export const CrmOpportunityEvidenceScopeSchema = z.object({ opportunityId: CrmIdSchema, closeId: CrmIdSchema }).strict();
export type CrmOpportunityEvidenceScope = z.infer<typeof CrmOpportunityEvidenceScopeSchema>;
export const CrmFileIdSchema = z.string().regex(/^file_[a-f0-9]{32}$(?![\s\S])/);
export const CrmAttachmentMimeSchema = z.enum(["application/pdf", "image/jpeg", "image/png", "text/plain"]);
export const CrmAttachmentNameSchema = z.string().trim().min(1).max(180).regex(/^[^"\\/\u0000-\u001f\u007f]+$(?![\s\S])/);
const size = z.number().int().min(1).max(CRM_ATTACHMENT_MAX_BYTES);
const hash = z.string().regex(/^[a-f0-9]{64}$(?![\s\S])/);
export const BeginCrmAttachmentSchema = z.object({
  operationId: CrmIdSchema, fileName: CrmAttachmentNameSchema, mimeType: CrmAttachmentMimeSchema, sizeBytes: size
}).strict();
export const CompleteCrmAttachmentSchema = z.object({ checksum: hash.optional() }).strict();
export const DetachCrmAttachmentSchema = z.object({ operationId: CrmIdSchema }).strict();
export const CrmAttachmentSessionSchema = z.object({
  sessionId: CrmIdSchema, fileAssetId: CrmFileIdSchema, status: z.string(), expiresAt: z.string().datetime(),
  uploadUrl: z.string().url().optional(), uploadHeaders: z.record(z.string()).optional()
}).strict();
export const CrmAttachmentSchema = z.object({
  fileAssetId: CrmFileIdSchema, fileName: CrmAttachmentNameSchema, mimeType: CrmAttachmentMimeSchema,
  sizeBytes: size, createdAt: z.string().datetime()
}).strict();
export type CrmAttachment = z.infer<typeof CrmAttachmentSchema>;
export const CrmAttachmentListQuerySchema = z.object({
  after: CrmFileIdSchema.optional(), limit: z.number().int().min(1).max(100).default(30)
}).strict();
export const CrmAttachmentListSchema = z.object({
  rows: z.array(CrmAttachmentSchema).max(100), next: CrmFileIdSchema.optional()
}).strict();
export const CrmOpportunityEvidenceListSchema = z.object({ rows: z.array(CrmAttachmentSchema).max(10) }).strict();
export const CrmAttachmentContentSchema = CrmAttachmentSchema.extend({
  base64: z.string().min(4).max(4 * Math.ceil(CRM_ATTACHMENT_MAX_BYTES / 3))
});
export const CrmOpportunityEvidenceContentSchema = CrmAttachmentContentSchema;
export const CrmActivityAttachmentHistorySchema = z.object({
  rows: z.array(CrmAttachmentSchema.extend({
    attachedAt: z.string().datetime(), detachedAt: z.string().datetime().optional()
  })).max(100), next: CrmFileIdSchema.optional()
}).strict();
export const CrmAttachmentDetachReceiptSchema = z.object({
  fileAssetId: CrmFileIdSchema, operationId: CrmIdSchema, detached: z.literal(true)
}).strict();
export const CRM_ATTACHMENT_PERMISSIONS = [
  { resource: "attachment", action: "read", name: "查看获权对象的附件清单" },
  { resource: "attachment", action: "upload", name: "上传附件到获权对象" },
  { resource: "attachment", action: "download", name: "下载获权对象的附件" },
  { resource: "attachment", action: "detach", name: "解除获权对象的普通附件关联" }
] as const;

export const CRM_ATTACHMENT_SCENES = {
  customer: "crm_customer_attachment", lead: "crm_lead_attachment",
  opportunity: "crm_opportunity_attachment", activity: "crm_activity_attachment"
} as const satisfies Record<CrmAttachmentObjectType, string>;
