/** 附件入口显式登记。下载响应为经过当前授权的原文件字节。 */
import { z } from "zod";
import { CrmIdSchema } from "./contract-values";
import { BeginCrmAttachmentSchema, CompleteCrmAttachmentSchema, CrmAttachmentDetachReceiptSchema, CrmAttachmentListQuerySchema,
  CrmAttachmentListSchema, CrmAttachmentSchema, CrmAttachmentScopeSchema, CrmAttachmentSessionSchema, CrmFileIdSchema,
  DetachCrmAttachmentSchema, CrmOpportunityEvidenceScopeSchema, CrmOpportunityEvidenceListSchema, CrmOpportunityEvidenceContentSchema,
  CrmAttachmentContentSchema, CrmActivityAttachmentHistorySchema } from "./attachment-contracts";

const path = "attachments/:objectType/:objectId";
const file = CrmAttachmentScopeSchema.extend({ fileId: CrmFileIdSchema });
const session = CrmAttachmentScopeSchema.extend({ sessionId: CrmIdSchema });
const common = { resource: "attachment", purpose: "business", startsNewBusiness: false } as const;
const evidence = "attachments/opportunity/:opportunityId/close-results/:closeId";
const activity = z.object({ activityId: CrmIdSchema }).strict(), activityHistory = "attachments/activity/:activityId/history";
export const CRM_ATTACHMENT_HTTP = {
  activityAttachmentHistory: { ...common, method: "POST", path: `${activityHistory}/query`, permission: "read", params: activity,
    body: CrmAttachmentListQuerySchema, response: CrmActivityAttachmentHistorySchema, summary: "读取当前获权的活动附件原关联" },
  activityAttachmentHistoryContent: { ...common, method: "POST", path: `${activityHistory}/file/:fileId/content`, permission: "download",
    params: activity.extend({ fileId: CrmFileIdSchema }), response: CrmAttachmentContentSchema, summary: "读取活动历史附件的获权原字节" },
  opportunityEvidenceList: { ...common, method: "GET", path: evidence, permission: "read", params: CrmOpportunityEvidenceScopeSchema,
    summary: "读取原赢单结果的冻结附件依据", response: CrmOpportunityEvidenceListSchema },
  opportunityEvidenceContent: { ...common, method: "POST", path: `${evidence}/file/:fileId/content`, permission: "download",
    params: CrmOpportunityEvidenceScopeSchema.extend({ fileId: CrmFileIdSchema }),
    summary: "通过后台请求信封读取原赢单附件的获权内容", response: CrmOpportunityEvidenceContentSchema },
  opportunityEvidenceDownload: { ...common, method: "POST", path: `${evidence}/file/:fileId/download`, permission: "download",
    params: CrmOpportunityEvidenceScopeSchema.extend({ fileId: CrmFileIdSchema }), summary: "下载原赢单结果的获权附件", binaryResponse: true },
  attachmentList: { ...common, method: "POST", path: `${path}/query`, permission: "read", summary: "读取当前业务对象的附件清单",
    params: CrmAttachmentScopeSchema, body: CrmAttachmentListQuerySchema, response: CrmAttachmentListSchema },
  attachmentBegin: { ...common, method: "POST", path: `${path}/upload`, permission: "upload", summary: "创建或核对当前对象的原上传会话",
    params: CrmAttachmentScopeSchema, body: BeginCrmAttachmentSchema, response: CrmAttachmentSessionSchema },
  attachmentReceipt: { ...common, method: "GET", path: `${path}/upload/:sessionId`, permission: "upload", summary: "核对原上传会话",
    params: session, response: CrmAttachmentSessionSchema },
  attachmentOperation: { ...common, method: "POST", path: `${path}/upload/operation`, permission: "upload", summary: "按原操作键核对上传会话",
    params: CrmAttachmentScopeSchema, body: DetachCrmAttachmentSchema, response: CrmAttachmentSessionSchema },
  attachmentComplete: { ...common, method: "POST", path: `${path}/upload/:sessionId/complete`, permission: "upload", summary: "冻结并激活原上传",
    params: session, body: CompleteCrmAttachmentSchema, response: CrmAttachmentSchema },
  attachmentDownload: { ...common, method: "POST", path: `${path}/file/:fileId/download`, permission: "download", summary: "下载获权原文件的完整字节",
    params: file, binaryResponse: true },
  attachmentContent: { ...common, method: "POST", path: `${path}/file/:fileId/content`, permission: "download",
    params: file, response: CrmAttachmentContentSchema, summary: "通过后台请求信封读取当前附件内容" },
  attachmentDetach: { ...common, method: "POST", path: `${path}/file/:fileId/detach`, permission: "detach", summary: "解除普通附件关联",
    params: file, body: DetachCrmAttachmentSchema, response: CrmAttachmentDetachReceiptSchema }
} as const;
