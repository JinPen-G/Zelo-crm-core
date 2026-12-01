/** 显式装配的 CRM HTTP 适配；身份由宿主 Guard/ALS 提供，不注册到通用平台。 */
import { Body, Controller, Get, HttpCode, HttpException, Inject, Module, Param, Post,
  type DynamicModule, type FactoryProvider, type ModuleMetadata } from "@nestjs/common";
import type { CorePrincipal } from "@rental-os/core-contracts";
import { z } from "zod";
import { CrmError } from "./contracts";
import { CRM_HTTP, CRM_HTTP_BASE } from "./http";
import { CrmSettingsService } from "./service";
import { CrmCustomerService } from "./customer-service";
import { CrmTimelineService } from "./timeline-service";
export interface CrmPrincipalAccessor { current(): CorePrincipal }
export interface CrmHttpApplication { service: CrmSettingsService; customers: CrmCustomerService;
  timeline: Pick<CrmTimelineService<never>, "list" | "recordService" | "createFollowUp" | "receipt">; principals: CrmPrincipalAccessor }
const principalToken = Symbol("crm.principal"), applicationToken = Symbol("crm.application");
@Controller(CRM_HTTP_BASE)
export class CrmController {
  constructor(@Inject(CrmSettingsService) private readonly service: CrmSettingsService,
    @Inject(CrmCustomerService) private readonly customers: CrmCustomerService,
    @Inject(CrmTimelineService) private readonly timelineService: CrmHttpApplication["timeline"],
    @Inject(principalToken) private readonly principals: CrmPrincipalAccessor) {}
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
  private async invoke<T>(work: (principal: CorePrincipal) => Promise<T>): Promise<T> {
    try { return await work(this.principals.current()); }
    catch (error) {
      if (error instanceof z.ZodError) throw new HttpException({ code: "input_invalid", message: "输入不符合 CRM 接口要求" }, 400);
      if (error instanceof CrmError) throw new HttpException({ code: error.code, message: error.message },
        error.code === "denied" ? 403 : error.code === "not_found" ? 404 : 409);
      throw error;
    }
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
    timeline: CrmHttpApplication["timeline"]): DynamicModule {
    return { module: CrmHttpModule, controllers: [CrmController], providers: [
      { provide: CrmSettingsService, useValue: service }, { provide: principalToken, useValue: principals },
      { provide: CrmCustomerService, useValue: customers }, { provide: CrmTimelineService, useValue: timeline }
    ] };
  }
  static registerFactory(options: { imports?: ModuleMetadata["imports"] } & Pick<FactoryProvider<CrmHttpApplication>, "inject" | "useFactory">): DynamicModule {
    return { module: CrmHttpModule, imports: options.imports ?? [], controllers: [CrmController], providers: [
      { provide: applicationToken, inject: options.inject ?? [], useFactory: options.useFactory },
      { provide: CrmSettingsService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.service },
      { provide: CrmCustomerService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.customers },
      { provide: CrmTimelineService, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.timeline },
      { provide: principalToken, inject: [applicationToken], useFactory: (app: CrmHttpApplication) => app.principals }
    ] };
  }
}
