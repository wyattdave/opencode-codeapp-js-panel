const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const commands = require('../commands');
const { setupWorkspace } = require('../workspace');

test('all requested operations are registered and dispatch to Power Apps functions', async () => {
  const installed = new Map();
  const tools = new Map();
  const messages = [];
  let rpc;
  const { default: plugin } = await import('../index.mjs');
  await plugin.setup({
    location: { directory: 'test-project' },
    agent: { transform: async (fn) => fn({ get: () => undefined, update: (_id, update) => update({ permissions: [] }) }) },
    skill: { transform: async (fn) => fn({ get: () => undefined, add: () => {} }) },
    rpc: { register: async (definition, handlers) => { rpc = { definition, handlers }; } },
    command: { transform: async (fn) => fn({ add: (definition) => installed.set(definition.name, definition) }) },
    tool: { transform: async (fn) => fn({
      namespace: () => {},
      add: (definition) => tools.set(definition.name, definition),
    }) },
    session: { synthetic: async (message) => messages.push(message) },
  });
  for (const name of commands.names) {
    assert.ok(installed.has(`cap-${name}`));
    assert.ok(tools.has(name.replaceAll('-', '_')));
  }
  assert.equal(tools.get('add_dataverse').input.required[0], 'table');
  assert.equal(tools.get('setup').options.namespace, 'cap');
  assert.equal(tools.get('skills').options.permission, 'cap_read');
  assert.equal(tools.get('change_account').options.permission, 'cap_mutation');
  assert.equal(tools.get('sign_out').options.permission, 'cap_mutation');
  assert.deepEqual(tools.get('debugger').input.properties, {});
  assert.ok(tools.get('setup').input.properties.environment);
  assert.ok(tools.get('create_table').input.properties.schemaName);
  assert.deepEqual(tools.get('create_table').input.properties.ownershipType.enum, ['UserOwned', 'OrganizationOwned']);
  assert.deepEqual(rpc.definition.methods.execute.input.properties.name.enum.slice().sort(), commands.names.slice().sort());
  await installed.get('cap-list-mockups').execute({ sessionID: 'test', prompt: { text: '' } });
  assert.equal(messages[0].sessionID, 'test');
  assert.equal(rpc.definition.id, 'codeapp-js');
  assert.deepEqual(await rpc.handlers.list({ kind: 'mockups' }), []);
  assert.equal(await rpc.handlers.execute({ name: 'list-mockups', input: {} }), '[]');
  await assert.rejects(rpc.handlers.execute({ name: 'unknown', input: {} }), /Unknown CAP operation/);
});

test('slash arguments route environment, fields, and deployment debugger correctly', async () => {
  const calls = [];
  const fake = {
    capDeploy: async (input) => { calls.push(['deploy', input]); return { appId: '1' }; },
    capDataverse: async (...args) => { calls.push(['dataverse', ...args]); },
    createDataverseTable: async (...args) => { calls.push(['table', ...args]); },
    capEnvironment: async (...args) => { calls.push(['environment', ...args]); },
  };
  await commands.execute('deploy', commands.argumentsFor('deploy', '--debugger --environment env-1'), '/app', fake);
  await commands.execute('add-dataverse', commands.argumentsFor('add-dataverse', 'account --environment env-1'), '/app', fake);
  await commands.execute('create-table', commands.argumentsFor('create-table', '--display-name Project --field "Status:choice:New|Active"'), '/app', fake);
  assert.deepEqual(calls[0][1], { cwd: '/app', debugger: true, passthroughArgs: ['--non-interactive', '--environment-id', 'env-1'] });
  assert.equal(calls[1][1], 'account');
  assert.equal(calls[1][2].namedArgs.environment, 'env-1');
  assert.equal(calls[1][2].preserveGeneratedArtifacts, true);
  assert.deepEqual(calls[2][1].fields, [{ displayName: 'Status', type: 'choice', options: 'New|Active' }]);
  fake.listEnvironments = async () => [{ name: 'env-3' }];
  assert.deepEqual(await commands.execute('change-environment', {}, '/app', fake), [{ name: 'env-3' }]);
  assert.throws(() => commands.argumentsFor('deploy', '--unrecognized'), /Unknown option/);
});

