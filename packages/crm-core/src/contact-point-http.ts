/** 同源登记的联系方式和联系依据政策。核对原操作与核查联系依据均只读。 */
import { z } from "zod";
import { CrmIdSchema } from "./contract-values";
import { ChangeCrmContactPointSchema, CreateCrmContactPointSchema, CrmContactBasisQuerySchema, CrmContactBasisSchema,
  CrmContactPointPageSchema, CrmContactPointQuerySchema, CrmContactPointReceiptLookupSchema, CrmContactPointReceiptQuerySchema,
  CrmContactPointReceiptSchema } from "./contact-point-contracts";

const customer = z.object({ customerId: CrmIdSchema }).strict();
const point = customer.extend({ pointId: CrmIdSchema });
const base = "customers/:customerId/contact-points";
const read = { method: "POST", resource: "contact-point", permission: "read", startsNewBusiness: false } as const;
export const CRM_CONTACT_POINT_HTTP = {
  contactPointList: { ...read, path: `${base}/query`, purpose: "business", params: customer,
    summary: "读取当前关系的联系方式和最新联系依据", body: CrmContactPointQuerySchema, response: CrmContactPointPageSchema },
  contactPointCreate: { method: "POST", path: base, resource: "contact-point", permission: "create", purpose: "business",
    startsNewBusiness: true, params: customer, summary: "录入当前关系的联系方式", body: CreateCrmContactPointSchema,
    response: CrmContactPointReceiptSchema },
  contactPointChange: { method: "POST", path: `${base}/:pointId/change`, resource: "contact-point", permission: "update", purpose: "business",
    startsNewBusiness: false, params: point, summary: "记录联系依据或停用联系方式", body: ChangeCrmContactPointSchema,
    response: CrmContactPointReceiptSchema },
  contactPointBasis: { ...read, path: `${base}/:pointId/basis`, purpose: "business", params: point,
    summary: "核查联系点在指定渠道和用途下的联系依据", body: CrmContactBasisQuerySchema, response: CrmContactBasisSchema },
  contactPointReceipt: { ...read, path: `${base}/receipt`, purpose: "original_receipt", params: customer,
    summary: "核对本人联系方式操作的原结果", body: CrmContactPointReceiptQuerySchema, response: CrmContactPointReceiptLookupSchema }
} as const;
