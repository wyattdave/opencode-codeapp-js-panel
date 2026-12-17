const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { after, test } = require('node:test');

const originalTask = global.task;
const originalModuleLoad = Module._load;
const guiDirectory = path.resolve(__dirname, '..', 'gui') + path.sep;

after(() => {
  global.task = originalTask;
  Module._load = originalModuleLoad;
});

function createSignal() {
  let version = 0;
  const listeners = new Set();
  return {
    Version: () => version,
    Fire: (...args) => {
      version += 1;
      [...listeners].forEach((listener) => listener(...args));
    },
    Connect: (listener) => {
      listeners.add(listener);
      return { Disconnect: () => listeners.delete(listener) };
    },
    Once: (listener) => {
      const connection = {
        Disconnect: () => {
          listeners.delete(wrapped);
          connection.disconnect = () => {};
        },
      };
      const wrapped = (...args) => {
        listeners.delete(wrapped);
        listener(...args);
      };
      listeners.add(wrapped);
      return connection;
    },
  };
}

function createEditor(initial = '') {
  let text = String(initial ?? '');
  let version = 0;
  const changed = createSignal();
  return {
    Text: () => text,
    SetText: (next) => {
      const value = String(next ?? '');
      if (text === value) return;
      text = value;
      version += 1;
      changed.Fire(text);
    },
    Version: () => version,
    Focus: () => {},
    Blur: () => {},
    Changed: changed,
  };
}

function createStore(defaultValue) {
  let value = JSON.parse(JSON.stringify(defaultValue));
  let version = 0;
  const changed = createSignal();
  return {
    Get: () => value,
    Set: (next) => {
      const serialized = JSON.stringify(next);
      if (serialized === JSON.stringify(value)) return;
      value = JSON.parse(serialized);
      version += 1;
      changed.Fire(value);
    },
    Version: () => version,
    Changed: changed,
  };
}

function node(kind, props, children) {
  const flat = [];
  const collect = (items) => {
    if (!Array.isArray(items)) return;
    items.forEach((item) => {
      if (Array.isArray(item)) collect(item);
      else if (item !== null && item !== undefined && item !== false) flat.push(item);
    });
  };
  collect(children);
  return { kind, ...props, children: flat };
}

const uiMock = {
  box: (props, children) => node('box', props || {}, children),
  col: (props, children) => node('col', props || {}, children),
  row: (props, children) => node('row', props || {}, children),
  text: (value, ...styles) => node('text', Object.assign({}, ...styles, { value: String(value) }), []),
  button: (props) => node('button', props || {}, []),
  divider: (props) => node('divider', props || {}, []),
  loader: (props) => node('loader', props || {}, []),
  field: (props) => node('field', props || {}, []),
  listbox: (props, children) => node('listbox', props || {}, children),
  option: (props, children) => node('option', props || {}, children),
  checkbox: (props) => node('checkbox', props || {}, []),
};

function createView() {
  const memos = [];
  return {
    dark: false,
    reducedMotion: false,
    memos,
    Memo: (key, version, build) => {
      memos.push({ key, version });
      return build();
    },
    Handler: (callback) => callback,
  };
}

function walk(value, visit) {
  if (Array.isArray(value)) {
    value.forEach((item) => walk(item, visit));
    return;
  }
  if (!value || typeof value !== 'object' || !value.kind) return;
  visit(value);
  walk(value.children, visit);
}

function findAll(root, predicate) {
  const matches = [];
  walk(root, (current) => {
    if (predicate(current)) matches.push(current);
  });
  return matches;
}

function texts(root) {
  return findAll(root, (current) => current.kind === 'text').map((current) => current.value);
}

function findButton(root, text) {
  return findAll(root, (current) => current.kind === 'button' && (current.text === text || current.label === text))[0];
}

function findField(root, label) {
  return findAll(root, (current) => current.kind === 'field' && current.label === label)[0];
}

function findCheckbox(root, text) {
  return findAll(root, (current) => current.kind === 'checkbox' && current.text === text)[0];
}

function findOption(root, label) {
  return findAll(root, (current) => current.kind === 'option' && current.label === label)[0];
}

function findRegion(root, label) {
  return findAll(root, (current) => current.role === 'region' && current.label === label)[0];
}