test('setup retains existing OpenCode agent and optional skill, and bundles Code App runtime', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'cap-opencode-'));
  try {
    const agentPath = path.join(cwd, '.opencode', 'agents', 'codeapp.md');
    const skillPath = path.join(cwd, '.opencode', 'skills', 'start', 'SKILL.md');
    await fs.mkdir(path.dirname(agentPath), { recursive: true });
    await fs.mkdir(path.dirname(skillPath), { recursive: true });
    await fs.writeFile(agentPath, 'my instructions');
    await fs.writeFile(skillPath, 'my skill');
    await fs.mkdir(path.join(cwd, 'dist'), { recursive: true });
    await fs.writeFile(path.join(cwd, 'dist', 'index.js'), 'my app');
    const result = await setupWorkspace({ cwd, appDisplayName: 'Test', skills: true });
    assert.equal(result.agentCreated, false);
    assert.equal(await fs.readFile(agentPath, 'utf8'), 'my instructions');
    assert.equal(await fs.readFile(skillPath, 'utf8'), 'my skill');
    assert.equal(await fs.readFile(path.join(cwd, 'dist', 'index.js'), 'utf8'), 'my app');
    assert.ok((await fs.stat(path.join(cwd, 'dist', 'codeapp.js'))).isFile());
    assert.equal(JSON.parse(await fs.readFile(path.join(cwd, 'power.config.json'), 'utf8')).appDisplayName, 'Test');
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('setup creates a V2 agent from the bundled instructions without enabling skills by default', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'cap-opencode-agent-'));
  try {
    const result = await setupWorkspace({ cwd, appDisplayName: 'Example' });
    const agent = await fs.readFile(result.agentPath, 'utf8');
    assert.match(agent, /^---\ndescription:.*\nmode: primary\npermissions:/);
    assert.match(agent, /You are an expert AI coding agent specializing in Microsoft Power Platform CodeApps/);
    assert.match(agent, /action: cap_mutation/);
    assert.equal(result.defaultAgent, 'codeapp');
    assert.equal(JSON.parse(await fs.readFile(result.openCodeConfigPath, 'utf8')).default_agent, 'codeapp');
    assert.deepEqual(result.skills, []);
    await assert.rejects(fs.access(path.join(cwd, '.opencode', 'skills')));
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('setup sets the default agent while preserving JSONC comments and unrelated settings', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'cap-opencode-config-'));
  try {
    const configPath = path.join(cwd, 'opencode.jsonc');
    await fs.writeFile(configPath, '{\n  // Keep this model\n  "model": "provider/model",\n  "plugins": ["custom-plugin"],\n  "default_agent": "build",\n}\n');
    const result = await setupWorkspace({ cwd });
    const content = await fs.readFile(configPath, 'utf8');
    assert.equal(result.openCodeConfigPath, configPath);
    assert.match(content, /\/\/ Keep this model/);
    const config = require('jsonc-parser').parse(content);
    assert.equal(config.default_agent, 'codeapp');
    assert.equal(config.model, 'provider/model');
    assert.deepEqual(config.plugins, ['custom-plugin']);
    await setupWorkspace({ cwd });
    assert.equal(await fs.readFile(configPath, 'utf8'), content);
  } finally { await fs.rm(cwd, { recursive: true, force: true }); }
});

test('setup updates a higher-precedence .opencode config, leaving root config intact', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'cap-opencode-nested-'));
  try {
    await fs.mkdir(path.join(cwd, '.opencode'));
    await fs.writeFile(path.join(cwd, 'opencode.json'), '{"model":"keep"}');
    await fs.writeFile(path.join(cwd, '.opencode', 'opencode.json'), '{"default_agent":"build","commands":{}}');
    const result = await setupWorkspace({ cwd });
    assert.equal(result.openCodeConfigPath, path.join(cwd, '.opencode', 'opencode.json'));
    assert.equal(JSON.parse(await fs.readFile(result.openCodeConfigPath, 'utf8')).default_agent, 'codeapp');
    assert.equal(await fs.readFile(path.join(cwd, 'opencode.json'), 'utf8'), '{"model":"keep"}');
  } finally { await fs.rm(cwd, { recursive: true, force: true }); }
});

