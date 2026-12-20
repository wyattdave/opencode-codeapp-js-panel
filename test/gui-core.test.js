const assert = require('node:assert/strict');
const test = require('node:test');
const commands = require('../commands');
const { operations, formInput } = require('../gui/controls');
const { requiredInputsMet, runsFromButton } = require('../gui/action-state');
const { createRunner } = require('../gui/runner');
const { pruneRestoredPanel, sessionWorkspaceKey } = require('../gui/restore');

test('panel exposes every CAP operation and converts optional form fields correctly', () => {
  assert.deepEqual(operations.map((operation) => operation.name).sort(), [...commands.names].sort());
  const input = formInput({ displayName: 'Project', pluralName: '', fields: 'Title:text\n\nStatus:choice:New|Active\n', debugger: false });
  assert.deepEqual(input, { displayName: 'Project', fields: ['Title:text', 'Status:choice:New|Active'], debugger: false });
  for (const name of ['import', 'change-environment', 'add-flow', 'add-dataverse', 'add-connector']) {
    assert.ok(operations.find((operation) => operation.name === name).fields.some((field) => field.resource && field.required));
  }
  assert.ok(operations.find((operation) => operation.name === 'add-flow').fields.some((field) => field.key === 'flowId' && !field.resource));
  assert.ok(operations.find((operation) => operation.name === 'skills').fields.some((field) => field.resource === 'skills'));
  assert.equal(runsFromButton(operations.find((operation) => operation.name === 'setup')), true);
  assert.equal(runsFromButton(operations.find((operation) => operation.name === 'import')), false);
  assert.equal(requiredInputsMet(operations.find((operation) => operation.name === 'import'), {}), false);
  assert.equal(requiredInputsMet(operations.find((operation) => operation.name === 'import'), { app: 'app-1' }), true);
});

test('GUI runner scopes every RPC to the selected server and directory and unwraps responses', async () => {
  const calls = [];
  const responses = [];
  const Server = {
    RpcAsync: async (...args) => {
      calls.push(args);
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next;
    },
  };
  let target = { server: 'local', directory: 'C:/dev/new-code-app' };
  const runner = createRunner(Server, () => target);

  responses.push({ ok: true, json: 'done' });
  assert.equal(await runner.execute('sign-in', {}), 'done');
  assert.deepEqual(calls.at(-1), ['codeapp-js', 'execute', { name: 'sign-in', input: {} }, { server: 'local', directory: 'C:/dev/new-code-app' }]);

  responses.push({ ok: true, json: { completed: true } });
  assert.equal(await runner.execute('setup', { appDisplayName: 'Example' }), '{\n  "completed": true\n}');
  assert.deepEqual(calls.at(-1), ['codeapp-js', 'execute', { name: 'setup', input: { appDisplayName: 'Example' } }, { server: 'local', directory: 'C:/dev/new-code-app' }]);

  target = { server: 'remote', directory: 'C:/dev/other' };
  responses.push({ ok: true, json: [{ value: 'env-1', label: 'Env', detail: 'Detail' }] });
  assert.deepEqual(await runner.list('environments'), [{ value: 'env-1', label: 'Env', detail: 'Detail' }]);
  assert.deepEqual(calls.at(-1), ['codeapp-js', 'list', { kind: 'environments' }, { server: 'remote', directory: 'C:/dev/other' }]);

  responses.push({ ok: true, text: JSON.stringify([{ value: 'app-1', label: 'App', detail: '' }]) });
  assert.deepEqual(await runner.list('apps', { environment: 'env-1' }), [{ value: 'app-1', label: 'App', detail: '' }]);
  assert.deepEqual(calls.at(-1), ['codeapp-js', 'list', { kind: 'apps', environment: 'env-1' }, { server: 'remote', directory: 'C:/dev/other' }]);

  responses.push({ ok: true, json: { isCodeApp: true } });
  assert.deepEqual(await runner.project(), { isCodeApp: true });
  assert.deepEqual(calls.at(-1), ['codeapp-js', 'project', {}, { server: 'remote', directory: 'C:/dev/other' }]);

  responses.push({ ok: true, json: { not: 'an array' } });
  await assert.rejects(runner.list('apps'), /Unexpected response/);
  responses.push({ ok: true, json: 'not json at all' });
  await assert.rejects(runner.list('apps'), /Unexpected response/);
  responses.push({ ok: true, json: 'plain string' });
  await assert.rejects(runner.project(), /Unexpected response/);

  for (const [response, pattern] of [
    [{ ok: false, status: 500, json: { error: { message: 'boom' } }, text: '' }, /boom/],
    [{ ok: false, status: 400, json: { message: 'bad request' }, text: '' }, /bad request/],
    [{ ok: false, status: 500, error: 'offline', text: '' }, /offline/],
    [{ ok: false, status: 503, text: 'service down' }, /service down/],
    [{ ok: false, status: 500, text: '' }, /Request failed \(500\)/],
  ]) {
    responses.push(response);
    await assert.rejects(runner.execute('deploy', {}), pattern);
  }
  responses.push(new Error('network down'));
  await assert.rejects(runner.execute('deploy', {}), /network down/);

  const beforeMissing = calls.length;
  target = { server: 'local', directory: '   ' };
  await assert.rejects(runner.execute('setup', {}), /Choose a project folder first/);
  assert.equal(calls.length, beforeMissing, 'missing directory never reaches the server');
  target = { server: undefined, directory: 'C:/prechat' };
  responses.push({ ok: true, json: 'ok' });
  assert.equal(await runner.execute('sign-in', {}), 'ok');
  assert.deepEqual(calls.at(-1), ['codeapp-js', 'execute', { name: 'sign-in', input: {} }, { directory: 'C:/prechat' }]);
});

