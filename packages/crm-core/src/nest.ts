/** 显式装配的 CRM HTTP 适配；身份由宿主 Guard/ALS 提供，不注册到通用平台。 */
import { Body, Controller, Get, HttpCode, HttpException, Inject, Module, Param, Post, Req, Res, SetMetadata, ServiceUnavailableException,
  type DynamicModule, type FactoryProvider, type ModuleMetadata } from "@nestjs/common";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { z } from "zod";
import { CrmError } from "./contracts";
import { CRM_HTTP, CRM_HTTP_BASE } from "./http";
import { CrmSettingsService } from "./service";
import { CrmCustomerService } from "./customer-service";
import { CrmOpportunityService } from "./opportunity-service";
import type { CrmCustomerAccessService } from "./customer-access-service";
import { CrmContactService } from "./contact-service";
import { CrmContactPointService } from "./contact-point-service";
import { CrmManualActivityService } from "./manual-activity-service";
import { CrmCustomerTaskService } from "./customer-task-service";
import { CrmCustomerHistoryService } from "./customer-history-service";
import { CrmCustomerHandoffService } from "./customer-handoff-service";
import { CrmLeadService } from "./lead-service";
import { CrmLeadContactPointService } from "./lead-contact-point-service";
import { CrmLeadConversionService } from "./lead-conversion-service";
import { CrmLeadTaskService } from "./lead-task-service";
import { CrmTimelineService } from "./timeline-service";
import type { IncomingMessage, ServerResponse } from "node:http";
import { finished } from "node:stream/promises";
import { RAW_HTTP_RESPONSE } from "@rental-os/platform-server/request-id";
import type { CrmAttachmentRuntime } from "./attachment-runtime";
export interface CrmPrincipalAccessor { current(): CorePrincipal }
export interface CrmHttpApplication { service: CrmSettingsService; customers: CrmCustomerService; contacts?: CrmContactService;
  contactPoints?: CrmContactPointService;
  attachments?: CrmAttachmentRuntime;
  customerAccess?: CrmCustomerAccessService;
  opportunities?: CrmOpportunityService;
  manualActivities?: CrmManualActivityService;
  customerTasks?: CrmCustomerTaskService;
  customerHistory?: CrmCustomerHistoryService;
  customerHandoff?: CrmCustomerHandoffService;
  leads?: CrmLeadService;
  leadContactPoints?: CrmLeadContactPointService;
  leadConversion?: CrmLeadConversionService;
  leadTasks?: CrmLeadTaskService;
  reminderInbox?: ReturnType<typeof import("./task-reminder-mysql").createMysqlCrmTaskReminderInbox>;
  timeline: Pick<CrmTimelineService<never>, "list" | "recordService" | "createFollowUp" | "receipt">; principals: CrmPrincipalAccessor }
