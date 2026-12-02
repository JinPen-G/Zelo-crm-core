'use strict';
/** CRM 首片离线行为：真实包内存编译，真实领域/SQL/绑定运行时，仅替换 SQL 运输与授权租约。
 * 不启动 Client、服务或数据库；编译和事务全部在内存，专用临时路径应始终不存在。
 * 用法：node packages/crm-core/test/settings.test.cjs --deps <已有 node_modules 绝对路径> */
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../../..'), args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--deps' || !path.isAbsolute(args[1] || '')))
  throw Error('只接受 --deps <原只读 node_modules 绝对路径>');
const deps = path.resolve(args[1] || path.join(root, 'node_modules'));
const temporary = path.join(root, 'output/.tmp/crm-settings');
assert.equal(fs.existsSync(temporary), false, '不覆盖已有任务临时目录');
Object.assign(process.env, { DATABASE_URL: 'mysql://offline:offline@127.0.0.1:1/rental_os_offline',
  AI_OFFLINE_WRITE_ROOT: temporary, AI_OFFLINE_AUDIT: path.join(temporary, 'guard.log'), TEMP: temporary, TMP: temporary });
require('../../../tests/fixtures/ai-native/prisma-offline-preload.cjs');
const { createBuild } = require('../../../scripts/check-rental-package-build.cjs');
const clone = value => structuredClone(value), key = (...parts) => JSON.stringify(parts);
const alice = Object.freeze({ tenantId: 'tenant-a', subjectId: 'alice', audience: 'operator' });
const bob = Object.freeze({ tenantId: 'tenant-a', subjectId: 'bob', audience: 'operator' });
const carol = Object.freeze({ tenantId: 'tenant-b', subjectId: 'carol', audience: 'operator' });
const defaults = Object.freeze({ timeZone: 'Asia/Shanghai', defaultCurrency: 'CNY' });
const fixedTime = '2026-11-26T03:00:00.000Z', clock = () => new Date(fixedTime);
const errorCode = code => error => error && error.code === code;

function fixture(api, manifest) {
  const f = { state: { settings: new Map(), pipelines: new Map(), publications: new Map(), receipts: new Map(), bindings: new Map(),
    bindingReceipts: new Map(), locks: new Set(), audits: [] }, actor: alice, enabled: true,
    failAudit: undefined, failRevalidate: undefined, casMiss: false, overrideAccess: undefined,
    calls: [], transactions: 0, rollbacks: 0, latestHandle: undefined, latestScope: undefined };
  let tail = Promise.resolve();
  const current = principal => {
    if (!f.enabled || principal.audience !== 'operator' || principal.tenantId !== f.actor.tenantId || principal.subjectId !== f.actor.subjectId)
      throw new api.CrmError('denied', 'fixture 原授权租约已失效或主体不符');
  };
  const audit = (tx, kind, value) => {
    assert(tx.active, '审计必须位于活跃事务');
    if (f.failAudit === kind) throw Error('fixture audit failure');
    tx.state.audits.push({ tx: tx.id, kind, value: clone(value) });
  };
  // 严格解释本片真实 SQL；未知语句必须失败，不能以空数组掩盖生产查询变更。
  const execute = (tx, write, query, values) => {
    assert(tx.active, '不能使用已结束事务');
    const sql = (Array.isArray(query) ? query.join('?') : query.sql).replace(/\s+/g, ' ').trim();
    const args = Array.isArray(query) ? values : query.values;
    const s = tx.state;
    f.calls.push({ tx: tx.id, write, sql });
    if (!write) {
      if (sql.startsWith('SELECT tenant_id FROM platform_core_access_locks ')) return s.locks.has(key(...args)) ? [{ tenant_id: args[0] }] : [];
      if (sql.includes('FROM platform_core_bindings WHERE ')) {
        assert.match(sql, /WHERE tenant_id = \? AND core_id = \? AND scope_hash = \?$/);
        const row = s.bindings.get(key(...args)); return row ? [clone(row)] : [];
      }
      if (sql.includes('FROM platform_core_binding_operations WHERE ')) {
        assert.match(sql, /WHERE tenant_id = \? AND core_id = \? AND scope_hash = \? AND operation_id = \?$/);
        const row = s.bindingReceipts.get(key(...args)); return row ? [clone(row)] : [];
      }
      if (sql.startsWith('SELECT tenant_id AS tenantId FROM crm_settings ')) {
        assert.match(sql, /WHERE tenant_id = \? FOR UPDATE$/);
        return s.settings.has(args[0]) ? [{ tenantId: args[0] }] : [];
      }
      if (sql.includes('FROM crm_settings WHERE ')) {
        assert.match(sql, /WHERE tenant_id = \?$/); assert.equal(args.length, 1);
        const row = s.settings.get(args[0]); return row ? [clone(row)] : [];
      }
      if (sql.includes('FROM crm_pipeline_versions WHERE ')) {
        assert.match(sql, /WHERE tenant_id = \? AND version = \?$/);
        const row = s.pipelines.get(key(...args)); return row ? [{ definition: clone(row) }] : [];
      }
      if (sql.includes('FROM crm_pipeline_versions p LEFT JOIN crm_pipeline_publications r')) {
        assert.match(sql, /ON p\.tenant_id=r\.tenant_id AND p\.version=r\.version WHERE p\.tenant_id=\? AND p\.version<=\?/);
        const [tenant, max, before] = args, limit = args.at(-1);
        return [...s.pipelines].filter(([storageKey, pipeline]) =>
          JSON.parse(storageKey)[0] === tenant && pipeline.version <= max && (args.length === 3 || pipeline.version < before))
          .map(([storageKey, definition]) => ({ version: definition.version, definition, operatorId: null, publishedAt: null, reason: null,
            ...s.publications.get(storageKey) })).sort((a, b) => b.version - a.version).slice(0, limit);
      }
      if (sql.includes('FROM crm_setting_operations WHERE ')) {
        assert.match(sql, /WHERE tenant_id = \? AND operation_id = \?$/);
        const row = s.receipts.get(key(...args)); return row ? [clone(row)] : [];
      }
    } else {
      if (sql.startsWith('INSERT INTO platform_core_access_locks ')) { s.locks.add(key(...args)); return 1; }
      if (sql.startsWith('INSERT INTO platform_core_bindings ')) {
        const [tenant, core, hash, containerType, containerId, bindingId, revision, dataVersion] = args;
        const id = key(tenant, core, hash); assert(!s.bindings.has(id), '绑定唯一键不能覆盖');
        s.bindings.set(id, { containerType, containerId, bindingId, revision, dataVersion }); return 1;
      }
      if (sql.startsWith('INSERT INTO platform_core_binding_operations ')) {
        const [tenant, core, hash, operationId, actorTenantId, actorId, fingerprint, operation, binding] = args;
        const id = key(tenant, core, hash, operationId); assert(!s.bindingReceipts.has(id), '绑定原操作唯一键不能覆盖');
        s.bindingReceipts.set(id, { actorTenantId, actorId, fingerprint, operation: JSON.parse(operation), binding: JSON.parse(binding) }); return 1;
      }
      if (sql.startsWith('INSERT INTO crm_pipeline_versions ')) {
        const [tenant, version, definition] = args, id = key(tenant, version);
        assert(!s.pipelines.has(id), '流程版本不能覆盖'); s.pipelines.set(id, JSON.parse(definition)); return 1;
      }
      if (sql.startsWith('INSERT INTO crm_pipeline_publications ')) {
        const [tenant, version, operatorId, publishedAt, reason] = args, id = key(tenant, version);
        assert(s.pipelines.has(id) && !s.publications.has(id));
        s.publications.set(id, { operatorId, publishedAt, reason }); return 1;
      }
      if (sql.startsWith('INSERT INTO crm_settings ')) {
        const [tenantId, timeZone, defaultCurrency, defaultSourceId, sources, revision, pipelineVersion,
          createdBy, updatedBy, createdAt, updatedAt] = args;
        assert(!s.settings.has(tenantId), '首次设置不能覆盖'); assert(s.pipelines.has(key(tenantId, pipelineVersion)), '流程外键必须成立');
        s.settings.set(tenantId, { tenantId, timeZone, defaultCurrency, defaultSourceId, sources: JSON.parse(sources), revision,
          pipelineVersion, createdBy, updatedBy, createdAt, updatedAt }); return 1;
      }
      if (sql.startsWith('UPDATE crm_settings SET pipeline_version = ')) {
        assert.match(sql, /WHERE tenant_id = \? AND revision = \? AND pipeline_version = \?$/);
        const [pipelineVersion, revision, updatedBy, updatedAt, tenant, expectedRevision, fromVersion] = args;
        const row = s.settings.get(tenant);
        if (f.casMiss || !row || row.revision !== expectedRevision || row.pipelineVersion !== fromVersion) return 0;
        s.settings.set(tenant, { ...row, pipelineVersion, revision, updatedBy, updatedAt }); return 1;
      }
      if (sql.startsWith('UPDATE crm_settings SET ')) {
        assert.match(sql, /WHERE tenant_id = \? AND revision = \? AND pipeline_version = \?$/);
        const [timeZone, defaultCurrency, revision, updatedBy, updatedAt, tenant, expectedRevision, pipelineVersion] = args;
        const row = s.settings.get(tenant);
        if (f.casMiss || !row || row.revision !== expectedRevision || row.pipelineVersion !== pipelineVersion) return 0;
        s.settings.set(tenant, { ...row, timeZone, defaultCurrency, revision, updatedBy, updatedAt }); return 1;
      }
      if (sql.startsWith('INSERT INTO crm_setting_operations ')) {
        const [tenant, operation, actorId, fingerprint, result] = args, id = key(tenant, operation);
        assert(!s.receipts.has(id), '原操作唯一键不能覆盖'); assert(s.settings.has(tenant), '收据外键必须成立');
        s.receipts.set(id, { actorId, fingerprint, result: JSON.parse(result) }); return 1;
      }
    }
    throw Error('fixture 未核定 SQL: ' + sql);
  };
  f.client = { async $transaction(work, options) {
    assert.deepEqual(options, { isolationLevel: 'ReadCommitted' });
    let release; const previous = tail; tail = new Promise(resolve => { release = resolve; }); await previous;
    const tx = { id: ++f.transactions, state: clone(f.state), active: true,
      async $queryRaw(query, ...values) { return execute(tx, false, query, values); },
      async $executeRaw(query, ...values) { return execute(tx, true, query, values); } };
    try { const result = await work(tx); f.state = tx.state; return result; }
    catch (error) { f.rollbacks++; throw error; }
    finally { tx.active = false; release(); }
  } };
  const bindingRuntime = api.createMysqlCoreBindings(f.client, {
    async lockPrincipal(tx, request) {
      current(request.actor);
      return async () => ({ actor: clone(request.actor), scope: clone(request.scope),
        canInitialize: request.purpose === 'initialize', canReadOriginal: request.purpose === 'original_receipt',
        async revalidate() { current(request.actor); if (f.failRevalidate === 'binding') throw Error('fixture lease revoked'); } });
    },
    async audit(tx, receipt) { audit(tx, 'binding', receipt); }
  });
  f.runtime = bindingRuntime;
  const repository = tx => api.createMysqlCrmRepository(tx, f.actor.tenantId, receipt => audit(tx, 'settings', receipt));
  f.server = api.createCrmServer({
    async resolveAuthorizedBinding(request) {
      return bindingRuntime.execution.run({ actor: request.principal, scope: request.scope, purpose: 'original_receipt' }, store => store.binding());
    },
    async readConfiguration(binding) {
      return f.client.$transaction(async tx => {
        current({ ...f.actor, tenantId: binding.tenantId });
        const store = repository(tx), settings = await store.settings();
        const pipeline = settings && await store.pipeline(settings.pipelineVersion);
        current(f.actor);
        return settings && pipeline ? { settings, pipeline } : undefined;
      }, { isolationLevel: 'ReadCommitted' });
    },
    initializationRepository(handle, scope) {
      f.latestHandle = handle; f.latestScope = clone(scope);
      return api.createMysqlCrmRepository(bindingRuntime.resolveTransaction(handle, scope), scope.tenantId, receipt => { throw Error('初始化不另造设置收据'); });
    }
  }, clock);
  const registration = { manifest, server: f.server };
  const deployment = { requireRegistered(coreId) { if (coreId !== 'crm') throw Error('未登记 Core'); return registration; },
    async requireAvailable(coreId, tenantId) { if (!f.enabled || coreId !== 'crm' || tenantId !== f.actor.tenantId) throw Error('fixture 部署不可用'); } };
  f.binding = new api.CoreBindingService(bindingRuntime.execution, new Map([['crm', registration]]), deployment);
  f.bind = (operationId = 'initialize', configuration = defaults) => f.binding.bind(f.actor,
    { coreId: 'crm', operationId, expectedRevision: 0, configuration });
  const execution = api.createMysqlCrmExecution(f.client, {
    async authorize(tx, request) {
      current(request.principal);
      const actor = clone(request.principal);
      return { tenantId: actor.tenantId, userId: actor.subjectId, ...f.overrideAccess,
        async revalidate() { current(actor); if (f.failRevalidate === 'settings') throw Error('fixture lease revoked'); } };
    },
    async audit(tx, receipt) { audit(tx, 'settings', receipt); }
  });
  f.service = new api.CrmSettingsService(execution, clock);
  return f;
}