test('restored Code App tabs are pruned only in verified non-Code-App folders', async () => {
  const stored = new Map();
  const closed = [];
  const storedCalls = [];
  const Layout = {
    StoredPanels: (sessionId) => { storedCalls.push(sessionId); return stored.get(sessionId) || []; },
    ClosePanel: (id, options) => closed.push([id, options.sessionId]),
  };
  const calls = [];
  let response = { ok: true, json: { isCodeApp: false } };
  const Server = {
    RpcAsync: async (...args) => {
      calls.push(args);
      if (response instanceof Error) throw response;
      return response;
    },
  };
  const session = { id: 'cap', serverId: 'local', directory: 'C:/apps/real-code-app' };
  stored.set('cap', ['codeapp-js:panel', 'codeapp-js:controls', 'other-plugin:panel']);
  await pruneRestoredPanel({ Layout, Server }, session, new Set());
  assert.deepEqual(calls, [['codeapp-js', 'project', {}, { server: 'local', directory: 'C:/apps/real-code-app' }]], 'checks the server of the session, not the CLI checkout');
  assert.deepEqual(closed, [['codeapp-js:panel', 'cap'], ['codeapp-js:controls', 'cap']], 'removes only this plugin tabs in a non-Code-App project');

  closed.length = 0;
  calls.length = 0;
  response = { ok: true, json: { isCodeApp: true } };
  await pruneRestoredPanel({ Layout, Server }, session, new Set());
  assert.deepEqual(closed, [], 'keeps tabs in a Code App project');
  assert.equal(calls.length, 1);

  closed.length = 0;
  calls.length = 0;
  await pruneRestoredPanel({ Layout, Server }, session, new Set([sessionWorkspaceKey(session)]));
  assert.deepEqual(closed, [], 'never prunes a tab the user explicitly opened');
  assert.equal(calls.length, 0, 'explicitly opened workspace needs no RPC');

  // A tab opened while the project check is in flight is left alone.
  response = { ok: true, json: { isCodeApp: false } };
  let release;
  Server.RpcAsync = () => new Promise((resolve) => { release = resolve; });
  const explicitlyOpened = new Set();
  const gate = pruneRestoredPanel({ Layout, Server }, session, explicitlyOpened);
  assert.equal(typeof release, 'function');
  explicitlyOpened.add(sessionWorkspaceKey(session));
  release({ ok: true, json: { isCodeApp: false } });
  await gate;
  assert.deepEqual(closed, [], 'tabs closed after explicit open check are kept');

  closed.length = 0;
  calls.length = 0;
  stored.set('cap', []);
  await pruneRestoredPanel({ Layout, Server }, session, new Set());
  assert.equal(calls.length, 0, 'no restored ids means no work and no rpc');

  stored.set('cap', ['codeapp-js:panel']);
  response = new Error('offline');
  Server.RpcAsync = async () => { throw response; };
  await pruneRestoredPanel({ Layout, Server }, session, new Set());
  assert.deepEqual(closed, [], 'errors leave the layout untouched instead of guessing');

  response = { ok: false, status: 500, error: 'offline' };
  Server.RpcAsync = async () => response;
  await pruneRestoredPanel({ Layout, Server }, session, new Set());
  assert.deepEqual(closed, [], 'failed project checks are not proof of an ordinary project');

  stored.set('draft', ['codeapp-js:panel']);
  await pruneRestoredPanel({ Layout, Server }, { id: 'draft', serverId: 'local' }, new Set());
  assert.equal(calls.length, 0, 'drafts without a location are ignored');

  stored.set('legacy', ['panel']);
  response = { ok: true, json: { isCodeApp: false } };
  Server.RpcAsync = async () => response;
  await pruneRestoredPanel({ Layout, Server }, { id: 'legacy', serverId: 'local', directory: 'C:/apps/legacy' }, new Set());
  assert.deepEqual(closed, [['panel', 'legacy']], 'legacy raw tab ids are still pruned');
});