function createHost(options = {}) {
  const host = {
    taskError: null,
    storeDefaults: options.storeDefaults || {},
    stores: new Map(),
  };
  const pending = [];

  const tick = async (rounds = 10) => {
    for (let i = 0; i < rounds; i += 1) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
  };

  host.task = {
    signal: new AbortController().signal,
    spawn: (callback, ...args) => {
      const result = Promise.resolve().then(() => callback(...args));
      const tracked = result
        .then(() => {}, (error) => {
          host.taskError = error;
        })
        .finally(() => {
          const index = pending.indexOf(tracked);
          if (index >= 0) pending.splice(index, 1);
        });
      pending.push(tracked);
      return result;
    },
    defer: (callback, ...args) => host.task.spawn(callback, ...args),
    delay: (seconds, callback, ...args) => host.task.spawn(callback, ...args),
    wait: async () => 0,
    cancel: () => {},
  };

  host.flush = async () => {
    await tick(30);
    if (host.taskError) {
      const error = host.taskError;
      host.taskError = null;
      throw error;
    }
  };

  host.settle = async () => {
    for (let guard = 0; guard < 50; guard += 1) {
      await tick(10);
      if (!pending.length) break;
      await Promise.all(pending.slice());
    }
    await tick(5);
    if (host.taskError) {
      const error = host.taskError;
      host.taskError = null;
      throw error;
    }
  };

  const storeService = {
    Value: (name, defaultValue) => {
      if (!host.stores.has(name)) host.stores.set(name, createStore(host.storeDefaults[name] ?? defaultValue));
      return host.stores.get(name);
    },
  };
  host.store = (name) => host.stores.get(name);

  const sessions = {
    routed: options.routed ?? null,
    byId: new Map((options.sessions || []).map((session) => [session.id, session])),
    Changed: createSignal(),
    RoutedChanged: createSignal(),
    Get: (id) => sessions.byId.get(id) || null,
    Routed: () => sessions.routed,
  };
  host.sessions = sessions;
  host.setRouted = (session) => {
    sessions.routed = session;
    sessions.RoutedChanged.Fire(session);
  };

  host.serverHandler = options.rpc || (async () => ({ ok: true, json: 'ok' }));
  const server = {
    calls: [],
    RpcAsync: async (...args) => {
      server.calls.push(args);
      return host.serverHandler(...args);
    },
  };
  host.server = server;

  const dialog = {
    calls: [],
    results: [],
    ConfirmAsync: async (opts) => {
      dialog.calls.push(opts);
      if (dialog.results.length) return dialog.results.shift();
      return true;
    },
  };
  host.dialog = dialog;

  const layout = {
    stored: new Map(Object.entries(options.layoutStored || {})),
    states: new Map(),
    opened: [],
    closed: [],
    StoredPanels: (sessionId) => layout.stored.get(sessionId) || [],
    ClosePanel: (id, opts) => layout.closed.push([id, opts && opts.sessionId]),
    OpenPanel: (id, opts) => layout.opened.push([id, opts]),
    PanelState: (id, sessionId) => layout.states.get(`${sessionId}:${id}`) || 'closed',
  };
  host.layout = layout;

  const workspace = {
    pickResults: [],
    pickCalls: [],
    openFileCalls: [],
    PickDirectoryAsync: async (opts) => {
      workspace.pickCalls.push(opts);
      return typeof options.pickDirectory === 'function'
        ? options.pickDirectory(opts)
        : (workspace.pickResults.shift() ?? null);
    },
    OpenFile: (...args) => workspace.openFileCalls.push(args),
  };
  host.workspace = workspace;

  const system = {
    revealCalls: [],
    openPaths: [],
    revealError: null,
    openPathResult: true,
    Reveal: (target) => {
      system.revealCalls.push(target);
      if (system.revealError) throw system.revealError;
    },
    OpenPath: (target) => {
      system.openPaths.push(target);
      return system.openPathResult;
    },
  };
  host.system = system;

  const registrations = {
    slots: [],
    commands: [],
    menuItems: [],
    panels: [],
    settingsPages: [],
  };
  host.registrations = registrations;

  const services = {
    Sessions: sessions,
    Server: server,
    Store: storeService,
    Dialog: dialog,
    Layout: layout,
    Workspace: workspace,
    System: system,
  };

  host.ctx = {
    id: 'codeapp-js',
    half: 'window',
    contract: '1.21',
    options: {},
    CreateSignal: createSignal,
    CreateEditor: createEditor,
    GetService: (name) => services[name],
    AddSlot: (spec) => registrations.slots.push(spec),
    AddCommand: (spec) => registrations.commands.push(spec),
    AddMenuItem: (spec) => registrations.menuItems.push(spec),
    AddPanel: (spec) => registrations.panels.push(spec),
    AddSettingsPage: (spec) => registrations.settingsPages.push(spec),
  };

  host.command = (id) => registrations.commands.find((command) => command.id === id);

  if (options.setup !== false) {
    const previousTask = global.task;
    global.task = host.task;
    const pluginMock = {
      defineWindow: (setup) => ({ kind: 'window', setup }),
    };
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(guiDirectory)) delete require.cache[key];
    }
    Module._load = function loadMock(request, parent, isMain) {
      if (request === '@opencode/plugin') return pluginMock;
      if (request === '@opencode/ui') return uiMock;
      return originalModuleLoad.call(this, request, parent, isMain);
    };
    try {
      let half;
      try {
        half = require('../gui/init.js');
      } finally {
        Module._load = originalModuleLoad;
      }
      half.setup(host.ctx);
    } catch (error) {
      global.task = previousTask;
      throw error;
    }
    host.restoreTask = () => {
      if (global.task === host.task) global.task = previousTask;
    };
  }

  return host;
}