async function run() {
  const build = createBuild(deps);
  for (const config of ['packages/platform-contracts/tsconfig.json', 'packages/core-contracts/tsconfig.json', 'packages/core-host/tsconfig.json',
    'packages/platform-server/tsconfig.json', 'packages/platform-core-host/tsconfig.json', 'packages/crm-core/tsconfig.json']) build.compile(config);
  assert.equal(build.runtimeAliases.size, 0, '不替换正式业务、合同或 SQL 模块');
  const load = name => build.load(build.exported(name, true));
  const api = { ...load('@rental-os/crm-core'), ...load('@rental-os/crm-core/mysql'), ...load('@rental-os/crm-core/server'),
    ...load('@rental-os/core-host'), ...load('@rental-os/core-host/mysql-bindings') };
  const cc = load('@rental-os/core-contracts'), http = load('@rental-os/crm-core/http'), openapi = load('@rental-os/crm-core/openapi');
  const manifest = api.createCrmManifest({ repository: 'https://github.com/example/crm-fixture', commit: '1'.repeat(40) });
  let groups = 0;
  const check = async (name, work) => { await work(); groups++; console.log('PASS ' + name); };
  const update = (operationId, expectedRevision = 1, defaultCurrency = 'USD') => ({ ...defaults, operationId, expectedRevision, defaultCurrency });

  await check('首次绑定与默认来源/销售流程/收据/审计同事务；重入不覆盖', async () => {
    const f = fixture(api, manifest), binding = await f.bind();
    assert.equal(f.transactions, 1);
    assert.equal(new Set(f.calls.map(call => call.tx)).size, 1, '初始化禁止另开事务');
    assert.equal(f.state.bindings.size, 1); assert.equal(f.state.bindingReceipts.size, 1); assert.equal(f.state.audits.length, 1);
    const configuration = await f.service.read(alice);
    assert.equal(configuration.settings.revision, 1); assert.equal(configuration.settings.pipelineVersion, 1);
    assert.equal(configuration.settings.defaultSourceId, 'manual');
    assert.deepEqual(configuration.settings.sources, [{ id: 'manual', name: '手工录入', active: true }]);
    assert.deepEqual(configuration.pipeline.stages.map(stage => stage.probability), [10, 30, 60, 80]);
    assert.equal(configuration.settings.createdAt, fixedTime);
    const before = clone(f.state);
    assert.deepEqual(await f.bind(), binding); assert.deepEqual(f.state, before, '同键初始化直接读取原收据');
    await assert.rejects(f.bind('initialize', { ...defaults, defaultCurrency: 'USD' }), errorCode('operation_conflict'));
    await assert.rejects(f.binding.bind(alice, { coreId: 'crm', operationId: 'overwrite', expectedRevision: 1, configuration: defaults }), errorCode('operation_conflict'));
    await assert.rejects(f.client.$transaction(tx => api.initializeCrmConfiguration(api.createMysqlCrmRepository(tx, alice.tenantId, () => {}), alice, defaults, clock),
      { isolationLevel: 'ReadCommitted' }), errorCode('already_initialized'));
    assert.deepEqual(f.state, before);
    assert.throws(() => f.runtime.resolveTransaction(f.latestHandle, f.latestScope), errorCode('denied'), '提交后句柄须作废');
  });

  await check('原绑定事务失败回滚全部初始化；句柄拒绝跨范围与伪造', async () => {
    for (const fault of ['failAudit', 'failRevalidate']) {
      const f = fixture(api, manifest); f[fault] = 'binding'; const before = clone(f.state);
      await assert.rejects(f.bind(), /fixture/); assert.deepEqual(f.state, before); assert.equal(f.rollbacks, 1);
      assert.throws(() => f.runtime.resolveTransaction(f.latestHandle, f.latestScope), errorCode('denied'), '回滚后句柄须作废');
    }
    const f = fixture(api, manifest), scope = { coreId: 'crm', tenantId: alice.tenantId };
    await f.runtime.execution.run({ actor: alice, scope, purpose: 'initialize' }, async (_store, _lease, handle) => {
      assert(f.runtime.resolveTransaction(handle, scope).active);
      for (const other of [{ ...scope, tenantId: 'tenant-b' }, { ...scope, coreId: 'example-tickets' }, { ...scope, container: { type: 'team', id: 'x' } }])
        assert.throws(() => f.runtime.resolveTransaction(handle, other), errorCode('denied'));
      assert.throws(() => f.runtime.resolveTransaction({}, scope), errorCode('denied'));
      const context = { principal: alice, binding: { ...scope, bindingId: 'candidate', revision: 1, dataVersion: '0.1.0' },
        operation: { ...scope, operationId: 'candidate-init', action: 'initialize', implementationVersion: '0.1.0' }, transaction: handle };
      for (const changed of [{ principal: bob, binding: { ...context.binding, tenantId: 'tenant-b' } },
        { operation: { ...context.operation, tenantId: 'tenant-b' } }, { binding: { ...context.binding, dataVersion: '0.1.1' } }])
        await assert.rejects(f.server.initialization.initialize({ ...context, ...changed }, defaults), errorCode('denied'));
    });
    assert.equal(f.state.settings.size, 0);
  });

  await check('设置幂等复用、异内容冲突、领域修订和 SQL CAS；历史收据保持原值', async () => {
    const f = fixture(api, manifest); await f.bind();
    const first = await f.service.update(alice, update('save-1'));
    assert.equal(first.settings.revision, 2); assert.equal(f.state.receipts.size, 1);
    assert.deepEqual(await f.service.update(alice, update('save-1')), first);
    assert.equal(f.state.audits.filter(item => item.kind === 'settings').length, 1);
    await assert.rejects(f.service.update(alice, update('save-1', 1, 'EUR')), errorCode('operation_conflict'));
    await assert.rejects(f.service.update(alice, update('save-stale')), errorCode('revision_conflict'));
    f.casMiss = true; const before = clone(f.state);
    await assert.rejects(f.service.update(alice, update('save-cas', 2)), errorCode('revision_conflict')); assert.deepEqual(f.state, before);
    f.casMiss = false; await f.service.update(alice, update('save-2', 2, 'EUR'));
    assert.deepEqual(await f.service.receipt(alice, 'save-1'), { status: 'recorded', receipt: first });
    assert.equal((await f.service.read(alice)).settings.defaultCurrency, 'EUR');
    assert.deepEqual(await f.service.update(alice, update('save-1')), first, '后续更新不改写原操作结果');
  });

  await check('原操作租户与本人隔离；授权返回主体不符立即拒绝', async () => {
    const f = fixture(api, manifest); await f.bind(); await f.service.update(alice, update('same-key'));
    f.actor = bob;
    assert.deepEqual(await f.service.receipt(bob, 'same-key'), { status: 'unavailable' });
    await assert.rejects(f.service.update(bob, update('same-key')), errorCode('operation_conflict'));
    await assert.rejects(f.service.read(alice), errorCode('denied'));
    f.actor = carol; await f.bind('tenant-b-init');
    assert.deepEqual(await f.service.receipt(carol, 'same-key'), { status: 'unavailable' });
    const other = await f.service.update(carol, update('same-key', 1, 'EUR'));
    assert.equal(other.settings.tenantId, carol.tenantId); assert.equal(f.state.receipts.size, 2);
    f.overrideAccess = { tenantId: alice.tenantId };
    await assert.rejects(f.service.read(carol), errorCode('denied'));
    f.overrideAccess = { userId: 'unrelated-user' };
    await assert.rejects(f.service.read(carol), errorCode('denied'));
    f.overrideAccess = undefined;
    await assert.rejects(f.service.read({ ...carol, audience: 'client' }), errorCode('denied'));
    f.actor = alice; assert.equal((await f.service.read(alice)).settings.defaultCurrency, 'USD');
  });

  await check('设置审计或提交前撤权失败全部回滚；敏感读取释放前复验', async () => {
    const f = fixture(api, manifest); await f.bind();
    for (const fault of ['failAudit', 'failRevalidate']) {
      f[fault] = 'settings'; const before = clone(f.state);
      await assert.rejects(f.service.update(alice, update('failed-' + fault)), /fixture/); assert.deepEqual(f.state, before);
      f[fault] = undefined;
    }
    f.failRevalidate = 'settings';
    await assert.rejects(f.service.read(alice), /lease revoked/);
    await assert.rejects(f.service.receipt(alice, 'unknown-operation'), /lease revoked/);
    f.failRevalidate = undefined;
    assert.deepEqual(await f.service.receipt(alice, 'failed-failAudit'), { status: 'unavailable' });
  });

  await check('readiness 实读设置/默认来源/流程版本；缺失与损坏不补默认成功', async () => {
    const f = fixture(api, manifest), binding = await f.bind();
    assert.deepEqual(await f.server.readReadiness(binding), { status: 'ready' });
    assert.equal((await f.server.resolveScope({ principal: alice, scope: { coreId: 'crm', tenantId: alice.tenantId } })).status, 'resolved');
    assert.equal((await f.server.resolveScope({ principal: alice, scope: { coreId: 'crm', tenantId: carol.tenantId } })).status, 'denied');
    const saved = clone(f.state);
    f.state.settings.clear(); assert.equal((await f.server.readReadiness(binding)).status, 'unavailable');
    f.state = clone(saved); f.state.pipelines.clear(); assert.equal((await f.server.readReadiness(binding)).status, 'unavailable');
    f.state = clone(saved); f.state.pipelines.get(key(alice.tenantId, 1)).version = 2;
    assert.equal((await f.server.readReadiness(binding)).status, 'unavailable');
    f.state = clone(saved); f.state.pipelines.get(key(alice.tenantId, 1)).stages[0].probability = 101;
    assert.equal((await f.server.readReadiness(binding)).status, 'unavailable');
    f.state = clone(saved); f.state.settings.get(alice.tenantId).sources[0].active = false;
    assert.equal((await f.server.readReadiness(binding)).status, 'unavailable');
    f.state = clone(saved); assert.equal((await f.server.readReadiness({ ...binding, dataVersion: '0.2.0' })).status, 'unavailable');
    assert.equal(f.state.settings.size, 1); assert.equal(f.state.pipelines.size, 1);
  });

  await check('联系人关系隔离、原键恢复、修订和撤权回滚', async () => {
    const { createMysqlCrmContactExecution } = build.load(path.join(path.dirname(build.exported('@rental-os/crm-core', true)), 'contact-mysql.js'));
    const scoped = (principal, id) => ({
      tenantId: principal.tenantId, ownerId: principal.subjectId, kind: 'organization', id, partyId: `${id}-company`,
      name: id, sourceId: 'manual', lifecycle: 'customer', archived: false, revision: 1,
      region: '', industry: '', tags: [], createdBy: principal.subjectId, updatedBy: principal.subjectId,
      createdAt: fixedTime, updatedAt: fixedTime
    });
    const customers = new Map([
      [key(alice.tenantId, 'first'), scoped(alice, 'first')], [key(alice.tenantId, 'second'), scoped(alice, 'second')],
      [key(alice.tenantId, 'private'), scoped(bob, 'private')], [key(carol.tenantId, 'first'), scoped(carol, 'first')]
    ]);
    let state = { people: new Map(), contacts: new Map(), receipts: new Map(), audits: [] };
    let failAudit = false, revoke = false;
    const client = { async $transaction(work) {
      const next = clone(state);
      const sql = (parts, ...args) => {
        const text = parts.join('?').replace(/\s+/g, ' ').trim();
        if (text.startsWith('SELECT value FROM crm_customers')) {
          assert.match(text, /WHERE tenant_id=\? AND id=\? AND owner_id=\? FOR UPDATE$/);
          const [tenant, id, owner] = args, row = customers.get(key(tenant, id));
          return row?.ownerId === owner ? [{ value: clone(row) }] : [];
        }
        if (text.startsWith('SELECT actor_id AS actorId,fingerprint,result FROM crm_contact_operations'))
          return [next.receipts.get(key(...args))].filter(Boolean);
        if (text.startsWith('INSERT INTO crm_parties')) {
          const [tenant, id, kind] = args;
          assert.equal(kind, 'person'); assert(!next.people.has(key(tenant, id)));
          next.people.set(key(tenant, id), kind); return 1;
        }
        if (text.startsWith('INSERT INTO crm_contact_relations')) {
          const [customerId, id, revision, value, tenant, personId] = args;
          assert.equal(next.people.get(key(tenant, personId)), 'person');
          next.contacts.set(key(tenant, customerId, id), { tenant, customerId, id, revision, value: JSON.parse(value), personId, active: true });
          return 1;
        }
        if (text.startsWith('UPDATE crm_contact_relations')) {
          const [active, revision, value, tenant, customerId, id, expected] = args;
          const row = next.contacts.get(key(tenant, customerId, id));
          if (!row?.active || row.revision !== expected) return 0;
          Object.assign(row, { active, revision, value: JSON.parse(value) }); return 1;
        }
        if (text.startsWith('INSERT INTO crm_contact_operations')) {
          const [tenant, operationId, customerId, contactId, actorId, fingerprint, result] = args;
          assert(next.contacts.has(key(tenant, customerId, contactId)));
          assert(!next.receipts.has(key(tenant, operationId)));
          next.receipts.set(key(tenant, operationId), { actorId, fingerprint, result: JSON.parse(result) }); return 1;
        }
        if (text.includes('FROM crm_contact_relations')) {
          assert.match(text, /WHERE tenant_id=\? AND customer_id=\?/);
          const [tenant, customerId, selected] = args;
          const rows = [...next.contacts.values()].filter(row => row.tenant === tenant && row.customerId === customerId);
          if (text.includes('person_id=?')) return rows.filter(row => row.personId === selected && row.active);
          if (text.endsWith('AND id=?')) return rows.filter(row => row.id === selected);
          assert.match(text, /LOCATE\(\?,JSON_UNQUOTE\(JSON_EXTRACT\(value,'\$\.displayName'\)\)\)/);
          const search = args[4];
          const filtered = rows.filter(row => (selected === null || row.active === selected) && row.value.displayName.includes(search))
            .sort((a, b) => a.id.localeCompare(b.id));
          return text.startsWith('SELECT COUNT') ? [{ count: filtered.length }] : filtered.slice(args[7], args[7] + args[6]);
        }
        throw Error(`Unexpected contact fixture SQL: ${text}`);
      };
      const result = await work({ $queryRaw: async (...args) => sql(...args), $executeRaw: async (...args) => sql(...args), next });
      state = next; return result;
    } };
    let id = 0;
    const contacts = new api.CrmContactService(createMysqlCrmContactExecution(client, {
      authorize: async (_, { principal }) => ({ tenantId: principal.tenantId, userId: principal.subjectId, scope: 'own',
        revalidate: async () => { if (revoke) throw Error('contact lease revoked'); } }),
      audit: async (tx, _, receipt) => { if (failAudit) throw Error('contact audit failed'); tx.next.audits.push(receipt.result); }
    }), clock, () => `test-id-${++id}`);
    const fields = { displayName: '张经理', title: '采购', role: '决策人' };
    const create = { ...fields, operationId: 'new-contact', identity: { kind: 'new' } };
    const first = await contacts.create(alice, 'first', create);
    assert.deepEqual(await contacts.create(alice, 'first', create), first);
    assert.equal(state.audits.length, 1);
    await assert.rejects(contacts.create(alice, 'first', { ...create, title: '采购部' }), errorCode('operation_conflict'));
    const reuse = { ...create, operationId: 'reuse-contact', displayName: '张工',
      identity: { kind: 'contact', customerId: 'first', contactId: first.contactId } };
    const second = await contacts.create(alice, 'second', reuse);
    assert.notEqual(second.contactId, first.contactId);
    assert.equal(state.people.size, 1);
    await assert.rejects(contacts.create(alice, 'second', { ...reuse, operationId: 'duplicate' }), errorCode('state_conflict'));
    await assert.rejects(contacts.create(alice, 'second', { ...reuse, operationId: 'wrong-source', identity: { ...reuse.identity, customerId: 'private' } }), errorCode('not_found'));
    await assert.rejects(contacts.list(bob, 'first', {}), errorCode('not_found'));
    assert.deepEqual(await contacts.list(carol, 'first', {}), { rows: [], total: 0 });
    const end = { ...fields, operationId: 'end', expectedRevision: 1, endRelationship: true };
    await assert.rejects(contacts.update(alice, 'second', first.contactId, end), errorCode('not_found'));
    await assert.rejects(contacts.update(alice, 'first', first.contactId, { ...end, expectedRevision: 2 }), errorCode('revision_conflict'));
    for (const fault of ['audit', 'revoke']) {
      const before = clone(state);
      failAudit = fault === 'audit'; revoke = fault === 'revoke';
      await assert.rejects(contacts.update(alice, 'first', first.contactId, end), /contact /);
      assert.deepEqual(state, before);
    }
    await assert.rejects(contacts.list(alice, 'first', {}), /lease revoked/);
    revoke = false;
    const ended = await contacts.update(alice, 'first', first.contactId, end);
    assert.equal(ended.action, 'ended');
    assert.deepEqual(await contacts.update(alice, 'first', first.contactId, end), ended);
    assert.equal((await contacts.list(alice, 'first', {})).total, 0);
    assert.equal((await contacts.list(alice, 'first', { status: 'ended', search: '张' })).rows[0].endedAt, fixedTime);
    const remaining = (await contacts.list(alice, 'second', {})).rows[0];
    assert.equal(remaining.displayName, '张工'); assert(!('personId' in remaining));
    assert.deepEqual(await contacts.receipt(alice, 'new-contact'), { status: 'recorded', receipt: first });
    customers.get(key(alice.tenantId, 'first')).ownerId = bob.subjectId;
    assert.deepEqual(await contacts.receipt(alice, 'new-contact'), { status: 'unavailable' });
    assert.deepEqual(await contacts.receipt(bob, 'new-contact'), { status: 'unavailable' });
  });

  await check('联系依据按关系和用途隔离，拒绝优先，原操作不重写', async () => {
    const owned = new Map([
      ['first', { tenantId: alice.tenantId, id: 'first', ownerId: alice.subjectId, kind: 'organization' }],
      ['second', { tenantId: alice.tenantId, id: 'second', ownerId: bob.subjectId, kind: 'organization' }]
    ]);
    const matches = (point, relation) => point.customerId === relation.customerId && point.contactId === relation.contactId;
    let data = { points: new Map(), events: [], receipts: new Map() }, sequence = 0, canScope = false, revoke = false;
    const service = new api.CrmContactPointService({
      async run(request, work) {
        const user = request.principal, next = clone(data);
        if (request.wideDenial && !canScope) throw new api.CrmError('denied', 'scope is not granted');
        const store = {
          customer: async id => owned.get(id),
          contact: async (customerId, id) => customerId === 'first' && id === 'contact-a' ? { customerId, id } : undefined,
          point: async (relation, id) => {
            const value = next.points.get(id);
            return value && matches(value.point, relation) ? value : undefined;
          },
          list: async relation => {
            const rows = [...next.points.values()].map(value => value.point).filter(point => matches(point, relation));
            return { rows, total: rows.length };
          },
          exists: async (relation, kind, normalized) => [...next.points.values()].some(value =>
            matches(value.point, relation) && value.point.kind === kind && value.normalized === normalized),
          hasDestinationHold: async (value, channel, purpose) => next.events.some(event =>
            event.evidence.decision === 'denied' && event.evidence.channel === channel && event.evidence.purpose === purpose
            && event.value.normalized.toLowerCase() === value.normalized.toLowerCase()
            && (event.evidence.scope !== 'relationship' || matches(event.value.point, value.point))),
          insert: async value => { next.points.set(value.point.id, value); },
          update: async (value, revision, evidence) => {
            assert.equal(next.points.get(value.point.id).point.revision, revision);
            next.points.set(value.point.id, value);
            if (evidence) next.events.push({ value, evidence });
          },
          receipt: async id => next.receipts.get(id),
          saveReceipt: async value => { next.receipts.set(value.result.operationId, value); }
        };
        const result = await work(store, { tenantId: user.tenantId, userId: user.subjectId, scope: 'own' });
        if (revoke) throw new api.CrmError('denied', 'authorization revoked');
        data = next;
        return result;
      }
    }, clock, () => `point-${++sequence}`);
    const address = { kind: 'email', value: 'Buyer@Example.test', source: '客户填报' };
    const first = await service.create(alice, 'first', { ...address, contactId: 'contact-a', operationId: 'first-point' });
    const second = await service.create(bob, 'second', { ...address, value: 'buyer@example.test', operationId: 'second-point' });
    assert.deepEqual(await service.list(alice, 'first', {}), { rows: [], total: 0 });
    await assert.rejects(service.list(bob, 'first', { contactId: 'contact-a' }), errorCode('not_found'));
    await assert.rejects(service.list(carol, 'first', { contactId: 'contact-a' }), errorCode('not_found'));
    assert.deepEqual(await service.receipt(alice, 'first', { operationId: 'first-point' }), { status: 'unavailable' });
    const marketing = { channel: 'email', purpose: 'marketing' };
    const sales = { channel: 'email', purpose: 'sales_follow_up' };
    assert.deepEqual(await service.basis(bob, 'second', second.pointId, marketing), { decision: 'unknown' });
    const change = (operationId, expectedRevision, decision, scope = 'relationship', purpose = 'marketing') => ({
      operationId, expectedRevision, action: 'preference',
      evidence: { channel: 'email', purpose, decision, scope, observedAt: fixedTime, source: '人工核验' }
    });
    await service.change(bob, 'second', second.pointId, change('second-allow', 1, 'allowed'));
    await service.change(alice, 'first', first.pointId, { ...change('local-denial', 1, 'denied'), contactId: 'contact-a' });
    assert.deepEqual(await service.basis(bob, 'second', second.pointId, marketing), { decision: 'allowed' });
    const hold = { ...change('broad-denial', 2, 'denied', 'unresolved'), contactId: 'contact-a' };
    await assert.rejects(service.change(alice, 'first', first.pointId, hold), errorCode('denied'));
    canScope = true;
    revoke = true;
    await assert.rejects(service.change(alice, 'first', first.pointId, hold), errorCode('denied'));
    revoke = false;
    assert.equal(data.events.length, 2);
    const original = await service.change(alice, 'first', first.pointId, hold);
    assert.deepEqual(await service.change(alice, 'first', first.pointId, hold), original);
    assert.equal(data.events.length, 3);
    assert.deepEqual(await service.basis(bob, 'second', second.pointId, marketing), { decision: 'denied' });
    assert.deepEqual(await service.basis(bob, 'second', second.pointId, sales), { decision: 'unknown' });
    assert.equal((await service.list(bob, 'second', {})).rows[0].preferences[0].decision, 'allowed',
      '其他关系只读自己的依据');
    await assert.rejects(service.change(alice, 'first', first.pointId, { ...change('overwrite-denial', 3, 'allowed'), contactId: 'contact-a' }),
      errorCode('state_conflict'));
    await service.change(bob, 'second', second.pointId, { action: 'retire', operationId: 'retire', expectedRevision: 2 });
    assert.deepEqual(await service.basis(bob, 'second', second.pointId, sales), { decision: 'denied' });
    await assert.rejects(service.create(bob, 'second', { ...address, value: 'buyer@EXAMPLE.TEST', operationId: 'replace-same' }), errorCode('state_conflict'));
    const replacement = await service.create(bob, 'second', { ...address, value: 'new@example.test', operationId: 'replace' });
    assert.deepEqual(await service.basis(bob, 'second', replacement.pointId, marketing), { decision: 'unknown' });
  });

  await check('附件下载复核当前授权和冻结摘要，解除关联保留原文件与收据', async () => {
    const { createHash } = require('node:crypto');
    const { fileStorageLocationHash } = load('@rental-os/platform-contracts/file-content-binding');
    const { FileStoragePrimitives } = load('@rental-os/platform-server/files');
    const { createCrmAttachmentRuntime } = build.load(path.join(path.dirname(build.exported('@rental-os/crm-core', true)), 'attachment-runtime.js'));
    const bytes = Buffer.from('CRM sample document');
    const contentHash = createHash('sha256').update(bytes).digest('hex');
    const scope = { objectType: 'customer', objectId: 'customer-a' };
    const fileId = 'file_' + 'd'.repeat(32);
    const config = { id: 'file-provider', provider: 's3_compatible', capability: 'file', settings: {
      bucket: 'crm-files', region: 'us-east-1', endpoint: 'https://example.test', forcePathStyle: true
    }, credentials: { accessKeyId: 'fixture-access', secretAccessKey: 'fixture-secret' } };
    const staging = `tenant-files/${alice.tenantId}/${fileId}/blob`;
    const asset = { id: fileId, tenantId: alice.tenantId, businessModule: 'crm', businessType: scope.objectType, businessId: scope.objectId,
      fileName: 'sample.txt', mimeType: 'text/plain', sizeBytes: bytes.length, storageProvider: config.provider,
      storageKey: `${staging}.committed/0825fa55-106e-4501-8613-c0fe33331555/${contentHash}`, status: 'active', uploadedBy: alice.subjectId,
      createdAt: clock(), updatedAt: clock(), checksum: contentHash, uploadScene: 'crm_customer_attachment',
      metadata: { fileUploadVersion: 2, fileContentVersion: 1, contentHash, stagingStorageKey: staging, storageLocationHash: fileStorageLocationHash(config) } };
    const session = { id: 'upload-session', tenantId: alice.tenantId, fileAssetId: fileId, status: 'completed', provider: config.provider,
      storageKey: asset.storageKey, idempotencyKey: 'upload-operation', expiresAt: clock(), updatedAt: clock() };
    let data = { row: { ...scope, fileAssetId: fileId, contentHash, attachedAt: fixedTime, detachedAt: null }, receipts: new Map(), audit: [] };
    const fileAsset = { findFirst: async ({ where }) => where.tenantId === asset.tenantId && where.id === asset.id ? asset : null };
    const fileUploadSession = { findFirst: async ({ where }) => where.tenantId === session.tenantId
      && (where.id === session.id || where.idempotencyKey === session.idempotencyKey) ? session : null };
    const boundary = { fileAsset, fileUploadSession };
    let allowed = true, whileReading = () => {}, transmitted = bytes, txActive = 0;
    const runtime = createCrmAttachmentRuntime({
      audit: { recordCoreBusinessReceipt: async (tx, record) => { tx.state.audit.push(record); } },
      authorize: async (_tx, principal, currentScope) => {
        if (!allowed || principal.subjectId !== alice.subjectId || principal.tenantId !== alice.tenantId
          || currentScope.objectId !== scope.objectId || currentScope.objectType !== scope.objectType) throw new api.CrmError('denied', 'denied');
        return { revalidate: async () => { if (!allowed) throw new api.CrmError('denied', 'denied'); } };
      },
      files: { store: boundary, runtimeConfig: async () => config, assertEnabled: async () => {}, isUniqueConflict: () => false,
        async transaction(work) {
          const state = clone(data); ++txActive;
          try {
            const result = await work({ ...boundary, state,
              async $queryRaw(parts, ...args) {
                const sql = parts.join('?');
                if (sql.includes('FROM crm_attachment_bindings')) {
                  assert.deepEqual(args, [alice.tenantId, scope.objectType, scope.objectId, fileId]);
                  return [state.row];
                }
                if (sql.includes('FROM crm_attachment_detach_operations')) return [state.receipts.get(args[1])].filter(Boolean);
                throw Error('Unexpected attachment read');
              },
              async $executeRaw(parts, ...args) {
                const sql = parts.join('?');
                if (sql.includes('UPDATE crm_attachment_bindings')) state.row.detachedAt = args[0];
                else if (sql.includes('INSERT INTO crm_attachment_detach_operations'))
                  state.receipts.set(args[1], { fileId: args[2], actorId: args[3] });
                else throw Error('Unexpected attachment write');
                return 1;
              }
            });
            data = state; return result;
          } finally { --txActive; }
        }
      }
    });
    const old = Object.getOwnPropertyDescriptor(FileStoragePrimitives.prototype, 'objectRequest');
    Object.defineProperty(FileStoragePrimitives.prototype, 'objectRequest', { configurable: true, value: async (_url, req) => {
      assert.equal(txActive, 0); assert.equal(req.method, 'GET');
      whileReading();
      return new Response(transmitted, { headers: { 'content-type': asset.mimeType, 'content-length': String(bytes.length) } });
    } });
    let deliveries = 0;
    const deliver = async (actual, display) => {
      assert.equal(txActive, 0); assert.deepEqual(actual, bytes); ++deliveries;
      assert.deepEqual(Object.keys(display).sort(), ['createdAt', 'fileAssetId', 'fileName', 'mimeType', 'sizeBytes']);
    };
    try {
      const receipt = await runtime.receiptByOperation(alice, scope, { operationId: session.idempotencyKey });
      assert.equal(receipt.sessionId, session.id); assert.equal(receipt.status, 'completed'); assert.equal(receipt.uploadUrl, undefined);
      await runtime.download(alice, scope, fileId, deliver);
      assert.equal(deliveries, 1);
      await assert.rejects(runtime.download(bob, scope, fileId, deliver), errorCode('denied'));
      whileReading = () => { allowed = false; };
      await assert.rejects(runtime.download(alice, scope, fileId, deliver), errorCode('denied'));
      whileReading = () => {}; allowed = true;
      transmitted = Buffer.alloc(bytes.length, 1);
      await assert.rejects(runtime.download(alice, scope, fileId, deliver), errorCode('state_conflict'));
      const detach = await runtime.detach(alice, scope, fileId, { operationId: 'detach-once' });
      assert.deepEqual(await runtime.detach(alice, scope, fileId, { operationId: 'detach-once' }), detach);
      await assert.rejects(runtime.download(alice, scope, fileId, deliver), errorCode('not_found'));
      assert.equal(asset.status, 'active'); assert.equal(deliveries, 1);
      assert.deepEqual(data.audit.map(record => record.state), ['downloaded', 'detached']);
    } finally {
      if (old) Object.defineProperty(FileStoragePrimitives.prototype, 'objectRequest', old);
      else delete FileStoragePrimitives.prototype.objectRequest;
    }
  });

  await check('客户共享按成员分配修订生效，写入仍限本人，原授权收据可核对', async () => {
    const folder = path.dirname(build.exported('@rental-os/crm-core', true));
    const { createCrmCustomerAccessService } = build.load(path.join(folder, 'customer-access-service.js'));
    const { createCrmCustomerAuthority } = build.load(path.join(folder, 'customer-platform.js'));
    const { MysqlCrmCustomerRepository } = build.load(path.join(folder, 'customer-mysql.js'));
    const { CrmCustomerService } = load('@rental-os/crm-core');
    const card = { id: 'customer-a', tenantId: alice.tenantId, partyId: 'party-a', kind: 'organization', ownerId: alice.subjectId,
      name: 'Original', sourceId: 'manual', lifecycle: 'prospect', region: '', industry: '', tags: [], archived: false, revision: 1,
      createdAt: fixedTime, updatedAt: fixedTime, createdBy: alice.subjectId, updatedBy: alice.subjectId };
    const member = who => ({ id: who.subjectId, tenantId: who.tenantId, displayName: who.subjectId, isActive: true,
      isPlatformAdmin: who === alice, dataScope: 'all', permissions: ['crm:customer:read', 'crm:customer:update',
        ...(who === alice ? ['crm:access:manage'] : [])] });
    const users = new Map([alice, bob, carol].map(who => [who.subjectId, member(who)]));
    let records = { grant: undefined, originals: new Map(), audit: [] }, assignment = 4;
    let beforeRelease = () => {};
    const database = {
      async $transaction(work) {
        const draft = clone(records);
        let foundRows = [];
        const tx = {
          async $queryRaw(parts, ...args) {
            const sql = Array.isArray(parts) ? parts.join('?') : parts.sql;
            const values = Array.isArray(parts) ? args : parts.values;
            const row = { value: card, ownerId: card.ownerId };
            if (sql.includes('FROM crm_customers c')) {
              const [tenantId] = values;
              const visible = tenantId === card.tenantId && (sql.includes('AND TRUE') || values.includes(card.ownerId)
                || sql.includes('m.revision=share.assignment_revision') && values.includes(bob.subjectId)
                  && draft.grant?.enabled && draft.grant.assignmentRevision === assignment);
              if (sql.includes('COUNT(*)')) { assert.equal(visible, Boolean(foundRows.length)); return [{ count: visible ? 1 : 0 }]; }
              foundRows = visible ? [row] : [];
              beforeRelease();
              return foundRows;
            }
            if (sql.includes('FROM crm_customers')) return values[0] === card.tenantId && values[1] === card.id && values[2] === card.ownerId ? [row] : [];
            if (sql.includes('FROM crm_customer_share_operations')) return [draft.originals.get(values[1])].filter(Boolean);
            if (sql.includes('FROM crm_customer_shares')) return [draft.grant].filter(Boolean);
            if (sql.includes('SELECT revision FROM platform_member_core_assignments'))
              return values[0] === card.tenantId && values[2] === bob.subjectId && assignment ? [{ revision: assignment }] : [];
            if (sql.includes('SELECT u.id')) return [{ id: bob.subjectId }, { id: carol.subjectId }];
            if (sql.includes('FROM crm_customer_operations')) return [];
            throw Error('Unexpected share query ' + sql);
          },
          async $executeRaw(parts, ...values) {
            const sql = parts.join('?');
            if (sql.includes('INSERT INTO crm_customer_share_operations')) {
              draft.originals.set(values[1], { actorId: values[4], fingerprint: values[5], result: JSON.parse(values[6]) });
            } else if (sql.includes('INSERT INTO crm_customer_shares')) {
              draft.grant = { ownerId: values[3], assignmentRevision: values[4], enabled: values[5], revision: values[6] };
            } else if (sql.includes('UPDATE crm_customer_shares')) {
              draft.grant = { ownerId: values[1], assignmentRevision: values[2], enabled: values[0], revision: values[3] };
            } else throw Error('Unexpected share write');
            return 1;
          },
          draft
        };
        const result = await work(tx);
        records = draft;
        return result;
      }
    };
    const authority = createCrmCustomerAuthority({
      principals: { lock: async (_tx, who) => ({ revalidate: async () => users.get(who.subjectId) }) },
      access: { requireMember: async () => {}, requireBusinessAdmission: async () => {}, binding: async (_tx, scope) =>
        ({ ...scope, bindingId: 'binding', revision: 1, dataVersion: api.CRM_DATA_VERSION }) },
      audit: { recordCoreBusinessReceipt: async () => {} }
    });
    const access = createCrmCustomerAccessService({ database, users: { findUserById: async id => users.get(id) },
      audit: { recordCoreBusinessReceipt: async (tx, value) => { tx.draft.audit.push(value); } },
      authorize: (tx, principal, action) => authority.authorize(tx, { principal, purpose: 'business', action, mutation: action === 'update' }, 'access')
    });
    const customers = new CrmCustomerService({ run: (request, work) => database.$transaction(async tx => {
      const lease = await authority.authorize(tx, request);
      const result = await work(new MysqlCrmCustomerRepository(tx, request.principal.tenantId, async () => {}), lease);
      await lease.revalidate();
      return result;
    }) });
    const grant = { memberId: bob.subjectId, enabled: true, expectedRevision: 0, operationId: 'grant-1' };
    await assert.rejects(customers.read(bob, card.id), errorCode('not_found'));
    await assert.rejects(access.set(bob, card.id, grant), errorCode('denied'));
    assert.deepEqual((await access.candidates(alice, card.id, {})).rows, [{ memberId: bob.subjectId, displayName: bob.subjectId }]);
    await assert.rejects(access.set(alice, card.id, { ...grant, memberId: carol.subjectId }), errorCode('denied'));
    const original = await access.set(alice, card.id, grant);
    assert.deepEqual(await access.set(alice, card.id, grant), original);
    assert.deepEqual(await access.receipt(alice, card.id, grant.operationId), { status: 'recorded', receipt: original });
    assert.equal((await customers.list(bob, {})).total, 1);
    assert.equal((await customers.read(bob, card.id)).id, card.id);
    assert.equal((await customers.list(carol, {})).total, 0);
    const { name, sourceId, lifecycle, region, industry, tags } = card;
    await assert.rejects(customers.update(bob, card.id, { name, sourceId, lifecycle, region, industry, tags,
      expectedRevision: 1, operationId: 'shared-write' }), errorCode('not_found'));
    ++assignment;
    await assert.rejects(customers.read(bob, card.id), errorCode('not_found'));
    users.get(bob.subjectId).permissions.push('crm:customer:read-tenant');
    beforeRelease = () => { users.get(bob.subjectId).permissions.pop(); };
    await assert.rejects(customers.read(bob, card.id), errorCode('denied'));
    beforeRelease = () => {};
    await access.set(alice, card.id, { ...grant, operationId: 'regrant', expectedRevision: 1 });
    await access.set(alice, card.id, { ...grant, operationId: 'revoke', expectedRevision: 2, enabled: false });
    assert.equal(records.audit.length, 3);
    await assert.rejects(customers.read(bob, card.id), errorCode('not_found'));
  });

  await check('销售流程发布追加不可变版本，修订与原键覆盖并发和失应答', async () => {
    const f = fixture(api, manifest); await f.bind();
    const original = (await f.service.read(alice)).pipeline;
    const first = { operationId: 'publish-2', expectedRevision: 1, name: 'B2B', reason: '销售审核',
      stages: [{ ...original.stages[1], requirements: ['expected_amount'] }, original.stages[0]] };
    const bad = { ...first, stages: [first.stages[0], first.stages[0]] };
    await assert.rejects(f.service.publishPipeline(alice, bad), /阶段标识不能重复/);
    assert.equal(f.state.publications.size, 0);
    f.casMiss = true;
    await assert.rejects(f.service.publishPipeline(alice, first), errorCode('revision_conflict'));
    assert.equal(f.state.pipelines.size, 1);
    assert.equal(f.state.publications.size, 0);
    f.casMiss = false;
    f.failAudit = 'settings';
    await assert.rejects(f.service.publishPipeline(alice, first), /audit failure/);
    assert.equal(f.state.pipelines.size, 1);
    assert.equal(f.state.receipts.size, 0);
    f.failAudit = undefined;
    const receipt = await f.service.publishPipeline(alice, first);
    assert.equal(receipt.settings.pipelineVersion, 2);
    assert.equal(receipt.settings.revision, 2);
    assert.equal(f.state.audits.at(-1).value.action, 'pipeline_published');
    assert.deepEqual(await f.service.publishPipeline(alice, first), receipt);
    assert.deepEqual(await f.service.receipt(alice, first.operationId), { status: 'recorded', receipt });
    await assert.rejects(f.service.publishPipeline(alice, { ...first, reason: 'new reason' }), errorCode('operation_conflict'));
    const validNext = { ...first, expectedRevision: 2 };
    const results = await Promise.allSettled([
      f.service.publishPipeline(alice, { ...validNext, operationId: 'next-1' }),
      f.service.publishPipeline(alice, { ...validNext, operationId: 'next-2' })
    ]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.find(result => result.status === 'rejected').reason.code, 'revision_conflict');
    const page = await f.service.pipelineHistory(alice, { limit: 2 });
    assert.equal(page.currentVersion, 3);
    assert.deepEqual(page.entries.map(entry => entry.pipeline.version), [3, 2]);
    assert.deepEqual(page.entries[1].pipeline.stages, first.stages);
    assert.deepEqual(page.entries[1].publication, { operatorId: alice.subjectId, publishedAt: fixedTime, reason: first.reason });
    assert.deepEqual((await f.service.pipelineHistory(alice, { before: page.next })).entries, [{ pipeline: original }]);
    f.actor = carol; await f.bind('other-tenant');
    assert.deepEqual((await f.service.pipelineHistory(carol, {})).entries, [{ pipeline: original }]);
  });

  await check('商机绑定原流程版本，推进前检查阶段条件、修订与字段授权', async () => {
    const folder = path.dirname(build.exported('@rental-os/crm-core', true));
    const { CrmOpportunityService } = build.load(path.join(folder, 'opportunity-service.js'));
    const pipeline1 = { version: 1, name: '原流程', stages: [
      { id: 'inquiry', name: '需求确认', probability: 10 },
      { id: 'proposal', name: '方案沟通', probability: 30, requirements: ['expected_amount'] },
      { id: 'decision', name: '待决策', probability: 85, requirements: ['expected_close_date'] }
    ] };
    const pipeline2 = { version: 2, name: '新流程', stages: [{ id: 'new', name: '初步接洽', probability: 20 }] };
    const pipelines = new Map([[1, pipeline1], [2, pipeline2]]);
    const fields = { readAmount: true, writeAmount: true, readProbability: true, overrideProbability: true, redirectStage: false };
    let id = 0, currentVersion = 1, failReceipt = false;
    let state = { rows: new Map(), operations: new Map(), closes: new Map(), events: [] };
    const service = new CrmOpportunityService({ async run(request, customerId, work) {
      if (request.principal.subjectId !== alice.subjectId || request.principal.tenantId !== alice.tenantId || customerId !== 'customer-a')
        throw new api.CrmError('not_found', 'fixture customer scope');
      const snapshot = clone(state);
      const result = await work({
        fields,
        configuration: async () => ({ pipeline: pipelines.get(currentVersion), defaultCurrency: 'CNY', timeZone: 'Asia/Shanghai' }),
        pipeline: async version => pipelines.get(version),
        read: async key => snapshot.rows.get(key),
        list: async (after, limit) => [...snapshot.rows.values()].filter(row => !after || row.id > after).slice(0, limit),
        timeline: async (id, before, limit) => snapshot.events.filter(event => event.id === id && (!before || event.value.revision < before))
          .map(event => event.value).sort((a, b) => b.revision - a.revision).slice(0, limit),
        insert: async value => { snapshot.rows.set(value.id, value); },
        update: async (value, expectedRevision) => {
          assert.equal(snapshot.rows.get(value.id).revision, expectedRevision);
          snapshot.rows.set(value.id, value);
        },
        append: async (id, value) => { snapshot.events.push({ id, value }); },
        saveClose: async value => {
          assert(!snapshot.closes.has(value.id));
          snapshot.closes.set(value.id, value);
        },
        readClose: async (id, closeId) => {
          const value = snapshot.closes.get(closeId);
          return value?.opportunityId === id ? value : undefined;
        },
        closeHistory: async (id, before, limit) => [...snapshot.closes.values()]
          .filter(value => value.opportunityId === id && (!before || value.revision < before))
          .sort((a, b) => b.revision - a.revision).slice(0, limit),
        original: async operationId => snapshot.operations.get(operationId),
        saveOriginal: async original => {
          if (failReceipt) throw Error('receipt write failed');
          assert(!snapshot.operations.has(original.receipt.operationId));
          snapshot.operations.set(original.receipt.operationId, original);
        }
      });
      state = snapshot;
      return result;
    } }, clock, () => 'deal-' + ++id);
    const customerId = 'customer-a';
    const create = { operationId: 'create-1', expectedPipelineVersion: 1, title: '企业销售' };
    await assert.rejects(service.create(alice, customerId, { ...create, expectedCloseDate: '2026-02-30' }), errorCode('state_conflict'));
    const receipt = await service.create(alice, customerId, create), dealId = receipt.opportunityId;
    assert.deepEqual(await service.create(alice, customerId, create), receipt);
    await assert.rejects(service.detail(bob, customerId, dealId), errorCode('not_found'));
    await assert.rejects(service.detail(alice, 'other-customer', dealId), errorCode('not_found'));
    assert.equal((await service.detail(alice, customerId, dealId)).opportunity.expectedAmount, null);
    const proposal = { operationId: 'move-proposal', expectedRevision: 1, stageId: 'proposal', reason: '发送报价' };
    await assert.rejects(service.move(alice, customerId, dealId, proposal), errorCode('state_conflict'));
    const update = { operationId: 'change-amount', title: create.title, expectedRevision: 1,
      expectedAmount: { value: '0.00', currency: 'CNY' }, expectedCloseDate: '2026-12-08',
      probabilityOverride: { value: 27, reason: '客户已确认预算' } };
    fields.writeAmount = false;
    await assert.rejects(service.update(alice, customerId, dealId, update), errorCode('denied'));
    fields.writeAmount = true;
    await service.update(alice, customerId, dealId, update);
    assert.deepEqual((await service.detail(alice, customerId, dealId)).opportunity.probability,
      { source: 'manual', value: 27, reason: update.probabilityOverride.reason });
    currentVersion = 2;
    await assert.rejects(service.create(alice, customerId, { ...create, operationId: 'stale-pipeline' }), errorCode('revision_conflict'));
    assert.equal((await service.options(alice, customerId)).pipeline.version, 2);
    await assert.rejects(service.move(alice, customerId, dealId, proposal), errorCode('revision_conflict'));
    await assert.rejects(service.move(alice, customerId, dealId, { ...proposal, expectedRevision: 2, stageId: 'decision' }), errorCode('denied'));
    failReceipt = true;
    await assert.rejects(service.move(alice, customerId, dealId, { ...proposal, expectedRevision: 2 }), /receipt write failed/);
    assert.equal(state.rows.get(dealId).stageId, 'inquiry');
    assert.equal(state.events.length, 1);
    failReceipt = false;
    const moved = await service.move(alice, customerId, dealId, { ...proposal, expectedRevision: 2 });
    const detail = await service.detail(alice, customerId, dealId);
    assert.equal(detail.pipeline.version, 1);
    assert.deepEqual(detail.opportunity.probability, { source: 'stage', value: 30 });
    assert.equal(detail.opportunity.expectedAmount.value, '0.00');
    assert.deepEqual(await service.receipt(alice, customerId, proposal.operationId), { status: 'recorded', receipt: moved });
    assert.deepEqual((await service.timeline(alice, customerId, dealId, {})).entries.map(event => event.stageId), ['proposal', 'inquiry']);
    fields.readAmount = fields.readProbability = false;
    const projected = await service.detail(alice, customerId, dealId);
    assert(!('expectedAmount' in projected.opportunity) && !('probability' in projected.opportunity));
    assert(projected.pipeline.stages.every(stage => !('probability' in stage)));
    assert(!('expectedAmount' in (await service.list(alice, customerId, {})).rows[0]));

    fields.readAmount = fields.readProbability = true;
    const win = { outcome: 'won', operationId: 'won-1', expectedRevision: 3, date: '2026-11-26',
      amount: { value: '8800.00', currency: 'CNY' },
      evidence: { source: '书面采购确认', description: '客户已确认报价和购买计划', verification: 'verified' } };
    await assert.rejects(service.close(alice, customerId, dealId, { ...win, date: '2026-11-25' }), errorCode('state_conflict'));
    await assert.rejects(service.close(alice, customerId, dealId, { ...win, date: '2026-11-27' }), errorCode('state_conflict'));
    await assert.rejects(service.close(alice, customerId, dealId, { ...win, amount: { ...win.amount, value: '0.00' } }), errorCode('state_conflict'));
    failReceipt = true;
    await assert.rejects(service.close(alice, customerId, dealId, win), /receipt write failed/);
    assert.equal(state.closes.size, 0);
    assert.equal(state.rows.get(dealId).status, 'open');
    failReceipt = false;
    const wonReceipt = await service.close(alice, customerId, dealId, win);
    assert.deepEqual(await service.close(alice, customerId, dealId, win), wonReceipt);
    const closed = (await service.detail(alice, customerId, dealId)).opportunity;
    assert.equal(closed.status, 'won');
    const original = (await service.closeHistory(alice, customerId, dealId, {})).entries[0];
    assert.equal(original.id, closed.currentCloseId);
    assert.equal(original.stageName, '方案沟通');
    assert.equal(original.expectedAmount.value, '0.00');
    assert.equal(original.amount.value, '8800.00');
    assert.equal(original.timeZone, 'Asia/Shanghai');
    await assert.rejects(service.update(alice, customerId, dealId, { ...update, operationId: 'edit-closed', expectedRevision: 4 }), errorCode('state_conflict'));
    await assert.rejects(service.move(alice, customerId, dealId, { ...proposal, operationId: 'move-closed', expectedRevision: 4 }), errorCode('state_conflict'));
    fields.readAmount = false;
    const masked = (await service.closeHistory(alice, customerId, dealId, {})).entries[0];
    assert(!('expectedAmount' in masked) && !('amount' in masked));
    fields.readAmount = true;
    const reopen = { operationId: 'reopen-1', expectedRevision: 4, expectedPipelineVersion: 2, stageId: 'new',
      closeId: original.id, basis: 'correction', reason: '需重新核对采购计划' };
    await assert.rejects(service.reopen(alice, customerId, dealId, { ...reopen, closeId: 'other-result' }), errorCode('state_conflict'));
    await assert.rejects(service.reopen(alice, customerId, dealId, { ...reopen, expectedPipelineVersion: 1 }), errorCode('revision_conflict'));
    const reopened = await service.reopen(alice, customerId, dealId, reopen);
    assert.deepEqual(await service.reopen(alice, customerId, dealId, reopen), reopened);
    const open = (await service.detail(alice, customerId, dealId)).opportunity;
    assert.equal(open.status, 'open');
    assert.equal(open.currentCloseId, undefined);
    assert.equal(open.pipelineVersion, 2);
    assert.equal(open.expectedAmount.value, '0.00');
    assert.deepEqual(open.probability, { value: 20, source: 'stage' });
    assert.equal((await service.timeline(alice, customerId, dealId, {})).entries[0].reopenedCloseId, original.id);
    await service.close(alice, customerId, dealId, { outcome: 'lost', operationId: 'lost-1', expectedRevision: 5,
      date: '2026-11-26', reason: '客户取消采购' });
    const history = (await service.closeHistory(alice, customerId, dealId, {})).entries;
    assert.deepEqual(history.map(entry => entry.outcome), ['lost', 'won']);
    assert(!('amount' in history[0]));
    assert.deepEqual(history[1], original);
  });

  await check('HTTP 政策与 OpenAPI 同源；仅 operator/明确权限/原收据路径', async () => {
    const contribution = http.createCrmHttpContribution(), specification = openapi.createCrmOpenApi();
    const registered = cc.registerCoreHttpRoutes([{ manifest, contribution }]);
    assert.equal(registered.ok, true, JSON.stringify(registered.issues));
    assert.equal(contribution.routes.length, Object.keys(http.CRM_HTTP).length);
    assert.equal(Object.values(specification.paths).reduce((sum, methods) => sum + Object.keys(methods).length, 0), contribution.routes.length);
    const settings = ['settings', 'updateSettings', 'receipt'];
    for (const [action, definition] of Object.entries(http.CRM_HTTP)) {
      const route = `/cores/crm/${definition.path}`, requested = route.replace(/:[A-Za-z]+/g, 'test-id');
      const policy = registered.registry.resolve(definition.method, requested, 'operator');
      assert(policy); assert.deepEqual(policy.permissionCodes, [`crm:${definition.resource}:${definition.permission}`]);
      assert.equal(policy.purpose, definition.purpose); assert.equal(policy.startsNewBusiness, definition.startsNewBusiness);
      if (settings.includes(action)) {
        assert.deepEqual(policy.permissionCodes, ['crm:settings:manage']);
        assert.equal(policy.startsNewBusiness, false);
      }
      assert.equal(registered.registry.resolve(definition.method, requested, 'client'), undefined);
      const documented = specification.paths['/api' + route.replace(/:([A-Za-z]+)/g, '{$1}')][definition.method.toLowerCase()];
      assert.equal(documented['x-core-purpose'], policy.purpose);
      assert.deepEqual(documented['x-core-permissions'], policy.permissionCodes);
      if ("binaryResponse" in definition) {
        assert.deepEqual(documented.responses[200].content, { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } });
      }
      if ('body' in definition) {
        const requestSchema = specification.schemas[`crm.${action}.Request`];
        const assertShape = (documented, schema) => {
          assert.deepEqual(Object.keys(documented.properties).sort(), Object.keys(schema.shape).sort());
          assert.deepEqual([...documented.required].sort(), Object.entries(schema.shape)
            .filter(([, value]) => !value.isOptional()).map(([name]) => name).sort());
          assert.equal(documented.additionalProperties, false);
        };
        if (definition.body.shape) assertShape(requestSchema, definition.body);
        else {
          assert.equal(requestSchema.discriminator.propertyName, definition.body.discriminator);
          assert.equal(requestSchema.oneOf.length, definition.body.options.length);
          definition.body.options.forEach((schema, at) => assertShape(requestSchema.oneOf[at], schema));
        }
        if (action === 'updateSettings') {
          assert.equal(definition.body.safeParse({ ...update('spoof'), tenantId: 'tenant-b' }).success, false);
          assert.equal(definition.body.safeParse({ ...update('bad-zone'), timeZone: 'Invalid/Nowhere' }).success, false,
            'OpenAPI 结构转换不能删除运行时 refine');
        }
      }
    }
    assert.equal(registered.registry.resolve('DELETE', '/cores/crm/settings', 'operator'), undefined);
    assert.equal(registered.registry.resolve('GET', '/cores/crm/unregistered', 'operator'), undefined);
  });
  await check('当前物理观察纳入联系人关系与原收据；缺表保持不可用', async () => {
    const queries = [];
    const observation = await api.readCrmPhysicalData({ $queryRaw: async statement => {
      assert.match(statement.sql, /information_schema/);
      queries.push(statement.values);
      return [];
    } });
    assert.equal(observation, undefined);
    assert.equal(queries.length, 5);
    for (const tables of queries) {
      assert(tables.includes('crm_customers'));
      assert(tables.includes('crm_contact_relations'));
      assert(tables.includes('crm_contact_operations'));
      assert(tables.includes('crm_contact_points'));
      assert(tables.includes('crm_contact_preference_events'));
      assert(tables.includes('crm_contact_point_operations'));
      assert(tables.includes('crm_attachment_bindings'));
      assert(tables.includes('crm_attachment_detach_operations'));
      assert(tables.includes('crm_customer_shares'));
      assert(tables.includes('crm_customer_share_operations'));
      assert(tables.includes('crm_pipeline_publications'));
      assert(tables.includes('crm_opportunities'));
      assert(tables.includes('crm_opportunity_stage_events'));
      assert(tables.includes('crm_opportunity_operations'));
      assert(tables.includes('crm_opportunity_close_results'));
    }
  });
  await check('标准包声明、迁移摘要与内存归档闭合；私有资料不入包', async () => {
    const packaging = load('@rental-os/core-contracts/package'), archive = load('@rental-os/core-contracts/archive');
    const source = { repository: 'https://github.com/JinPen-G/Zelo', commit: 'bdf4956b79e18b37d6d2cc3ce184b49ba8c5cee7' };
    const generated = new Map([
      ['core.manifest.json', JSON.stringify(manifest)], ['openapi.json', JSON.stringify(openapi.createCrmOpenApi())],
      ['CORE_GUIDE.md', cc.renderCoreGuide(manifest, fs.readFileSync(path.join(root, 'packages/core-contracts/README.md'), 'utf8'), source)]
    ]);
    const files = new Map();
    for (const name of packaging.corePackageFiles(manifest)) {
      const absolute = path.join(root, 'packages/crm-core', name).split(path.sep).join('/');
      const bytes = generated.get(name) ?? build.outputs.get(absolute) ?? fs.readFileSync(absolute);
      files.set(name, Buffer.from(bytes));
    }
    const inspected = packaging.inspectCorePackageFiles(files, { platform: '0.3.0', contract: '0.1.1', node: '22.12.0', capabilities: {} });
    assert.equal(inspected.ok, true, JSON.stringify(inspected.issues));
    assert(![...files.keys()].some(name => /^(?:docs|node_modules|test)\//.test(name)));
    const packed = archive.createCoreArchive(files), unpacked = archive.readCoreArchive(packed.bytes, packed.sha256);
    assert.deepEqual([...unpacked.files.keys()].sort(), [...files.keys()].sort());
    const altered = new Map(files); altered.set('migrations/001-crm.sql', Buffer.from('different migration'));
    assert.equal(packaging.inspectCorePackageFiles(altered).ok, false, '迁移字节变化必须拒绝');
  });
  console.log(JSON.stringify({ status: 'passed', groups, compiledPackages: build.stages.length,
    emittedFiles: build.outputs.size, diskOutputs: 0, database: 'offline-storage-transport-only' }));
}

run().catch(error => { console.error(error.stack); process.exitCode = 1; })
  .finally(() => { assert.equal(fs.existsSync(temporary), false, '本测试不得留下临时产物'); });
