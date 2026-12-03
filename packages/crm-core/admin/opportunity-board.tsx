/** 商机看板只读开放商机。放下卡片时进入已注册的同一阶段命令页。 */
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { DndContext, KeyboardSensor, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { resolveCorePageLocation, type CorePageLocation } from "@rental-os/core-contracts";
import { Alert, Button, CorePage, QueryState, Select, Table, useCorePageHost, useCoreRequest } from "@rental-os/platform-admin/core";
import { Segmented } from "@rental-os/platform-admin/ui";
import { useAdminSession } from "@rental-os/platform-admin/runtime";
import { CRM_CORE_ID } from "@rental-os/crm-core/contracts";
import { CrmOpportunityBoardSchema } from "@rental-os/crm-core/opportunity-contracts";
import type { z } from "zod";
import "./opportunity-board.css";

type BoardRow = z.infer<typeof CrmOpportunityBoardSchema>["rows"][number];
type View = "board" | "list";

function BoardColumn({ stageId, title, count, children }: { stageId: string; title: string; count: number; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: stageId });
  return <section ref={setNodeRef} className="crm-sales-lane" data-over={isOver || undefined} aria-label={title}>
    <h3>{title} <small>{count}</small></h3>
    {children}
  </section>;
}

function BoardCard({ row, canMove, open }: { row: BoardRow; canMove: boolean; open(): void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, isDragging } =
    useDraggable({ id: row.opportunity.id, disabled: !canMove });
  const { expectedCloseDate, expectedAmount, probability, title } = row.opportunity;
  return <article ref={setNodeRef} className="crm-sales-card" data-dragging={isDragging || undefined}
    style={transform ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` } : undefined}>
    <Button type="link" onClick={open}>{title}</Button>
    <div>{row.customerName}</div>
    {expectedCloseDate && <small>预计成交 {expectedCloseDate}</small>}
    {expectedAmount && <small>{expectedAmount.value} {expectedAmount.currency}{probability && ` · ${probability.value}%`}</small>}
    {!expectedAmount && probability && <small>预计概率 {probability.value}%</small>}
    {canMove && <Button ref={setActivatorNodeRef} className="crm-sales-drag" {...attributes} {...listeners}
      aria-label={`拖动 ${title} 调整阶段`}>拖动</Button>}
  </article>;
}

export function CrmOpportunityBoardPage() {
  const { user } = useAdminSession();
  const host = useCorePageHost(), { request, queryKey } = useCoreRequest();
  const [view, setView] = useState<View>("board");
  const [version, setVersion] = useState<number>(), [after, setAfter] = useState<string>();
  const [versionsBefore, setVersionsBefore] = useState<number>(), [message, setMessage] = useState<string>();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));
  const query = useQuery({ queryKey: [...queryKey, "opportunity-board", version, after, versionsBefore], retry: false,
    queryFn: async ({ signal }) => {
      const result = CrmOpportunityBoardSchema.parse(await request("/opportunity-board/query", {
        method: "post", data: { pipelineVersion: version, after, versionsBefore }, signal
      }));
      if (!user || result.pipeline.version !== (version ?? result.currentVersion)
        || result.rows.some(row => row.opportunity.ownerId !== user.id || row.opportunity.status !== "open"
          || row.opportunity.pipelineVersion !== result.pipeline.version))
        throw Error("Wrong opportunity board scope");
      return result;
    } });
  const data = query.data;
  const canMove = !query.isFetching && !query.isError && host.canAccess(CRM_CORE_ID, [{ resource: "opportunity", action: "update" }]);
  const open = (row: BoardRow, stageId?: string) => {
    const { customerId, id: opportunityId, revision } = row.opportunity;
    const route: CorePageLocation = stageId
      ? { coreId: CRM_CORE_ID, pageId: "customer-opportunity-move", params: { customerId, opportunityId, stageId, revision: String(revision) } }
      : { coreId: CRM_CORE_ID, pageId: "customer-opportunity", params: { customerId, opportunityId } };
    host.navigate(resolveCorePageLocation(host.pages, route));
  };
  const dropped = ({ active, over }: DragEndEvent) => {
    if (!canMove || !data || !over) return;
    const row = data.rows.find(item => item.opportunity.id === active.id);
    const next = data.pipeline.stages.findIndex(stage => stage.id === over.id);
    if (!row || next < 0) return;
    const from = data.pipeline.stages.findIndex(stage => stage.id === row.opportunity.stageId);
    if (from === next) return;
    if (!data.canRedirect && next !== from + 1) { setMessage("回退或跨阶段跳转需要专门权限。"); return; }
    setMessage(undefined);
    open(row, data.pipeline.stages[next].id);
  };
  return <CorePage actions={[{ id: "choose-customer", kind: "navigate", label: "选择客户新建商机",
    permissions: [{ resource: "opportunity", action: "create" }], to: { coreId: CRM_CORE_ID, pageId: "customers" } }]}>
    {message && <Alert type="warning" title={message} />}
    {query.isError && version !== undefined && <Button onClick={() => { setVersion(undefined); setAfter(undefined); }}>
      返回当前流程</Button>}
    <QueryState loading={query.isPending} error={query.error} onRetry={async () => { await query.refetch(); }}>
      {data && <>
        <div className="crm-sales-toolbar">
          <Segmented<View> aria-label="商机视图" value={view} onChange={setView}
            options={[{ value: "board", label: "阶段看板" }, { value: "list", label: "列表" }]} />
          <Select<number> aria-label="销售流程版本" value={data.pipeline.version}
            options={[...new Set([data.currentVersion, data.pipeline.version, ...data.versions])].map(value => ({
              value, label: value === data.currentVersion ? `v${value}（当前）` : `v${value}`
            }))} onChange={value => { setVersion(value === data.currentVersion ? undefined : value); setAfter(undefined); setMessage(undefined); }} />
          {data.nextVersionPage && <Button onClick={() => setVersionsBefore(data.nextVersionPage)}>更早版本</Button>}
          {versionsBefore && <Button onClick={() => setVersionsBefore(undefined)}>最新版本</Button>}
        </div>
        <p>{data.pipeline.name} · 本页 {data.rows.length} 笔本人开放商机</p>
        {data.rows.length === 0 && <p>此页没有开放商机。</p>}
        {view === "board" ? <DndContext sensors={sensors} onDragEnd={dropped} accessibility={{
          screenReaderInstructions: { draggable: "按空格提起卡片，用方向键移动，再按空格放下，按 Escape 取消。" }
        }}>
          <div className="crm-sales-board">{data.pipeline.stages.map(stage => {
            const rows = data.rows.filter(row => row.opportunity.stageId === stage.id);
            return <BoardColumn key={stage.id} stageId={stage.id} title={stage.name} count={rows.length}>
              {rows.map(row => <BoardCard key={row.opportunity.id} row={row} canMove={canMove} open={() => open(row)} />)}
            </BoardColumn>;
          })}</div>
        </DndContext> : <Table<BoardRow> rowKey={row => row.opportunity.id} dataSource={data.rows} sorting={false} pagination={false}
          columns={[
            { title: "商机", key: "title", render: (_, row) => <Button type="link" onClick={() => open(row)}>{row.opportunity.title}</Button> },
            { title: "客户", dataIndex: "customerName" },
            { title: "阶段", key: "stage", render: (_, row) => data.pipeline.stages.find(stage => stage.id === row.opportunity.stageId)?.name },
            { title: "预计成交日", key: "date", render: (_, row) => row.opportunity.expectedCloseDate ?? "待填" },
            { title: "预计金额", key: "amount", render: (_, row) => {
              const amount = row.opportunity.expectedAmount;
              return amount === undefined ? "—" : amount === null ? "待填" : `${amount.value} ${amount.currency}`;
            } }
          ]} />}
        {data.next && <Button onClick={() => setAfter(data.next)}>下一页商机</Button>}
        {after && <Button onClick={() => setAfter(undefined)}>第一页商机</Button>}
      </>}
    </QueryState>
  </CorePage>;
}
