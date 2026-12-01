/** 客户时间线HTTP与正式服务同源；原事实只由服务端参加者确认。 */
import { z } from "zod";
import { CrmIdSchema } from "./contract-values";
import { CrmRecordServiceSchema, CrmCreateFollowUpSchema, CrmTimelineReceiptSchema,
  CrmTimelineReceiptLookupSchema, CrmTimelinePageSchema, CrmTimelineQuerySchema } from "./timeline-contracts";
export const CRM_TIMELINE_HTTP = {
  timeline: { method: "POST", path: "timeline/query", resource: "activity", permission: "read", purpose: "business", startsNewBusiness: false,
    summary: "读取当前客户主关联的服务记录和跟进", body: CrmTimelineQuerySchema, response: CrmTimelinePageSchema },
  recordService: { method: "POST", path: "activities/service-records", resource: "activity", permission: "record", purpose: "business", startsNewBusiness: true,
    summary: "按原完成事实登记服务记录", body: CrmRecordServiceSchema, response: CrmTimelineReceiptSchema },
  createFollowUp: { method: "POST", path: "tasks/follow-up", resource: "task", permission: "create", purpose: "business", startsNewBusiness: true,
    summary: "沿原服务记录建立受权跟进", body: CrmCreateFollowUpSchema, response: CrmTimelineReceiptSchema },
  timelineReceipt: { method: "GET", path: "timeline-operations/:operationId", resource: "activity", permission: "read", purpose: "original_receipt", startsNewBusiness: false,
    summary: "只读本人活动或待办的原结果", params: z.object({ operationId: CrmIdSchema }).strict(), response: CrmTimelineReceiptLookupSchema }
} as const;
