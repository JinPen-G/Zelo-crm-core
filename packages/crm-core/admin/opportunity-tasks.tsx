/** 商机待办与关单计划走同一对象范围。没有任何预选的处置结果。 */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Input, QueryState, Select, useCoreRequest } from "@rental-os/platform-admin/core";
import { ChangeCrmOpportunityTaskSchema, CreateCrmOpportunityTaskSchema, CrmOpportunityTaskListSchema,
  CrmOpportunityPendingTasksSchema, CrmOpportunityTaskPlanSchema, type CrmOpportunityTask,
  type CrmOpportunityTaskPlanItem } from "@rental-os/crm-core/opportunity-contracts";
import { taskTimeFromZone, useCrmTaskSchedule } from "./task-schedule-time";

type Decision = "completed" | "cancelled";
type TaskAction = "task_created" | "task_resolved";
const outcomes = [{ value: "completed" as const, label: "记录已完成" }, { value: "cancelled" as const, label: "取消" }];
const states = { pending: "待处理", completed: "已完成", cancelled: "已取消" } as const;

export function CrmOpportunityTasks({ recordPath, canCreate, canProcess, disabled, onEditing, submit }: {
  recordPath: string; canCreate: boolean; canProcess: boolean; disabled: boolean; onEditing(value: boolean): void;
  submit(action: TaskAction, parse: (operationId: string) => unknown, taskId?: string): Promise<void>;
}) {
  const { request, queryKey } = useCoreRequest();
  const schedule = useCrmTaskSchedule(), [zone, setZone] = useState<string>();
  const [after, setAfter] = useState<string>(), [creating, setCreating] = useState(false);
  const [title, setTitle] = useState(""), [due, setDue] = useState(""), [remind, setRemind] = useState("");
  const [processing, setProcessing] = useState<CrmOpportunityTask>(), [decision, setDecision] = useState<Decision>(), [note, setNote] = useState("");
  const locked = disabled || creating || Boolean(processing);
  const query = useQuery({ queryKey: [...queryKey, "opportunity-tasks", recordPath, after], retry: false,
    queryFn: async ({ signal }) => CrmOpportunityTaskListSchema.parse(await request(`${recordPath}/tasks/query`, {
      method: "post", data: { after }, signal
    })) });
  const cancel = () => {
    setCreating(false); setProcessing(undefined); setTitle(""); setDue(""); setRemind(""); setDecision(undefined); setNote(""); onEditing(false);
  };
  let dueAt: string | undefined, remindAt: string | undefined, validSchedule = false;
  if (zone && due) {
    try {
      dueAt = taskTimeFromZone(due, zone);
      remindAt = remind ? taskTimeFromZone(remind, zone) : undefined;
      validSchedule = !remindAt || remindAt <= dueAt;
    } catch { /* 无效或时区跳过的时刻由表单显示。 */ }
  }
  return <section>
    <h3>商机待办</h3>
    {canCreate && <Button disabled={locked || !schedule.isSuccess} onClick={() => {
      setZone(schedule.data?.timeZone); setCreating(true); onEditing(true);
    }}>新建待办</Button>}
    {canCreate && schedule.isError && <Alert type="warning" title="排期时区暂不可用" />}
    <QueryState loading={query.isPending} error={query.error} onRetry={() => query.refetch()}>
      {query.data?.rows.length ? <ul>{query.data.rows.map(task => <li key={task.id}>
        <p>{task.title} · {states[task.state]} · {new Date(task.dueAt).toLocaleString(undefined, { timeZone: schedule.data?.timeZone })}</p>
        {task.resolution && <p>{task.resolution.note}{task.resolution.closeId && " · 关单处置"}</p>}
        {task.state === "pending" && canProcess && <Button disabled={locked || query.isFetching}
          onClick={() => { setProcessing(task); onEditing(true); }}>处理待办</Button>}
      </li>)}</ul> : <p>暂无商机待办。</p>}
      {query.data?.next && <Button disabled={locked} onClick={() => setAfter(query.data?.next)}>下一页待办</Button>}
      {after && <Button disabled={locked} onClick={() => setAfter(undefined)}>第一页待办</Button>}
    </QueryState>
    {creating && <section>
      <label>待办标题<Input value={title} maxLength={160} disabled={disabled} onChange={event => setTitle(event.target.value)} /></label>
      <label>截止时间（{zone}）<Input type="datetime-local" value={due} disabled={disabled} onChange={event => setDue(event.target.value)} /></label>
      <label>提醒时间（选填，默认在截止时提醒）<Input type="datetime-local" value={remind} disabled={disabled}
        onChange={event => setRemind(event.target.value)} /></label>
      {due && !validSchedule && <Alert type="warning" title="请输入有效排期，提醒时间须不晚于截止时间" />}
      <Button type="primary" disabled={disabled || !title.trim() || !validSchedule}
        onClick={() => void submit("task_created", operationId =>
          CreateCrmOpportunityTaskSchema.parse({ operationId, title, dueAt, ...(remindAt ? { remindAt } : {}) }))}>保存待办</Button>
      <Button disabled={disabled} onClick={cancel}>取消</Button>
    </section>}
    {processing && <section>
      <p>{processing.title}</p>
      <Select<Decision> aria-label="待办处置" placeholder="选择已完成或取消" value={decision} options={outcomes}
        disabled={disabled} onChange={setDecision} />
      <label>{decision === "completed" ? "实际完成情况" : "处置说明"}<Input maxLength={240} value={note}
        disabled={disabled} onChange={event => setNote(event.target.value)} /></label>
      <Button type="primary" disabled={disabled || !decision || !note.trim()} onClick={() => void submit("task_resolved", operationId =>
        ChangeCrmOpportunityTaskSchema.parse({ operationId, expectedRevision: processing.revision, decision, note }), processing.id)}>确认处置</Button>
      <Button disabled={disabled} onClick={cancel}>返回</Button>
    </section>}
  </section>;
}