test('setup refuses to overwrite malformed OpenCode config', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'cap-opencode-invalid-'));
  try {
    const configPath = path.join(cwd, 'opencode.jsonc');
    await fs.writeFile(configPath, '{broken');
    await assert.rejects(setupWorkspace({ cwd }), /invalid OpenCode config/);
    assert.equal(await fs.readFile(configPath, 'utf8'), '{broken');
  } finally { await fs.rm(cwd, { recursive: true, force: true }); }
});

test('resource lists normalize identifiers for searchable selectors without mutating resources', async () => {
  const resources = require('../resources');
  const calls = [];
  const api = {
    listEnvironments: async (options) => { calls.push(options); return [{ name: 'env-1', displayName: 'Development', dynamicsUrl: 'https://dev.crm.dynamics.com' }]; },
    listPowerPlatformResources: async (kind, options) => {
      calls.push([kind, options]);
      return {
        tables: [{ LogicalName: 'account', DisplayName: { UserLocalizedLabel: { Label: 'Account' } } }],
        connectors: [{ name: 'shared_sharepointonline', displayName: 'SharePoint' }],
        flows: [{ workflowId: 'flow-1', name: 'Approval' }],
        apps: [{ id: 'app-1', displayName: 'Inventory' }],
      }[kind];
    },
  };
  assert.deepEqual(await resources.list('environments', { cloud: 'us' }, '/app', api), [{ value: 'env-1', label: 'Development', detail: 'https://dev.crm.dynamics.com' }]);
  for (const [kind, value] of [['tables', 'account'], ['connectors', 'shared_sharepointonline'], ['flows', 'flow-1'], ['apps', 'app-1']]) {
    const options = await resources.list(kind, { environment: 'env-1' }, '/app', api);
    assert.equal(options[0].value, value);
    assert.deepEqual(calls.at(-1), [kind, { cwd: '/app', environment: 'env-1' }]);
  }
  await assert.rejects(resources.list('unknown', {}, '/app', api), /Unknown resource kind/);
});

test('plugin requests run serially and a failure does not block subsequent requests', async () => {
  const { exclusive } = require('../queue');
  const calls = [];
  let release;
  const first = exclusive(async () => {
    calls.push('first');
    await new Promise((resolve) => { release = resolve; });
    throw new Error('expected failure');
  });
  const failed = assert.rejects(first, /expected failure/);
  const second = exclusive(async () => { calls.push('second'); return 2; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['first']);
  release();
  await failed;
  assert.equal(await second, 2);
  assert.deepEqual(calls, ['first', 'second']);
});

test('sign-in uses authentication without requiring app configuration', async () => {
  const calls = [];
  const api = { capAuth: async (...args) => { calls.push(args); return { authenticated: true }; } };
  assert.deepEqual(await commands.execute('sign-in', { cloud: 'us' }, 'C:/dev/new-code-app', api), { authenticated: true });
  assert.deepEqual(calls, [[[], { cwd: 'C:/dev/new-code-app', namedArgs: { cloud: 'us' } }]]);
});

test('workspace inspection detects bundled Code App config without touching other files', async () => {
  const workspace = require('../workspace.js');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'cap-inspect-'));
  try {
    assert.deepEqual(await workspace.inspectWorkspace(temp), { isCodeApp: false }, 'ordinary project');
    await fs.writeFile(path.join(temp, 'power.config.json'), '{}');
    assert.deepEqual(await workspace.inspectWorkspace(temp), { isCodeApp: true }, 'root power.config.json');
    const nested = path.join(temp, 'setup');
    await fs.mkdir(nested);
    await fs.unlink(path.join(temp, 'power.config.json'));
    await fs.writeFile(path.join(nested, 'power.config.json'), '{}');
    assert.deepEqual(await workspace.inspectWorkspace(temp), { isCodeApp: true }, 'setup/power.config.json');
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