const principalToken = Symbol("crm.principal"), applicationToken = Symbol("crm.application"), attachmentToken = Symbol("crm.attachments");
const customerAccessToken = Symbol("crm.customerAccess");
const reminderInboxToken = Symbol("crm.reminderInbox");
@Controller(CRM_HTTP_BASE)
export class CrmController {
  @Post(CRM_HTTP.publishPipeline.path) @HttpCode(200)
  publishPipeline(@Body() body: unknown) {
    return this.invoke(who => this.service.publishPipeline(who, body));
  }
  @Post(CRM_HTTP.pipelineHistory.path) @HttpCode(200)
  pipelineHistory(@Body() body: unknown) {
    return this.invoke(who => this.service.pipelineHistory(who, body));
  }
  constructor(@Inject(CrmSettingsService) private readonly service: CrmSettingsService,
    @Inject(CrmCustomerService) private readonly customers: CrmCustomerService,
    @Inject(CrmContactService) private readonly contacts: CrmContactService | null,
    @Inject(CrmTimelineService) private readonly timelineService: CrmHttpApplication["timeline"],
    @Inject(principalToken) private readonly principals: CrmPrincipalAccessor,
    @Inject(CrmContactPointService) private readonly contactPoints: CrmContactPointService | null = null,
    @Inject(attachmentToken) private readonly attachments: CrmAttachmentRuntime | null = null,
    @Inject(customerAccessToken) private readonly customerAccess: CrmCustomerAccessService | null = null,
    @Inject(CrmOpportunityService) private readonly opportunities: CrmOpportunityService | null = null,
    @Inject(CrmManualActivityService) private readonly manualActivities: CrmManualActivityService | null = null,
    @Inject(CrmCustomerTaskService) private readonly customerTasks: CrmCustomerTaskService | null = null,
    @Inject(CrmCustomerHistoryService) private readonly customerHistory: CrmCustomerHistoryService | null = null,
    @Inject(reminderInboxToken) private readonly reminderInbox: CrmHttpApplication["reminderInbox"] | null = null,
    @Inject(CrmCustomerHandoffService) private readonly customerHandoff: CrmCustomerHandoffService | null = null,
    @Inject(CrmLeadService) private readonly leads: CrmLeadService | null = null,
    @Inject(CrmLeadContactPointService) private readonly leadContactPoints: CrmLeadContactPointService | null = null,
    @Inject(CrmLeadConversionService) private readonly leadConversion: CrmLeadConversionService | null = null,
    @Inject(CrmLeadTaskService) private readonly leadTasks: CrmLeadTaskService | null = null) {}
  private leadTaskRuntime() {
    if (!this.leadTasks) throw new ServiceUnavailableException("当前宿主未装配线索待办");
    return this.leadTasks;
  }
  @Post(CRM_HTTP.leadTaskList.path) @HttpCode(200)
  leadTaskList(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.leadTaskRuntime().list(who, CRM_HTTP.leadTaskList.params.parse(params).leadId, body));
  }
  @Post(CRM_HTTP.leadTaskCreate.path) @HttpCode(200)
  leadTaskCreate(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.leadTaskRuntime().create(who, CRM_HTTP.leadTaskCreate.params.parse(params).leadId, body));
  }
  @Post(CRM_HTTP.leadTaskChange.path) @HttpCode(200)
  leadTaskChange(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => { const { leadId, taskId } = CRM_HTTP.leadTaskChange.params.parse(params);
      return this.leadTaskRuntime().change(who, leadId, taskId, CRM_HTTP.leadTaskChange.body.parse(body)); });
  }
  @Post(CRM_HTTP.leadTaskResolve.path) @HttpCode(200)
  leadTaskResolve(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => { const { leadId, taskId } = CRM_HTTP.leadTaskResolve.params.parse(params);
      return this.leadTaskRuntime().change(who, leadId, taskId, CRM_HTTP.leadTaskResolve.body.parse(body)); });
  }
  @Post(CRM_HTTP.leadTaskHistory.path) @HttpCode(200)
  leadTaskHistory(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => { const { leadId, taskId } = CRM_HTTP.leadTaskHistory.params.parse(params);
      return this.leadTaskRuntime().history(who, leadId, taskId, body); });
  }
  @Get(CRM_HTTP.leadTaskReceipt.path)
  leadTaskReceipt(@Param() params: unknown) {
    return this.invoke(who => { const { leadId, operationId } = CRM_HTTP.leadTaskReceipt.params.parse(params);
      return this.leadTaskRuntime().receipt(who, leadId, operationId); });
  }
  private conversionRuntime() {
    if (!this.leadConversion) throw new ServiceUnavailableException("当前宿主未装配线索转化"); return this.leadConversion;
  }
  @Get(CRM_HTTP.leadConversionOptions.path)
  leadConversionOptions(@Param() params: unknown) {
    return this.invoke(who => this.conversionRuntime().options(who, CRM_HTTP.leadConversionOptions.params.parse(params).leadId));
  }
  @Post(CRM_HTTP.leadConversionCustomers.path) @HttpCode(200)
  leadConversionCustomers(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.conversionRuntime().customers(who, CRM_HTTP.leadConversionCustomers.params.parse(params).leadId, body));
  }
  @Post(CRM_HTTP.leadConversionPreview.path) @HttpCode(200)
  leadConversionPreview(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.conversionRuntime().preview(who, CRM_HTTP.leadConversionPreview.params.parse(params).leadId, body));
  }
  @Post(CRM_HTTP.leadConversionCommit.path) @HttpCode(200)
  leadConversionCommit(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.conversionRuntime().commit(who, CRM_HTTP.leadConversionCommit.params.parse(params).leadId, body));
  }
  @Get(CRM_HTTP.leadConversionMapping.path)
  leadConversionMapping(@Param() params: unknown) {
    return this.invoke(who => this.conversionRuntime().mapping(who, CRM_HTTP.leadConversionMapping.params.parse(params).leadId));
  }
  @Get(CRM_HTTP.leadConversionReceipt.path)
  leadConversionReceipt(@Param() params: unknown) {
    return this.invoke(who => { const value = CRM_HTTP.leadConversionReceipt.params.parse(params);
      return this.conversionRuntime().receipt(who, value.leadId, value.operationId); });
  }
  private leadPointRuntime() {
    if (!this.leadContactPoints) throw new ServiceUnavailableException("当前宿主未装配线索联系方式"); return this.leadContactPoints;
  }
  @Post(CRM_HTTP.leadContactPointList.path) @HttpCode(200)
  leadContactPointList(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.leadPointRuntime().list(who, CRM_HTTP.leadContactPointList.params.parse(params).leadId, body));
  }
  @Post(CRM_HTTP.leadContactPointCreate.path) @HttpCode(200)
  leadContactPointCreate(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.leadPointRuntime().create(who, CRM_HTTP.leadContactPointCreate.params.parse(params).leadId, body));
  }
  @Post(CRM_HTTP.leadContactPointChange.path) @HttpCode(200)
  leadContactPointChange(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => { const scope = CRM_HTTP.leadContactPointChange.params.parse(params);
      return this.leadPointRuntime().change(who, scope.leadId, scope.pointId, body); });
  }
  @Post(CRM_HTTP.leadContactPointBasis.path) @HttpCode(200)
  leadContactPointBasis(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => { const scope = CRM_HTTP.leadContactPointBasis.params.parse(params);
      return this.leadPointRuntime().basis(who, scope.leadId, scope.pointId, body); });
  }
  @Post(CRM_HTTP.leadContactPointHistory.path) @HttpCode(200)
  leadContactPointHistory(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => { const scope = CRM_HTTP.leadContactPointHistory.params.parse(params);
      return this.leadPointRuntime().history(who, scope.leadId, scope.pointId, body); });
  }
  @Get(CRM_HTTP.leadContactPointReceipt.path)
  leadContactPointReceipt(@Param() params: unknown) {
    return this.invoke(who => { const scope = CRM_HTTP.leadContactPointReceipt.params.parse(params);
      return this.leadPointRuntime().receipt(who, scope.leadId, scope.operationId); });
  }
  private leadRuntime() {
    if (!this.leads) throw new ServiceUnavailableException("当前宿主未装配线索");
    return this.leads;
  }
  @Get(CRM_HTTP.leadOptions.path)
  leadOptions() { return this.invoke(who => this.leadRuntime().options(who)); }
  @Post(CRM_HTTP.leadList.path) @HttpCode(200)
  leadList(@Body() body: unknown) { return this.invoke(who => this.leadRuntime().list(who, body)); }
  @Post(CRM_HTTP.leadPool.path) @HttpCode(200)
  leadPool(@Body() body: unknown) { return this.invoke(who => this.leadRuntime().pool(who, body)); }
  @Get(CRM_HTTP.leadRead.path)
  leadRead(@Param() params: unknown) {
    return this.invoke(who => this.leadRuntime().read(who, CRM_HTTP.leadRead.params.parse(params).leadId));
  }
  @Post(CRM_HTTP.leadHistory.path) @HttpCode(200)
  leadHistory(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.leadRuntime().history(who, CRM_HTTP.leadHistory.params.parse(params).leadId, body));
  }
  @Post(CRM_HTTP.leadCreate.path) @HttpCode(200)
  leadCreate(@Body() body: unknown) { return this.invoke(who => this.leadRuntime().create(who, body)); }
  @Post(CRM_HTTP.leadUpdate.path) @HttpCode(200)
  leadUpdate(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.leadRuntime().update(who, CRM_HTTP.leadUpdate.params.parse(params).leadId, body));
  }
  @Post(CRM_HTTP.leadFollow.path) @HttpCode(200)
  leadFollow(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.leadRuntime().follow(who, CRM_HTTP.leadFollow.params.parse(params).leadId, body));
  }
  @Post(CRM_HTTP.leadInvalidate.path) @HttpCode(200)
  leadInvalidate(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.leadRuntime().invalidate(who, CRM_HTTP.leadInvalidate.params.parse(params).leadId, body));
  }
  @Post(CRM_HTTP.leadRestore.path) @HttpCode(200)
  leadRestore(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.leadRuntime().restore(who, CRM_HTTP.leadRestore.params.parse(params).leadId, body));
  }
  @Post(CRM_HTTP.leadAssign.path) @HttpCode(200)
  leadAssign(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.leadRuntime().assign(who, CRM_HTTP.leadAssign.params.parse(params).leadId, body));
  }
  @Post(CRM_HTTP.leadReturnPool.path) @HttpCode(200)
  leadReturnPool(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.leadRuntime().returnPool(who, CRM_HTTP.leadReturnPool.params.parse(params).leadId, body));
  }
  @Post(CRM_HTTP.leadClaim.path) @HttpCode(200)
  leadClaim(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.leadRuntime().claim(who, CRM_HTTP.leadClaim.params.parse(params).leadId, body));
  }
  @Post(CRM_HTTP.leadCandidates.path) @HttpCode(200)
  leadCandidates(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.leadRuntime().candidates(who, CRM_HTTP.leadCandidates.params.parse(params).leadId, body));
  }
  @Get(CRM_HTTP.leadReceipt.path)
  leadReceipt(@Param() params: unknown) {
    return this.invoke(who => this.leadRuntime().receipt(who, CRM_HTTP.leadReceipt.params.parse(params).operationId));
  }
  private handoffRuntime() {
    if (!this.customerHandoff) throw new ServiceUnavailableException("当前宿主未装配客户交接");
    return this.customerHandoff;
  }
  @Get(CRM_HTTP.customerHandoffScope.path)
  customerHandoffScope(@Param() params: unknown) {
    return this.invoke(who => this.handoffRuntime().scope(who, CRM_HTTP.customerHandoffScope.params.parse(params).customerId));
  }
  @Post(CRM_HTTP.customerHandoffCandidates.path) @HttpCode(200)
  customerHandoffCandidates(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.handoffRuntime().candidates(who, CRM_HTTP.customerHandoffCandidates.params.parse(params).customerId, body));
  }
  @Post(CRM_HTTP.customerHandoffPreview.path) @HttpCode(200)
  customerHandoffPreview(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.handoffRuntime().preview(who, CRM_HTTP.customerHandoffPreview.params.parse(params).customerId, body));
  }
  @Post(CRM_HTTP.customerHandoffCommit.path) @HttpCode(200)
  customerHandoffCommit(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.handoffRuntime().commit(who, CRM_HTTP.customerHandoffCommit.params.parse(params).customerId, body));
  }
  @Get(CRM_HTTP.customerHandoffReceipt.path)
  customerHandoffReceipt(@Param() params: unknown) {
    return this.invoke(who => {
      const { customerId, operationId } = CRM_HTTP.customerHandoffReceipt.params.parse(params);
      return this.handoffRuntime().receipt(who, customerId, operationId);
    });
  }
  @Post(CRM_HTTP.taskReminderList.path) @HttpCode(200)
  taskReminderList(@Body() body: unknown) {
    return this.invoke(who => {
      if (!this.reminderInbox) throw new ServiceUnavailableException("当前宿主未装配提醒列表");
      return this.reminderInbox.list(who, body);
    });
  }
  @Get(CRM_HTTP.taskScheduleContext.path)
  taskScheduleContext() {
    return this.invoke(who => {
      if (!this.reminderInbox) throw new ServiceUnavailableException("当前宿主未装配待办排期");
      return this.reminderInbox.scheduleContext(who);
    });
  }
  @Post(CRM_HTTP.taskReminderRead.path) @HttpCode(200)
  taskReminderRead(@Param() params: unknown) {
    return this.invoke(who => {
      if (!this.reminderInbox) throw new ServiceUnavailableException("当前宿主未装配提醒列表");
      return this.reminderInbox.markRead(who, CRM_HTTP.taskReminderRead.params.parse(params).reminderId);
    });
  }
  @Post(CRM_HTTP.customerHistory.path) @HttpCode(200)
  customerHistoryRead(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      if (!this.customerHistory) throw new ServiceUnavailableException("当前宿主未装配客户时间线");
      return this.customerHistory.list(who, CRM_HTTP.customerHistory.params.parse(params).customerId, body);
    });
  }
  private customerTaskRuntime() {
    if (!this.customerTasks) throw new ServiceUnavailableException("当前宿主未装配客户待办");
    return this.customerTasks;
  }
  @Post(CRM_HTTP.customerTaskList.path) @HttpCode(200)
  customerTaskList(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.customerTaskRuntime().list(who, CRM_HTTP.customerTaskList.params.parse(params).customerId, body));
  }
  @Post(CRM_HTTP.customerTaskCreate.path) @HttpCode(200)
  customerTaskCreate(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.customerTaskRuntime().create(who, CRM_HTTP.customerTaskCreate.params.parse(params).customerId, body));
  }
  @Post(CRM_HTTP.customerTaskChange.path) @HttpCode(200)
  customerTaskChange(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, taskId } = CRM_HTTP.customerTaskChange.params.parse(params);
      return this.customerTaskRuntime().change(who, customerId, taskId, CRM_HTTP.customerTaskChange.body.parse(body));
    });
  }
  @Post(CRM_HTTP.customerTaskResolve.path) @HttpCode(200)
  customerTaskResolve(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, taskId } = CRM_HTTP.customerTaskResolve.params.parse(params);
      return this.customerTaskRuntime().change(who, customerId, taskId, CRM_HTTP.customerTaskResolve.body.parse(body));
    });
  }
  @Post(CRM_HTTP.customerTaskHistory.path) @HttpCode(200)
  customerTaskHistory(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, taskId } = CRM_HTTP.customerTaskHistory.params.parse(params);
      return this.customerTaskRuntime().history(who, customerId, taskId, body);
    });
  }
  @Get(CRM_HTTP.customerTaskReceipt.path)
  customerTaskReceipt(@Param() params: unknown) {
    return this.invoke(who => {
      const { customerId, operationId } = CRM_HTTP.customerTaskReceipt.params.parse(params);
      return this.customerTaskRuntime().receipt(who, customerId, operationId);
    });
  }
  private opportunityRuntime() {
    if (!this.opportunities) throw new ServiceUnavailableException("当前宿主未装配商机");
    return this.opportunities;
  }
  @Post(CRM_HTTP.opportunityBoard.path) @HttpCode(200)
  opportunityBoard(@Body() body: unknown) {
    return this.invoke(who => this.opportunityRuntime().board(who, body));
  }
  @Get(CRM_HTTP.opportunityOptions.path)
  opportunityOptions(@Param() params: unknown) {
    return this.invoke(who => this.opportunityRuntime().options(who, CRM_HTTP.opportunityOptions.params.parse(params).customerId));
  }
  @Post(CRM_HTTP.opportunityList.path) @HttpCode(200)
  opportunityList(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.opportunityRuntime().list(who, CRM_HTTP.opportunityList.params.parse(params).customerId, body));
  }
  @Get(CRM_HTTP.opportunityDetail.path)
  opportunityDetail(@Param() params: unknown) {
    return this.invoke(who => {
      const { customerId, opportunityId } = CRM_HTTP.opportunityDetail.params.parse(params);
      return this.opportunityRuntime().detail(who, customerId, opportunityId);
    });
  }
  @Post(CRM_HTTP.opportunityTimeline.path) @HttpCode(200)
  opportunityTimeline(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, opportunityId } = CRM_HTTP.opportunityTimeline.params.parse(params);
      return this.opportunityRuntime().timeline(who, customerId, opportunityId, body);
    });
  }
  @Post(CRM_HTTP.opportunityCreate.path) @HttpCode(200)
  opportunityCreate(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.opportunityRuntime().create(who, CRM_HTTP.opportunityCreate.params.parse(params).customerId, body));
  }
  @Post(CRM_HTTP.opportunityUpdate.path) @HttpCode(200)
  opportunityUpdate(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, opportunityId } = CRM_HTTP.opportunityUpdate.params.parse(params);
      return this.opportunityRuntime().update(who, customerId, opportunityId, body);
    });
  }
  @Post(CRM_HTTP.opportunityMove.path) @HttpCode(200)
  opportunityMove(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, opportunityId } = CRM_HTTP.opportunityMove.params.parse(params);
      return this.opportunityRuntime().move(who, customerId, opportunityId, body);
    });
  }
  @Get(CRM_HTTP.opportunityReceipt.path)
  opportunityReceipt(@Param() params: unknown) {
    return this.invoke(who => {
      const { customerId, operationId } = CRM_HTTP.opportunityReceipt.params.parse(params);
      return this.opportunityRuntime().receipt(who, customerId, operationId);
    });
  }
  @Get(CRM_HTTP.opportunityStakeholders.path)
  opportunityStakeholders(@Param() params: unknown) {
    return this.invoke(who => {
      const { customerId, opportunityId } = CRM_HTTP.opportunityStakeholders.params.parse(params);
      return this.opportunityRuntime().stakeholders(who, customerId, opportunityId);
    });
  }
  @Post(CRM_HTTP.opportunityStakeholderChange.path) @HttpCode(200)
  opportunityStakeholderChange(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, opportunityId } = CRM_HTTP.opportunityStakeholderChange.params.parse(params);
      return this.opportunityRuntime().changeStakeholder(who, customerId, opportunityId, body);
    });
  }
  @Post(CRM_HTTP.opportunityMigrationPreview.path) @HttpCode(200)
  opportunityMigrationPreview(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, opportunityId } = CRM_HTTP.opportunityMigrationPreview.params.parse(params);
      return this.opportunityRuntime().previewMigration(who, customerId, opportunityId, body);
    });
  }
  @Post(CRM_HTTP.opportunityMigrate.path) @HttpCode(200)
  opportunityMigrate(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, opportunityId } = CRM_HTTP.opportunityMigrate.params.parse(params);
      return this.opportunityRuntime().migrate(who, customerId, opportunityId, body);
    });
  }
  @Post(CRM_HTTP.opportunityTasks.path) @HttpCode(200)
  opportunityTasks(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, opportunityId } = CRM_HTTP.opportunityTasks.params.parse(params);
      return this.opportunityRuntime().tasks(who, customerId, opportunityId, body);
    });
  }
  @Get(CRM_HTTP.opportunityPendingTasks.path)
  opportunityPendingTasks(@Param() params: unknown) {
    return this.invoke(who => {
      const { customerId, opportunityId } = CRM_HTTP.opportunityPendingTasks.params.parse(params);
      return this.opportunityRuntime().pendingTasks(who, customerId, opportunityId);
    });
  }
  @Post(CRM_HTTP.opportunityTaskCreate.path) @HttpCode(200)
  opportunityTaskCreate(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, opportunityId } = CRM_HTTP.opportunityTaskCreate.params.parse(params);
      return this.opportunityRuntime().createTask(who, customerId, opportunityId, body);
    });
  }
  @Post(CRM_HTTP.opportunityTaskChange.path) @HttpCode(200)
  opportunityTaskChange(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, opportunityId, taskId } = CRM_HTTP.opportunityTaskChange.params.parse(params);
      return this.opportunityRuntime().changeTask(who, customerId, opportunityId, taskId, body);
    });
  }
  @Post(CRM_HTTP.opportunityClose.path) @HttpCode(200)
  opportunityClose(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, opportunityId } = CRM_HTTP.opportunityClose.params.parse(params);
      return this.opportunityRuntime().close(who, customerId, opportunityId, body);
    });
  }
  @Post(CRM_HTTP.opportunityReopen.path) @HttpCode(200)
  opportunityReopen(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, opportunityId } = CRM_HTTP.opportunityReopen.params.parse(params);
      return this.opportunityRuntime().reopen(who, customerId, opportunityId, body);
    });
  }
  @Post(CRM_HTTP.opportunityCloseHistory.path) @HttpCode(200)
  opportunityCloseHistory(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, opportunityId } = CRM_HTTP.opportunityCloseHistory.params.parse(params);
      return this.opportunityRuntime().closeHistory(who, customerId, opportunityId, body);
    });
  }
  private accessRuntime() {
    if (!this.customerAccess) throw new ServiceUnavailableException("当前宿主未装配客户授权");
    return this.customerAccess;
  }
  @Post(CRM_HTTP.customerShareCandidates.path) @HttpCode(200)
  customerShareCandidates(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.accessRuntime().candidates(who, CRM_HTTP.customerShareCandidates.params.parse(params).customerId, body));
  }
  @Post(CRM_HTTP.customerShareList.path) @HttpCode(200)
  customerShareList(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.accessRuntime().list(who, CRM_HTTP.customerShareList.params.parse(params).customerId, body));
  }
  @Post(CRM_HTTP.customerShareSet.path) @HttpCode(200)
  customerShareSet(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.accessRuntime().set(who, CRM_HTTP.customerShareSet.params.parse(params).customerId, body));
  }
  @Get(CRM_HTTP.customerShareReceipt.path)
  customerShareReceipt(@Param() params: unknown) {
    return this.invoke(who => {
      const { customerId, operationId } = CRM_HTTP.customerShareReceipt.params.parse(params);
      return this.accessRuntime().receipt(who, customerId, operationId);
    });
  }
  @Get(CRM_HTTP.settings.path)
  settings() { return this.invoke(who => this.service.read(who)); }
  @Post(CRM_HTTP.updateSettings.path) @HttpCode(200)
  update(@Body() body: unknown) { return this.invoke(who => this.service.update(who, body)); }
  @Get(CRM_HTTP.receipt.path)
  receipt(@Param() params: unknown) {
    return this.invoke(who => this.service.receipt(who, CRM_HTTP.receipt.params.parse(params).operationId));
  }
  @Post(CRM_HTTP.customerList.path) @HttpCode(200)
  customerList(@Body() body: unknown) { return this.invoke(who => this.customers.list(who, body)); }
  @Get(CRM_HTTP.customerOptions.path)
  customerOptions() { return this.invoke(who => this.customers.options(who)); }
  @Get(CRM_HTTP.customerRead.path)
  customerRead(@Param() params: unknown) {
    return this.invoke(who => this.customers.read(who, CRM_HTTP.customerRead.params.parse(params).customerId));
  }
  @Post(CRM_HTTP.customerCreate.path) @HttpCode(200)
  customerCreate(@Body() body: unknown) { return this.invoke(who => this.customers.create(who, body)); }
  @Post(CRM_HTTP.customerUpdate.path) @HttpCode(200)
  customerUpdate(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.customers.update(who, CRM_HTTP.customerUpdate.params.parse(params).customerId, body));
  }
  @Get(CRM_HTTP.customerReceipt.path)
  customerReceipt(@Param() params: unknown) {
    return this.invoke(who => this.customers.receipt(who, CRM_HTTP.customerReceipt.params.parse(params).operationId));
  }
  @Post(CRM_HTTP.contactList.path) @HttpCode(200)
  contactList(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.requireContacts().list(who, CRM_HTTP.contactList.params.parse(params).customerId, body));
  }
  @Post(CRM_HTTP.contactCreate.path) @HttpCode(200)
  contactCreate(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.requireContacts().create(who, CRM_HTTP.contactCreate.params.parse(params).customerId, body));
  }
  @Post(CRM_HTTP.contactUpdate.path) @HttpCode(200)
  contactUpdate(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, contactId } = CRM_HTTP.contactUpdate.params.parse(params);
      return this.requireContacts().update(who, customerId, contactId, body);
    });
  }
  @Get(CRM_HTTP.contactReceipt.path)
  contactReceipt(@Param() params: unknown) {
    return this.invoke(who => this.requireContacts().receipt(who, CRM_HTTP.contactReceipt.params.parse(params).operationId));
  }
  private requireContacts() {
    if (!this.contacts) throw new CrmError("state_conflict", "当前宿主尚未装配联系人服务");
    return this.contacts;
  }
  @Post(CRM_HTTP.contactPointList.path) @HttpCode(200)
  contactPointList(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.requireContactPoints().list(who, CRM_HTTP.contactPointList.params.parse(params).customerId, body));
  }
  @Post(CRM_HTTP.contactPointCreate.path) @HttpCode(200)
  contactPointCreate(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.requireContactPoints().create(who, CRM_HTTP.contactPointCreate.params.parse(params).customerId, body));
  }
  @Post(CRM_HTTP.contactPointChange.path) @HttpCode(200)
  contactPointChange(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, pointId } = CRM_HTTP.contactPointChange.params.parse(params);
      return this.requireContactPoints().change(who, customerId, pointId, body);
    });
  }
  @Post(CRM_HTTP.contactPointBasis.path) @HttpCode(200)
  contactPointBasis(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { customerId, pointId } = CRM_HTTP.contactPointBasis.params.parse(params);
      return this.requireContactPoints().basis(who, customerId, pointId, body);
    });
  }
  @Post(CRM_HTTP.contactPointReceipt.path) @HttpCode(200)
  contactPointReceipt(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.requireContactPoints().receipt(who, CRM_HTTP.contactPointReceipt.params.parse(params).customerId, body));
  }
  private requireContactPoints() {
    if (!this.contactPoints) throw new CrmError("state_conflict", "当前宿主尚未装配联系方式服务");
    return this.contactPoints;
  }
  private fileRuntime() {
    if (!this.attachments) throw new ServiceUnavailableException("当前宿主尚未装配 CRM 附件");
    return this.attachments;
  }
  @Post(CRM_HTTP.attachmentList.path) @HttpCode(200)
  listAttachments(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.fileRuntime().list(who, CRM_HTTP.attachmentList.params.parse(params), body));
  }
  @Post(CRM_HTTP.attachmentBegin.path) @HttpCode(200)
  beginAttachment(@Param() params: unknown, @Body() body: unknown, @Res({ passthrough: true }) response: ServerResponse) {
    response.setHeader("Cache-Control", "private, no-store");
    return this.invoke(who => this.fileRuntime().begin(who, CRM_HTTP.attachmentBegin.params.parse(params), body));
  }
  @Get(CRM_HTTP.attachmentReceipt.path)
  attachmentReceipt(@Param() params: unknown, @Res({ passthrough: true }) response: ServerResponse) {
    response.setHeader("Cache-Control", "private, no-store");
    return this.invoke(who => {
      const { sessionId, ...scope } = CRM_HTTP.attachmentReceipt.params.parse(params);
      return this.fileRuntime().receipt(who, scope, sessionId);
    });
  }
  @Post(CRM_HTTP.attachmentOperation.path) @HttpCode(200)
  attachmentOperation(@Param() params: unknown, @Body() body: unknown, @Res({ passthrough: true }) response: ServerResponse) {
    response.setHeader("Cache-Control", "private, no-store");
    return this.invoke(who => this.fileRuntime().receiptByOperation(who, CRM_HTTP.attachmentOperation.params.parse(params), body));
  }
  @Post(CRM_HTTP.attachmentComplete.path) @HttpCode(200)
  completeAttachment(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { sessionId, ...scope } = CRM_HTTP.attachmentComplete.params.parse(params);
      return this.fileRuntime().complete(who, scope, sessionId, body);
    });
  }
  @Get(CRM_HTTP.opportunityEvidenceList.path)
  opportunityEvidenceList(@Param() params: unknown, @Res({ passthrough: true }) response: ServerResponse) {
    response.setHeader("Cache-Control", "private, no-store");
    return this.invoke(who => this.fileRuntime().closeEvidence(who, CRM_HTTP.opportunityEvidenceList.params.parse(params)));
  }
  @Post(CRM_HTTP.opportunityEvidenceContent.path) @HttpCode(200)
  opportunityEvidenceContent(@Param() params: unknown, @Req() request: IncomingMessage, @Res({ passthrough: true }) response: ServerResponse) {
    response.setHeader("Cache-Control", "private, no-store");
    return this.invoke(async who => {
      this.requireWholeAttachment(request);
      const { fileId, ...target } = CRM_HTTP.opportunityEvidenceContent.params.parse(params);
      let content: z.infer<typeof CRM_HTTP.opportunityEvidenceContent.response> | undefined;
      await this.fileRuntime().downloadEvidence(who, target, fileId, async (bytes, display) => {
        content = CRM_HTTP.opportunityEvidenceContent.response.parse({ ...display, base64: bytes.toString("base64") });
      });
      if (!content) throw new ServiceUnavailableException("当前附件内容不可用");
      return content;
    });
  }
  @Post(CRM_HTTP.opportunityEvidenceDownload.path) @SetMetadata(RAW_HTTP_RESPONSE, true) @HttpCode(200)
  opportunityEvidenceDownload(@Param() params: unknown, @Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return this.invoke(who => {
      this.requireWholeAttachment(request);
      const { fileId, ...target } = CRM_HTTP.opportunityEvidenceDownload.params.parse(params);
      return this.fileRuntime().downloadEvidence(who, target, fileId, (bytes, display) => this.sendAttachment(response, bytes, display.fileName));
    });
  }
  @Post(CRM_HTTP.attachmentDownload.path) @SetMetadata(RAW_HTTP_RESPONSE, true) @HttpCode(200)
  downloadAttachment(@Param() params: unknown, @Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return this.invoke(who => {
      this.requireWholeAttachment(request);
      const { fileId, ...scope } = CRM_HTTP.attachmentDownload.params.parse(params);
      return this.fileRuntime().download(who, scope, fileId, (bytes, display) => this.sendAttachment(response, bytes, display.fileName));
    });
  }
  @Post(CRM_HTTP.activityAttachmentHistory.path) @HttpCode(200)
  activityAttachmentHistory(@Param() params: unknown, @Body() body: unknown, @Res({ passthrough: true }) response: ServerResponse) {
    response.setHeader("Cache-Control", "private, no-store");
    return this.invoke(who => this.fileRuntime().activityHistory(who, CRM_HTTP.activityAttachmentHistory.params.parse(params).activityId, body));
  }
  @Post(CRM_HTTP.activityAttachmentHistoryContent.path) @HttpCode(200)
  activityAttachmentHistoryContent(@Param() params: unknown, @Req() request: IncomingMessage, @Res({ passthrough: true }) response: ServerResponse) {
    response.setHeader("Cache-Control", "private, no-store");
    return this.invoke(async who => {
      this.requireWholeAttachment(request);
      const { activityId, fileId } = CRM_HTTP.activityAttachmentHistoryContent.params.parse(params);
      return this.readAttachmentContent(deliver => this.fileRuntime().downloadActivityHistory(who, activityId, fileId, deliver));
    });
  }
  @Post(CRM_HTTP.attachmentContent.path) @HttpCode(200)
  attachmentContent(@Param() params: unknown, @Req() request: IncomingMessage, @Res({ passthrough: true }) response: ServerResponse) {
    response.setHeader("Cache-Control", "private, no-store");
    return this.invoke(async who => {
      this.requireWholeAttachment(request);
      const { fileId, ...scope } = CRM_HTTP.attachmentContent.params.parse(params);
      return this.readAttachmentContent(deliver => this.fileRuntime().download(who, scope, fileId, deliver));
    });
  }
  private async readAttachmentContent(read: (deliver: Parameters<CrmAttachmentRuntime["download"]>[3]) => Promise<void>) {
    let content: z.infer<typeof CRM_HTTP.attachmentContent.response> | undefined;
    await read(async (bytes, display) => {
      content = CRM_HTTP.attachmentContent.response.parse({ ...display, base64: bytes.toString("base64") });
    });
    if (!content) throw new ServiceUnavailableException("当前附件内容不可用");
    return content;
  }
  private requireWholeAttachment(request: IncomingMessage) {
    if (request.headers.range !== undefined) throw new HttpException("附件仅支持完整下载", 416);
  }
  private async sendAttachment(response: ServerResponse, bytes: Buffer, fileName: string) {
    if (response.destroyed) return;
    const name = Buffer.from(fileName, "utf8").toString("utf8");
    const encoded = encodeURIComponent(name).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Content-Type", "application/octet-stream");
    response.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encoded}`);
    response.setHeader("Content-Length", bytes.length);
    const deadline = setTimeout(() => response.destroy(), 30_000);
    try {
      const sent = finished(response, { cleanup: true });
      response.end(bytes);
      try { await sent; } catch (error) { if (!response.destroyed) throw error; }
    } finally { clearTimeout(deadline); }
  }
  @Post(CRM_HTTP.attachmentDetach.path) @HttpCode(200)
  detachAttachment(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { fileId, ...scope } = CRM_HTTP.attachmentDetach.params.parse(params);
      return this.fileRuntime().detach(who, scope, fileId, body);
    });
  }
  private async invoke<T>(work: (principal: CorePrincipal) => Promise<T>): Promise<T> {
    try { return await work(this.principals.current()); }
    catch (error) {
      if (error instanceof z.ZodError) throw new HttpException({ code: "input_invalid", message: "输入不符合 CRM 接口要求" }, 400);
      if (error instanceof CrmError) throw new HttpException({ code: error.code, message: error.message },
        error.code === "denied" ? 403 : error.code === "not_found" ? 404 : 409);
      throw error;
    }
  }
  private activityRuntime() {
    if (!this.manualActivities) throw new ServiceUnavailableException("当前宿主未装配销售活动");
    return this.manualActivities;
  }
  @Post(CRM_HTTP.manualActivityList.path) @HttpCode(200)
  manualActivityList(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.activityRuntime().list(who, CRM_HTTP.manualActivityList.params.parse(params), body));
  }
  @Post(CRM_HTTP.manualActivityCreate.path) @HttpCode(200)
  manualActivityCreate(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => this.activityRuntime().create(who, CRM_HTTP.manualActivityCreate.params.parse(params), body));
  }
  @Post(CRM_HTTP.manualActivityChange.path) @HttpCode(200)
  manualActivityChange(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { activityId, ...scope } = CRM_HTTP.manualActivityChange.params.parse(params);
      return this.activityRuntime().change(who, scope, activityId, body);
    });
  }
  @Post(CRM_HTTP.manualActivityHistory.path) @HttpCode(200)
  manualActivityHistory(@Param() params: unknown, @Body() body: unknown) {
    return this.invoke(who => {
      const { activityId, ...scope } = CRM_HTTP.manualActivityHistory.params.parse(params);
      return this.activityRuntime().history(who, scope, activityId, body);
    });
  }
  @Get(CRM_HTTP.manualActivityReceipt.path)
  manualActivityReceipt(@Param() params: unknown) {
    return this.invoke(who => {
      const { operationId, ...scope } = CRM_HTTP.manualActivityReceipt.params.parse(params);
      return this.activityRuntime().receipt(who, scope, operationId);
    });
  }
  @Post(CRM_HTTP.timeline.path) @HttpCode(200)
  timeline(@Body() body: unknown) { return this.invoke(who => this.timelineService.list(who, body)); }
  @Post(CRM_HTTP.recordService.path) @HttpCode(200)
  recordService(@Body() body: unknown) { return this.invoke(who => this.timelineService.recordService(who, body)); }
  @Post(CRM_HTTP.createFollowUp.path) @HttpCode(200)
  followUp(@Body() body: unknown) { return this.invoke(who => this.timelineService.createFollowUp(who, body)); }
  @Get(CRM_HTTP.timelineReceipt.path)
  timelineReceipt(@Param() params: unknown) {
    return this.invoke(who => this.timelineService.receipt(who, CRM_HTTP.timelineReceipt.params.parse(params).operationId));
  }
}
@Module({})
export class CrmHttpModule {
  static register(service: CrmSettingsService, principals: CrmPrincipalAccessor, customers: CrmCustomerService,
    timeline: CrmHttpApplication["timeline"], contacts?: CrmContactService, contactPoints?: CrmContactPointService, attachments?: CrmAttachmentRuntime,
    customerAccess?: CrmCustomerAccessService, opportunities?: CrmOpportunityService, manualActivities?: CrmManualActivityService,
    customerTasks?: CrmCustomerTaskService, customerHistory?: CrmCustomerHistoryService, reminderInbox?: CrmHttpApplication["reminderInbox"],
    customerHandoff?: CrmCustomerHandoffService, leads?: CrmLeadService, leadContactPoints?: CrmLeadContactPointService,
    leadConversion?: CrmLeadConversionService, leadTasks?: CrmLeadTaskService): DynamicModule {
    return { module: CrmHttpModule, controllers: [CrmController], providers: [
      { provide: CrmSettingsService, useValue: service }, { provide: principalToken, useValue: principals },
      { provide: CrmCustomerService, useValue: customers }, { provide: CrmTimelineService, useValue: timeline },
      { provide: CrmContactService, useValue: contacts ?? null },
      { provide: CrmContactPointService, useValue: contactPoints ?? null }, { provide: attachmentToken, useValue: attachments ?? null },
      { provide: customerAccessToken, useValue: customerAccess ?? null },
      { provide: CrmOpportunityService, useValue: opportunities ?? null },
      { provide: CrmManualActivityService, useValue: manualActivities ?? null },
      { provide: CrmCustomerTaskService, useValue: customerTasks ?? null },
      { provide: CrmCustomerHistoryService, useValue: customerHistory ?? null }, { provide: reminderInboxToken, useValue: reminderInbox ?? null },
      { provide: CrmCustomerHandoffService, useValue: customerHandoff ?? null }, { provide: CrmLeadService, useValue: leads ?? null },
      { provide: CrmLeadContactPointService, useValue: leadContactPoints ?? null },
      { provide: CrmLeadConversionService, useValue: leadConversion ?? null }, { provide: CrmLeadTaskService, useValue: leadTasks ?? null }
    ] };
  }
  static registerFactory(options: { imports?: ModuleMetadata["imports"] } & Pick<FactoryProvider<CrmHttpApplication>, "inject" | "useFactory">): DynamicModule {
    return { module: CrmHttpModule, imports: options.imports ?? [], controllers: [CrmController], providers: [
      { provide: applicationToken, inject: options.inject ?? [], useFactory: options.useFactory },
      { provide: CrmSettingsService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.service },
      { provide: CrmCustomerService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.customers },
      { provide: CrmContactService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.contacts ?? null },
      { provide: CrmContactPointService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.contactPoints ?? null },
      { provide: attachmentToken, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.attachments ?? null },
      { provide: customerAccessToken, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.customerAccess ?? null },
      { provide: CrmOpportunityService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.opportunities ?? null },
      { provide: CrmManualActivityService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.manualActivities ?? null },
      { provide: CrmCustomerTaskService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.customerTasks ?? null },
      { provide: CrmCustomerHistoryService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.customerHistory ?? null },
      { provide: CrmCustomerHandoffService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.customerHandoff ?? null },
      { provide: CrmLeadService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.leads ?? null },
      { provide: CrmLeadContactPointService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.leadContactPoints ?? null },
      { provide: CrmLeadConversionService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.leadConversion ?? null },
      { provide: CrmLeadTaskService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.leadTasks ?? null },
      { provide: reminderInboxToken, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.reminderInbox ?? null },
      { provide: CrmTimelineService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.timeline },
      { provide: principalToken, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.principals }
    ] };
  }
}