export function CrmCloseTasks({ recordPath, revision, canProcess, disabled, onPlan }: {
  recordPath: string; revision: number; canProcess: boolean; disabled: boolean; onPlan(plan: CrmOpportunityTaskPlanItem[] | undefined): void;
}) {
  const { request, queryKey } = useCoreRequest();
  const [choices, setChoices] = useState<Record<string, { decision?: "retain" | Decision; note?: string; expectedRevision: number }>>({});
  const query = useQuery({ queryKey: [...queryKey, "close-opportunity-tasks", recordPath, revision], retry: false,
    queryFn: async ({ signal }) => CrmOpportunityPendingTasksSchema.parse(await request(`${recordPath}/tasks/pending`, { signal })) });
  const validRevision = query.data?.expectedRevision === revision;
  useEffect(() => {
    if (!query.data || query.isFetching || query.isError || !validRevision || (!canProcess && query.data.rows.length > 0)) {
      onPlan(undefined); return;
    }
    const payload = CrmOpportunityTaskPlanSchema.safeParse(query.data.rows.map(task => ({
      ...choices[task.id], taskId: task.id
    })));
    onPlan(payload.success && payload.data.every((item, index) => item.expectedRevision === query.data.rows[index].revision) ? payload.data : undefined);
  }, [canProcess, choices, onPlan, query.data, query.isError, query.isFetching, validRevision]);
  const reload = async () => { setChoices({}); onPlan(undefined); await query.refetch(); };
  return <section>
    <h3>关单待办</h3>
    <QueryState loading={query.isPending} error={query.error} onRetry={reload}>
      {query.data && !validRevision && <Alert type="warning" title="商机已变化" description="请返回商机详情后重新打开关单表单。" />}
      {validRevision && query.data && (query.data.rows.length ? <>
        {!canProcess && <Alert type="warning" title="当前账号缺少待办处理权限" />}
        <ol>{query.data.rows.map(task => {
          const choice = choices[task.id];
          const locked = disabled || !canProcess || query.isFetching;
          return <li key={task.id}>
            <p>{task.title} · 截止 {new Date(task.dueAt).toLocaleString()}</p>
            <Select<"retain" | Decision> aria-label={`处置待办 ${task.title}`} placeholder="选择处置"
              value={choice?.decision} options={[{ value: "retain", label: "保留待办" }, ...outcomes]}
              disabled={locked} onChange={decision => setChoices({ ...choices,
                [task.id]: { decision, expectedRevision: task.revision } })} />
            {choice?.decision && choice.decision !== "retain" && <label>{choice.decision === "completed" ? "实际完成情况" : "取消原因"}
              <Input maxLength={240} value={choice.note ?? ""} disabled={locked} onChange={event => setChoices({ ...choices,
                [task.id]: { ...choice, note: event.target.value } })} />
            </label>}
          </li>;
        })}</ol>
      </> : <p>没有未完待办。</p>)}
      <Button disabled={disabled || query.isFetching} onClick={() => void reload()}>重新核对待办</Button>
    </QueryState>
  </section>;
}