function createSession(line) {
  return { id: `session-${line}`, serverId: `server-${line}`, directory: `C:/apps/${line}` };
}

function panelProps(session) {
  return {
    sessionId: session.id,
    directory: session.directory,
    active: true,
    placement: 'side',
    width: 420,
    height: 800,
  };
}

function restoreTaskOnFinish(host, t) {
  t.after(() => host.restoreTask && host.restoreTask());
}

test('GUI manifest and package exports declare the contract 1.21 direct-load plugin', () => {
  const pkg = require('../package.json');
  const toml = fs.readFileSync(path.join(__dirname, '..', 'gui', 'plugin.toml'), 'utf8');
  const value = (key) => {
    const match = toml.match(new RegExp(`^${key}\\s*=\\s*"([^"]+)"`, 'm'));
    return match && match[1];
  };
  assert.equal(pkg.version, '1.2.0');
  assert.equal(pkg.exports['./gui-experimental'], './gui/plugin.toml');
  assert.ok(pkg.files.includes('gui'));
  assert.equal(pkg.dependencies['@opencode/plugin'], '2.6.0');
  assert.equal(pkg.devDependencies['solid-js'], undefined);
  assert.equal(pkg.devDependencies.vite, undefined);
  assert.equal(pkg.scripts.build, undefined);
  assert.equal(pkg.type, undefined);
  assert.equal(value('id'), 'codeapp-js');
  assert.equal(value('version'), pkg.version);
  assert.equal(value('contract'), '1.21');
  assert.equal(value('license'), 'MIT');
  assert.match(toml, /^#:schema\s+\.\.\/node_modules\/@opencode\/plugin\/gui-experimental\/plugin\.schema\.json$/m);
  assert.match(toml, /capabilities\s*=\s*\["server-write"\]/);
  assert.match(toml, /\[\[stores\]\]\s*\r?\nname = "bar"\s*\r?\nscope = "global"/);
  assert.match(toml, /\[\[stores\]\]\s*\r?\nname = "workspace"\s*\r?\nscope = "global"/);
  const schemaPath = path.join(__dirname, '..', 'node_modules', '@opencode', 'plugin', 'gui-experimental', 'plugin.schema.json');
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
  const idPattern = new RegExp(schema.properties.id.pattern);
  const versionPattern = new RegExp(schema.properties.version.pattern);
  const contractPattern = new RegExp(schema.properties.contract.pattern);
  assert.match(value('id'), idPattern);
  assert.match(value('version'), versionPattern);
  assert.match(value('contract'), contractPattern);
});

test('launcher drawer remembers folders, validates manual paths, hides and restores the bar', async (t) => {
  const host = createHost();
  restoreTaskOnFinish(host, t);
  const { registrations, store } = host;
  assert.equal(registrations.slots.length, 1);
  assert.equal(registrations.slots[0].id, 'launcher');
  assert.equal(registrations.slots[0].at, 'window.bottom');
  assert.deepEqual(registrations.commands.map((command) => command.id), ['controls', 'show-bar']);
  assert.equal(registrations.menuItems[0].menu, 'session.panel');
  assert.equal(registrations.menuItems[0].id, 'panel');
  assert.equal(registrations.panels.length, 1);
  assert.equal(registrations.panels[0].id, 'panel');
  assert.equal(registrations.panels[0].title, 'Code App');
  assert.equal(registrations.settingsPages.length, 1);
  assert.equal(registrations.settingsPages[0].id, 'codeapp');
  assert.equal(registrations.settingsPages[0].title, 'Code App');
  assert.equal(registrations.settingsPages[0].entries[0].id, 'codeapp');
  assert.ok(store('bar'));
  assert.ok(store('workspace'));

  const slot = registrations.slots[0];
  const view = createView();
  let root = slot.render(view);
  assert.ok(texts(root).includes('Code App'));
  assert.ok(findButton(root, 'Open controls'));
  assert.equal(findRegion(root, 'Code App workspace controls'), undefined);
  const initialVersion = view.memos.at(-1).version;

  findButton(root, 'Open controls').onPress();
  root = slot.render(view);
  assert.notEqual(view.memos.at(-1).version, initialVersion);
  assert.ok(findRegion(root, 'Code App workspace controls'));
  assert.ok(findButton(root, 'Choose folder…'));
  assert.ok(texts(root).some((line) => line.includes('No project folder selected')));

  host.workspace.pickResults.push('C:/dev/demo');
  findButton(root, 'Choose folder…').onPress();
  await host.settle();
  assert.deepEqual(host.workspace.pickCalls, [{ title: 'Choose the Code App project folder' }]);
  assert.equal(store('workspace').Get().folder, 'C:/dev/demo');
  root = slot.render(view);
  assert.ok(findButton(root, 'Change folder…'));
  assert.ok(texts(root).includes('C:/dev/demo'));
  assert.ok(texts(root).includes('Workspace controls'));

  findButton(root, 'Enter a path manually').onPress();
  root = slot.render(view);
  let field = findField(root, 'Code App project folder');
  assert.ok(field);
  field.editor.SetText('relative/path');
  findButton(root, 'Use folder').onPress();
  root = slot.render(view);
  assert.ok(texts(root).includes('Enter an absolute project folder path.'));
  assert.equal(store('workspace').Get().folder, 'C:/dev/demo');
  field = findField(root, 'Code App project folder');
  field.editor.SetText('C:\\dev\\manual');
  findButton(root, 'Use folder').onPress();
  await host.settle();
  assert.equal(store('workspace').Get().folder, 'C:\\dev\\manual');
  root = slot.render(view);
  assert.ok(texts(root).includes('C:\\dev\\manual'));

  findButton(root, 'Hide bar').onPress();
  assert.equal(store('bar').Get().hidden, true);
  assert.equal(slot.render(view), null);

  host.command('show-bar').run();
  assert.equal(store('bar').Get().hidden, false);
  root = slot.render(view);
  assert.ok(texts(root).includes('Code App'));
  assert.equal(findRegion(root, 'Code App workspace controls'), undefined);

  findButton(root, 'Hide bar').onPress();
  host.command('controls').run();
  root = slot.render(view);
  assert.ok(findRegion(root, 'Code App workspace controls'));
  assert.ok(findButton(root, 'Hide controls'));

  const settings = registrations.settingsPages[0];
  const settingsView = createView();
  const settingsRoot = settings.render(settingsView);
  assert.ok(findButton(settingsRoot, 'Change folder…'));
  assert.ok(texts(settingsRoot).includes('C:\\dev\\manual'));
});

test('session menu and commands open the panel and panel actions use the session scope', async (t) => {
  const session = createSession('alpha');
  const host = createHost({ sessions: [session] });
  restoreTaskOnFinish(host, t);
  const { registrations, layout } = host;

  assert.deepEqual(
    registrations.panels[0].list('id', ['panel']),
    [{ instance: 'panel', title: 'Code App', fallback: true }],
  );
  assert.deepEqual(
    registrations.panels[0].list('id', ['codeapp-js:panel']),
    [{ instance: 'panel', title: 'Code App', fallback: true }],
  );
  assert.deepEqual(registrations.panels[0].list('id', ['other']), []);

  layout.states.set(`${session.id}:panel`, 'listed');
  assert.equal(registrations.menuItems[0].opened(session.id), true);
  layout.states.set(`${session.id}:panel`, 'closed');
  assert.equal(registrations.menuItems[0].opened(session.id), false);
  registrations.menuItems[0].run(session.id);
  assert.deepEqual(layout.opened, [['panel', { sessionId: session.id }]]);

  host.setRouted(session);
  assert.equal(registrations.slots[0].render(createView()), null);
  layout.opened.length = 0;
  host.command('controls').run();
  assert.deepEqual(layout.opened, [['panel', { sessionId: session.id }]]);

  host.serverHandler = async (rpcId, method, input, options) => {
    assert.equal(rpcId, 'codeapp-js');
    if (method === 'execute' && input.name === 'sign-in') return { ok: true, json: 'Signed in' };
    return { ok: true, json: 'ok' };
  };
  const panel = registrations.panels[0];
  const view = createView();
  let root = panel.render(view, panelProps(session));
  assert.ok(texts(root).includes(session.directory));
  assert.ok(texts(root).includes('Environment: Workspace default'));
  findButton(root, 'Sign in to Power Apps').onPress();
  await host.settle();
  assert.deepEqual(host.server.calls.at(-1), [
    'codeapp-js',
    'execute',
    { name: 'sign-in', input: {} },
    { server: session.serverId, directory: session.directory },
  ]);
  assert.equal(host.dialog.calls.length, 0);
  root = panel.render(view, panelProps(session));
  assert.ok(texts(root).includes('Sign in to Power Apps completed.'));
  findButton(root, 'Operation details').onPress();
  root = panel.render(view, panelProps(session));
  assert.ok(texts(root).includes('Signed in'));

  findButton(root, 'Open folder in Explorer ↗').onPress();
  assert.deepEqual(host.system.revealCalls, [session.directory]);
  host.system.revealError = new Error('Explorer unavailable');
  findButton(root, 'Open folder in Explorer ↗').onPress();
  root = panel.render(view, panelProps(session));
  assert.ok(texts(root).includes('Explorer unavailable'));
  host.system.revealError = null;

  host.setRouted(null);
  assert.ok(texts(registrations.slots[0].render(createView())).includes('Code App'));
});

test('mutations confirm, merge optional fields and environment, persist environment, and show errors', async (t) => {
  const session = createSession('beta');
  const host = createHost({
    sessions: [session],
    storeDefaults: { workspace: { folder: 'C:/other', environment: 'env-prev' } },
  });
  restoreTaskOnFinish(host, t);
  host.serverHandler = async (rpcId, method, input, options) => {
    assert.equal(rpcId, 'codeapp-js');
    assert.deepEqual(options, { server: session.serverId, directory: session.directory });
    if (method === 'execute') {
      if (input.name === 'sign-out') return { ok: false, status: 500, json: { message: 'boom' } };
      return { ok: true, json: `${input.name} done` };
    }
    if (method === 'list' && input.kind === 'environments') {
      return { ok: true, json: [{ value: 'env-new', label: 'New Env', detail: 'https://new' }] };
    }
    return { ok: true, json: 'ok' };
  };
  const panel = host.registrations.panels[0];
  const renderPanel = () => panel.render(createView(), panelProps(session));
  let root = renderPanel();

  host.dialog.results.push(false);
  findButton(root, 'Deploy app').onPress();
  await host.settle();
  assert.equal(host.dialog.calls.length, 1);
  assert.deepEqual(host.dialog.calls[0], {
    title: 'Deploy app',
    body: 'Push the workspace app to Power Platform.\nWorkspace: C:/apps/beta\nEnvironment: env-prev',
    confirmLabel: 'Deploy app',
  });
  assert.equal(host.server.calls.length, 0);
  root = renderPanel();
  assert.ok(texts(root).includes('Cancelled — nothing was changed.'));

  host.dialog.results.push(true);
  host.server.calls.length = 0;
  findButton(root, 'Deploy app').onPress();
  await host.settle();
  assert.deepEqual(host.server.calls.at(-1), [
    'codeapp-js',
    'execute',
    { name: 'deploy', input: { environment: 'env-prev' } },
    { server: session.serverId, directory: session.directory },
  ]);
  root = renderPanel();
  const solutionField = findField(root, 'Solution ID (optional)');
  assert.ok(solutionField);
  solutionField.editor.SetText('sol-123');
  const debuggerBox = findCheckbox(root, 'Enable debugger');
  assert.ok(debuggerBox);
  debuggerBox.onChange({ checked: true });
  host.dialog.results.push(true);
  host.server.calls.length = 0;
  findButton(root, 'Deploy app').onPress();
  await host.settle();
  assert.deepEqual(host.server.calls.at(-1), [
    'codeapp-js',
    'execute',
    { name: 'deploy', input: { environment: 'env-prev', solutionId: 'sol-123', debugger: true } },
    { server: session.serverId, directory: session.directory },
  ]);

  root = renderPanel();
  host.server.calls.length = 0;
  host.dialog.calls.length = 0;
  host.dialog.results.push(true);
  findButton(root, 'Change environment').onPress();
  await host.settle();
  assert.ok(host.server.calls.some((call) => call[1] === 'list' && call[2].kind === 'environments'));
  root = renderPanel();
  const option = findOption(root, 'New Env');
  assert.ok(option);
  option.onPress();
  await host.settle();
  assert.equal(host.dialog.calls.at(-1).title, 'Use selected environment');
  const changeCall = host.server.calls.find((call) => call[1] === 'execute' && call[2].name === 'change-environment');
  assert.deepEqual(changeCall, [
    'codeapp-js',
    'execute',
    { name: 'change-environment', input: { environment: 'env-prev', target: 'env-new' } },
    { server: session.serverId, directory: session.directory },
  ]);
  assert.equal(host.store('workspace').Get().environment, 'env-new');
  root = renderPanel();
  assert.ok(texts(root).includes('Environment: env-new'));

  host.dialog.results.push(true);
  findButton(root, 'Log out').onPress();
  await host.settle();
  root = renderPanel();
  assert.ok(texts(root).includes('boom'));
  assert.ok(!texts(root).includes('Log out completed.'));
});

test('resource lists search and refresh without running actions, and submission is not duplicated', async (t) => {
  const session = createSession('gamma');
  const host = createHost({ sessions: [session] });
  restoreTaskOnFinish(host, t);
  let resolveImport;
  host.serverHandler = async (rpcId, method, input, options) => {
    assert.equal(rpcId, 'codeapp-js');
    assert.deepEqual(options, { server: session.serverId, directory: session.directory });
    if (method === 'list' && input.kind === 'apps') {
      return {
        ok: true,
        json: [
          { value: 'app-alpha', label: 'Alpha App', detail: 'Alpha detail' },
          { value: 'app-beta', label: 'Beta App', detail: 'Beta detail' },
        ],
      };
    }
    if (method === 'execute' && input.name === 'import') {
      return new Promise((resolve) => {
        resolveImport = resolve;
      });
    }
    return { ok: true, json: 'ok' };
  };
  const panel = host.registrations.panels[0];
  const renderPanel = () => panel.render(createView(), panelProps(session));
  let root = renderPanel();

  findButton(root, 'Import app').onPress();
  await host.settle();
  assert.equal(host.server.calls.filter((call) => call[1] === 'list' && call[2].kind === 'apps').length, 1);
  root = renderPanel();
  assert.ok(findOption(root, 'Alpha App'));
  assert.ok(findOption(root, 'Beta App'));

  findButton(root, 'Refresh list').onPress();
  await host.settle();
  assert.equal(host.server.calls.filter((call) => call[1] === 'list' && call[2].kind === 'apps').length, 2);
  assert.equal(host.server.calls.filter((call) => call[1] === 'execute').length, 0);

  root = renderPanel();
  const search = findField(root, 'Search Code App');
  assert.ok(search);
  search.editor.SetText('Beta');
  root = renderPanel();
  assert.equal(findOption(root, 'Alpha App'), undefined);
  assert.ok(findOption(root, 'Beta App'));

  host.dialog.results.push(true, true);
  const beta = findOption(root, 'Beta App');
  beta.onPress();
  beta.onPress();
  await host.flush();
  assert.equal(host.dialog.calls.length, 1);
  assert.equal(host.server.calls.filter((call) => call[1] === 'execute').length, 1);
  root = renderPanel();
  const busyRefresh = findButton(root, 'Refresh list');
  assert.ok(busyRefresh);
  assert.equal(busyRefresh.disabled, true);
  const busyImport = findButton(root, 'Import app');
  assert.equal(busyImport.disabled, true);
  busyImport.onPress();
  await host.flush();
  assert.equal(host.server.calls.filter((call) => call[1] === 'execute').length, 1);

  resolveImport({ ok: true, json: 'Imported' });
  await host.settle();
  root = renderPanel();
  assert.ok(texts(root).includes('Import app completed.'));
  findButton(root, 'Operation details').onPress();
  root = renderPanel();
  assert.ok(texts(root).includes('Imported'));
});

test('mockups, skills, manual flow entry, and editor clearing preserve session UI behavior', async (t) => {
  const session = createSession('delta');
  const host = createHost({ sessions: [session] });
  restoreTaskOnFinish(host, t);
  host.serverHandler = async (rpcId, method, input, options) => {
    assert.equal(rpcId, 'codeapp-js');
    assert.deepEqual(options, { server: session.serverId, directory: session.directory });
    if (method === 'list' && input.kind === 'mockups') {
      return { ok: true, json: [{ value: 'agent/mockups/home.html', label: 'Home mockup', detail: 'Home' }] };
    }
    if (method === 'list' && input.kind === 'skills') {
      return { ok: true, json: [{ value: 'cap-cli', label: 'CAP CLI', detail: 'CLI skill' }] };
    }
    if (method === 'list' && input.kind === 'flows') {
      return { ok: true, json: [{ value: 'flow-list', label: 'Flow From List', detail: 'flow-list' }] };
    }
    if (method === 'list' && input.kind === 'environments') return { ok: true, json: [] };
    if (method === 'execute' && input.name === 'skills') {
      return { ok: true, json: JSON.stringify({ content: '# Skill instructions' }) };
    }
    if (method === 'execute') return { ok: true, json: `${input.name} complete` };
    return { ok: true, json: 'ok' };
  };
  const panel = host.registrations.panels[0];
  const renderPanel = () => panel.render(createView(), panelProps(session));
  let root = renderPanel();

  findButton(root, 'Browse mockups').onPress();
  await host.settle();
  root = renderPanel();
  const mockup = findOption(root, 'Home mockup');
  assert.ok(mockup);
  host.dialog.calls.length = 0;
  mockup.onPress();
  await host.settle();
  assert.deepEqual(host.workspace.openFileCalls, [[session.id, 'agent/mockups/home.html']]);
  assert.equal(host.dialog.calls.length, 0);

  root = renderPanel();
  findButton(root, 'Browse skills').onPress();
  await host.settle();
  root = renderPanel();
  const skill = findOption(root, 'CAP CLI');
  assert.ok(skill);
  skill.onPress();
  await host.settle();
  assert.equal(host.dialog.calls.length, 0);
  root = renderPanel();
  assert.ok(texts(root).includes('Browse skills completed.'));
  assert.ok(texts(root).includes('# Skill instructions'));
  assert.deepEqual(
    host.server.calls.find((call) => call[1] === 'execute' && call[2].name === 'skills'),
    ['codeapp-js', 'execute', { name: 'skills', input: { skill: 'cap-cli' } }, { server: session.serverId, directory: session.directory }],
  );

  root = renderPanel();
  findButton(root, 'Add flow').onPress();
  await host.settle();
  root = renderPanel();
  host.dialog.results.push(false);
  findOption(root, 'Flow From List').onPress();
  await host.settle();
  root = renderPanel();
  assert.ok(texts(root).includes('Cancelled — nothing was changed.'));
  const flowField = findField(root, 'Flow ID (manual entry)');
  assert.ok(flowField);
  assert.equal(flowField.editor.Text(), 'flow-list');
  flowField.editor.SetText('flow-manual');
  host.dialog.results.push(true);
  host.server.calls.length = 0;
  findButton(root, 'Add flow').onPress();
  await host.settle();
  assert.deepEqual(host.server.calls.at(-1), [
    'codeapp-js',
    'execute',
    { name: 'add-flow', input: { flowId: 'flow-manual' } },
    { server: session.serverId, directory: session.directory },
  ]);

  root = renderPanel();
  findButton(root, 'Create Dataverse table').onPress();
  root = renderPanel();
  const displayField = findField(root, 'Display name');
  assert.ok(displayField);
  displayField.editor.SetText('Projects');
  root = renderPanel();
  assert.equal(findField(root, 'Display name').editor.Text(), 'Projects');
  findButton(root, 'Change environment').onPress();
  await host.settle();
  root = renderPanel();
  findButton(root, 'Create Dataverse table').onPress();
  root = renderPanel();
  assert.equal(findField(root, 'Display name').editor.Text(), '');
});

test('drawer mockups open outside a session and surface inline errors', async (t) => {
  const host = createHost({ storeDefaults: { workspace: { folder: 'C:/dev/app', environment: '' } } });
  restoreTaskOnFinish(host, t);
  host.serverHandler = async (rpcId, method, input, options) => {
    assert.equal(rpcId, 'codeapp-js');
    assert.deepEqual(options, { directory: 'C:/dev/app' });
    if (method === 'list' && input.kind === 'mockups') {
      return {
        ok: true,
        json: [
          { value: 'agent/demo.html', label: 'Demo mockup', detail: 'agent/demo.html' },
          { value: 'C:\\abs\\mock.html', label: 'Absolute mockup', detail: 'abs' },
        ],
      };
    }
    return { ok: true, json: 'ok' };
  };
  const slot = host.registrations.slots[0];
  const view = createView();
  let root = slot.render(view);
  findButton(root, 'Open controls').onPress();
  root = slot.render(view);
  findButton(root, 'Browse mockups').onPress();
  await host.settle();
  root = slot.render(view);
  host.system.openPathResult = false;
  findOption(root, 'Demo mockup').onPress();
  root = slot.render(view);
  assert.deepEqual(host.system.openPaths, ['C:/dev/app/agent/demo.html']);
  assert.ok(texts(root).includes('Open a session to preview this mockup.'));
  host.system.openPathResult = true;
  findOption(root, 'Absolute mockup').onPress();
  assert.deepEqual(host.system.openPaths.at(-1), 'C:\\abs\\mock.html');
});

test('pending session work is ignored after switching the panel to another workspace', async (t) => {
  const sessionA = createSession('one');
  const sessionB = createSession('two');
  const host = createHost({ sessions: [sessionA, sessionB] });
  restoreTaskOnFinish(host, t);
  let resolveSignIn;
  host.serverHandler = async (rpcId, method, input, options) => {
    assert.deepEqual(options, { server: sessionA.serverId, directory: sessionA.directory });
    if (method === 'execute' && input.name === 'sign-in') {
      return new Promise((resolve) => {
        resolveSignIn = resolve;
      });
    }
    return { ok: true, json: 'ok' };
  };
  const panel = host.registrations.panels[0];
  let root = panel.render(createView(), panelProps(sessionA));
  findButton(root, 'Sign in to Power Apps').onPress();
  await host.flush();
  assert.equal(typeof resolveSignIn, 'function');

  root = panel.render(createView(), panelProps(sessionB));
  assert.equal(findButton(root, 'Sign in to Power Apps').disabled, false);
  assert.ok(!texts(root).some((line) => line.includes('Sign in to Power Apps')));

  resolveSignIn({ ok: true, json: 'Late result' });
  await host.settle();
  root = panel.render(createView(), panelProps(sessionB));
  assert.ok(!texts(root).includes('Late result'));
  assert.ok(!texts(root).includes('Sign in to Power Apps completed.'));
});

test('switching panel context clears field editors after the render frame', async (t) => {
  const sessionA = createSession('fields-a');
  const sessionB = createSession('fields-b');
  const host = createHost({ sessions: [sessionA, sessionB] });
  restoreTaskOnFinish(host, t);
  host.serverHandler = async () => ({ ok: true, json: 'ok' });
  const panel = host.registrations.panels[0];
  let root = panel.render(createView(), panelProps(sessionA));
  findButton(root, 'Create Dataverse table').onPress();
  root = panel.render(createView(), panelProps(sessionA));
  const displayField = findField(root, 'Display name');
  displayField.editor.SetText('Projects');
  root = panel.render(createView(), panelProps(sessionB));
  assert.equal(findField(root, 'Display name'), undefined);
  await host.settle();
  assert.equal(displayField.editor.Text(), '');
});

test('init prunes restored Code App tabs from non-Code-App sessions and keeps explicit opens', async (t) => {
  const session = { id: 'restored', serverId: 'server-x', directory: 'C:/apps/plain' };
  let resolveProject;
  const host = createHost({
    sessions: [session],
    routed: session,
    layoutStored: { restored: ['codeapp-js:panel', 'codeapp-js:controls', 'other:panel'] },
    rpc: async (rpcId, method, input, options) => {
      assert.equal(rpcId, 'codeapp-js');
      assert.equal(method, 'project');
      assert.deepEqual(options, { server: session.serverId, directory: session.directory });
      return new Promise((resolve) => {
        resolveProject = resolve;
      });
    },
  });
  restoreTaskOnFinish(host, t);
  await host.flush();
  assert.equal(typeof resolveProject, 'function');
  // Explicitly opening the panel while the check is in flight protects the tab.
  host.registrations.menuItems[0].run(session.id);
  resolveProject({ ok: true, json: { isCodeApp: false } });
  await host.settle();
  assert.deepEqual(host.layout.closed, []);

  host.layout.closed.length = 0;
  host.layout.opened.length = 0;
  const next = { id: 'next', serverId: 'server-x', directory: 'C:/apps/other' };
  host.sessions.byId.set(next.id, next);
  host.layout.stored.set(next.id, ['codeapp-js:panel']);
  host.server.calls.length = 0;
  let releaseNext;
  host.serverHandler = async () => new Promise((resolve) => {
    releaseNext = resolve;
  });
  host.setRouted(next);
  await host.flush();
  assert.equal(typeof releaseNext, 'function');
  releaseNext({ ok: true, json: { isCodeApp: false } });
  await host.settle();
  assert.deepEqual(host.layout.closed, [['codeapp-js:panel', 'next']]);
  assert.deepEqual(host.server.calls.at(-1), [
    'codeapp-js',
    'project',
    {},
    { server: next.serverId, directory: next.directory },
  ]);
});
