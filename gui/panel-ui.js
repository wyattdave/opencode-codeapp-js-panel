const ui = require("@opencode/ui");
const { operations, formInput } = require("./controls");
const { requiredInputsMet, runsFromButton } = require("./action-state");
const { createRunner } = require("./runner");

const GROUPS = ["Getting started", "Workspace", "Power Platform", "Data & automation"];
const WORKSPACE_DEFAULT = { folder: "", environment: "" };

function nodes(...items) {
  return items.flat(Infinity).filter((item) => item !== null && item !== undefined && item !== false);
}

function errorMessage(caught) {
  return caught instanceof Error ? caught.message : String(caught);
}

function errorBox(message) {
  return ui.box({ w: "full", fill: "status-danger-bg", border: "status-danger", radius: 4, px: 10, py: 8, role: "alert" }, [
    ui.text(message, { size: 12, color: "status-danger", wrap: true }),
  ]);
}

function fieldEditorKey(operation, key) {
  return `${operation.name}\u0000${key}`;
}

function listKey(operation, key) {
  return `${operation.name}\u0000${key}`;
}

function createActionPanel(deps) {
  const { ctx, changed, workspace, Dialog, Server, Workspace, System } = deps;
  const state = {
    contextKey: null,
    selectedName: null,
    values: {},
    busy: false,
    message: "",
    error: "",
    result: "",
    detailsOpen: false,
    linkError: "",
    executeToken: 0,
    onBusy: null,
  };
  const fieldEditors = new Map();
  const allEditors = [];
  const lists = new Map();
  const operationLists = new Map();

  const registerFieldEditor = (operation, field) => {
    const editor = ctx.CreateEditor("");
    const entry = { operation, field, editor };
    fieldEditors.set(fieldEditorKey(operation, field.key), entry);
    allEditors.push(editor);
    editor.Changed.Connect((text) => {
      if (state.selectedName !== operation.name) return;
      if (text) state.values[field.key] = text;
      else delete state.values[field.key];
    });
  };

  const registerList = (operation, key, kind, label) => {
    const editor = ctx.CreateEditor("");
    const entry = { key: listKey(operation, key), operation, fieldKey: kind === "mockups" ? null : key, kind, label, editor, items: [], loading: false, error: "", search: "", requestVersion: 0 };
    lists.set(entry.key, entry);
    allEditors.push(editor);
    if (!operationLists.has(operation.name)) operationLists.set(operation.name, []);
    operationLists.get(operation.name).push(entry);
    editor.Changed.Connect((text) => {
      if (entry.search === text) return;
      entry.search = text;
      changed.Fire();
    });
    return entry;
  };

  operations.forEach((operation) => {
    operation.fields.filter((field) => !field.resource).forEach((field) => registerFieldEditor(operation, field));
    operation.fields.filter((field) => field.resource).forEach((field) => registerList(operation, field.key, field.resource, field.label));
    if (operation.name === "list-mockups") registerList(operation, "mockups", "mockups", "Mockups");
  });

  const environment = () => (workspace.Get() || WORKSPACE_DEFAULT).environment || "";

  const clearEditors = () => {
    let cleared = false;
    allEditors.forEach((editor) => {
      if (editor.Text() === "") return;
      editor.SetText("");
      cleared = true;
    });
    return cleared;
  };

  const resetLists = () => {
    lists.forEach((entry) => {
      entry.requestVersion += 1;
      entry.loading = false;
      entry.error = "";
      entry.items = [];
      entry.search = "";
    });
  };

  // Runs inside a render callback, so host-facing updates are deferred until
  // the frame is built instead of clearing editors or firing signals mid-render.
  const resetContextState = () => {
    const token = ++state.executeToken;
    const notifyBusy = state.busy && state.onBusy ? state.onBusy : null;
    state.busy = false;
    state.onBusy = null;
    state.selectedName = null;
    state.values = {};
    state.message = "";
    state.error = "";
    state.result = "";
    state.detailsOpen = false;
    state.linkError = "";
    resetLists();
    task.spawn(() => {
      if (state.executeToken !== token) return;
      if (notifyBusy) notifyBusy(false);
      if (clearEditors()) changed.Fire();
    });
  };

  const resetForOperation = (operation) => {
    state.executeToken += 1;
    state.selectedName = operation.name;
    state.values = {};
    state.message = "";
    state.error = "";
    state.result = "";
    state.detailsOpen = false;
    resetLists();
    clearEditors();
  };

  const ensureContext = (context) => {
    const key = `${context.directory || ""}\u0000${context.sessionId || ""}\u0000${context.serverId || ""}`;
    if (state.contextKey === key) return;
    const first = state.contextKey === null;
    state.contextKey = key;
    if (!first) resetContextState();
  };

  const startLoad = (entry, context) => {
    const request = ++entry.requestVersion;
    entry.loading = true;
    entry.error = "";
    changed.Fire();
    const overlay = entry.kind === "environments" ? {} : { environment: environment() || undefined };
    task.spawn(async () => {
      try {
        const runner = createRunner(Server, () => ({ server: context.serverId, directory: context.directory }));
        const result = await runner.list(entry.kind, overlay);
        if (request !== entry.requestVersion) return;
        entry.items = result;
      } catch (caught) {
        if (request !== entry.requestVersion) return;
        entry.error = errorMessage(caught);
      } finally {
        if (request === entry.requestVersion) {
          entry.loading = false;
          changed.Fire();
        }
      }
    });
  };

  const startOperationLists = (operation, context) => {
    (operationLists.get(operation.name) || []).forEach((entry) => startLoad(entry, context));
  };

  const openMockup = (context, file) => {
    try {
      if (context.sessionId) {
        Workspace.OpenFile(context.sessionId, file);
      } else {
        const target = /^(?:[a-z]:[\\/]|\/|\\\\)/i.test(file) ? file : `${String(context.directory || "").replace(/[\\/]$/, "")}/${file}`;
        const opened = System.OpenPath(target);
        if (opened === false) throw new Error("Open a session to preview this mockup.");
      }
    } catch (caught) {
      state.error = errorMessage(caught);
      changed.Fire();
    }
  };

  const startExecute = (operation, input, context) => {
    if (state.busy || !requiredInputsMet(operation, input)) return;
    const token = ++state.executeToken;
    state.busy = true;
    state.onBusy = context.onBusy || null;
    state.message = `${operation.label}…`;
    state.error = "";
    state.result = "";
    state.detailsOpen = false;
    if (context.onBusy) context.onBusy(true);
    changed.Fire();
    task.spawn(async () => {
      try {
        if (!["sign-in", "skills"].includes(operation.name)) {
          const confirmed = await Dialog.ConfirmAsync({
            title: operation.action,
            body: `${operation.description}\nWorkspace: ${context.directory}\nEnvironment: ${String(input.target || environment() || "workspace configuration")}`,
            confirmLabel: operation.action,
          });
          if (token !== state.executeToken) return;
          if (!confirmed) {
            state.message = "Cancelled — nothing was changed.";
            state.error = "";
            return;
          }
        }
        const runner = createRunner(Server, () => ({ server: context.serverId, directory: context.directory }));
        const merged = { ...(environment() ? { environment: environment() } : {}), ...input };
        const output = await runner.execute(operation.name, formInput(merged));
        if (token !== state.executeToken) return;
        if (operation.name === "change-environment" && typeof input.target === "string") {
          const saved = workspace.Get() || WORKSPACE_DEFAULT;
          workspace.Set({ ...saved, environment: input.target });
        }
        state.result = operation.name === "skills" ? JSON.parse(output).content : output;
        state.detailsOpen = operation.name === "skills";
        state.message = `${operation.label} completed.`;
        state.error = "";
      } catch (caught) {
        if (token !== state.executeToken) return;
        state.error = errorMessage(caught);
        state.message = "";
      } finally {
        if (token === state.executeToken) {
          state.busy = false;
          if (state.onBusy) state.onBusy(false);
          state.onBusy = null;
          changed.Fire();
        }
      }
    });
  };

  const activate = (operation, context) => {
    if (state.busy) return;
    const switching = state.selectedName !== operation.name;
    if (switching) resetForOperation(operation);
    const input = switching ? {} : state.values;
    if (switching) startOperationLists(operation, context);
    changed.Fire();
    if (operation.name === "list-mockups") return;
    if (runsFromButton(operation) || requiredInputsMet(operation, input)) startExecute(operation, input, context);
  };

  const choose = (operation, key, value, context) => {
    if (state.busy) return;
    const input = { ...state.values, [key]: value };
    state.values = input;
    const editorEntry = fieldEditors.get(fieldEditorKey(operation, key));
    if (editorEntry && editorEntry.editor.Text() !== value) editorEntry.editor.SetText(value);
    changed.Fire();
    if (requiredInputsMet(operation, input)) startExecute(operation, input, context);
  };

  const submitFields = (operation, context) => {
    if (state.busy) return;
    const input = state.values;
    if (requiredInputsMet(operation, input)) startExecute(operation, input, context);
  };

  const buildResourceList = (view, context, entry, options) => {
    const { label, busy, selectedValue, choose: onChoose } = options;
    const term = entry.search.toLowerCase();
    const matches = entry.items.filter((item) => `${item.label} ${item.value} ${item.detail || ""}`.toLowerCase().includes(term));
    const header = ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
      ui.text(label, { size: 12, weight: 600, color: "text-strong" }),
      ui.button({
        text: "Refresh list",
        size: "small",
        variant: "ghost",
        disabled: busy || entry.loading,
        onPress: view.Handler(() => {
          if (busy || entry.loading) return;
          startLoad(entry, context);
        }),
      }),
    ]);
    const progress = entry.loading
      ? ui.row({ w: "full", role: "status", gap: 6, align: "center" }, [
        ui.loader({ size: 14 }),
        ui.text(`Loading ${label.toLowerCase()}…`, { size: 12, color: "text-weak" }),
      ])
      : null;
    const search = ui.field({
      editor: entry.editor,
      placeholder: `Search ${label.toLowerCase()}…`,
      label: `Search ${label}`,
      disabled: busy,
      clearable: entry.editor.Text().length > 0,
    });
    const optionNodes = matches.map((item) => ui.option({
      key: item.value,
      label: item.label,
      selected: selectedValue === item.value,
      disabled: busy || entry.loading,
      onPress: view.Handler(() => {
        if (busy || entry.loading) return;
        onChoose(item.value);
      }),
    }, [
      ui.col({ gap: 2 }, [
        ui.text(item.label, { size: 12, color: "text-strong" }),
        ui.text(item.detail || item.value, { size: 11, color: "text-weak", wrap: true }),
      ]),
    ]));
    return ui.col({ w: "full", gap: 6 }, nodes(
      header,
      progress,
      entry.error ? errorBox(entry.error) : null,
      search,
      ui.listbox({ w: "full", label, gap: 4, maxH: 240, scrollY: true }, optionNodes),
      !entry.loading && !entry.error && matches.length === 0 ? ui.text("No matches found.", { size: 12, color: "text-weak" }) : null,
    ));
  };

  const buildField = (view, operation, field, context, busy) => {
    const label = `${field.label}${field.required ? " *" : ""}`;
    if (field.type === "checkbox") {
      return ui.checkbox({
        key: field.key,
        text: label,
        checked: !!state.values[field.key],
        disabled: busy,
        onChange: view.Handler((event) => {
          if (state.busy) return;
          state.values = { ...state.values, [field.key]: !!event?.checked };
          changed.Fire();
        }),
      });
    }
    const entry = fieldEditors.get(fieldEditorKey(operation, field.key));
    const multiline = field.type === "textarea" || field.type === "fields";
    return ui.col({ key: field.key, w: "full", gap: 4 }, [
      ui.text(label, { size: 11, color: "text-weak" }),
      ui.field({
        editor: entry.editor,
        placeholder: field.placeholder,
        label: field.label,
        disabled: busy,
        multiline,
        mono: multiline,
        onSubmit: view.Handler(() => submitFields(operation, context)),
      }),
    ]);
  };

  const buildSectionDetail = (view, operation, context, env, busy) => {
    const nonResourceFields = operation.fields.filter((field) => !field.resource);
    const resourceFields = operation.fields.filter((field) => field.resource);
    const fieldNodes = [];
    if (nonResourceFields.length) {
      fieldNodes.push(ui.col({ w: "full", gap: 8 }, nonResourceFields.map((field) => buildField(view, operation, field, context, busy))));
      fieldNodes.push(ui.text(
        runsFromButton(operation)
          ? "Optional settings for the next run. Click the action above to run again."
          : "Enter details, then press Enter or click the action above. In multiline fields, use Ctrl+Enter.",
        { size: 11, color: "text-weak", wrap: true },
      ));
    }
    const listNodes = resourceFields.map((field) => {
      const entry = lists.get(listKey(operation, field.key));
      const selectedValue = String(state.values[field.key] || (field.resource === "environments" ? env : ""));
      return buildResourceList(view, context, entry, {
        label: field.label,
        busy,
        selectedValue,
        choose: (value) => choose(operation, field.key, value, context),
      });
    });
    if (operation.name === "list-mockups") {
      const entry = lists.get(listKey(operation, "mockups"));
      listNodes.push(buildResourceList(view, context, entry, {
        label: "Mockups",
        busy,
        selectedValue: "",
        choose: (file) => openMockup(context, file),
      }));
    }
    const messageNode = state.message
      ? ui.row({ w: "full", role: "status", gap: 8, align: "center" }, nodes(
        busy ? ui.loader({ size: 14 }) : null,
        ui.text(state.message, { size: 12, color: "text-weak", wrap: true }),
      ))
      : null;
    const resultNodes = state.result
      ? [
        ui.button({
          text: "Operation details",
          size: "small",
          variant: "ghost",
          pressed: state.detailsOpen,
          onPress: view.Handler(() => {
            state.detailsOpen = !state.detailsOpen;
            changed.Fire();
          }),
        }),
        state.detailsOpen
          ? ui.box({ w: "full", fill: "surface-2", border: "border-weak", radius: 4, pad: 8, maxH: 260, scrollY: true }, [
            ui.text(state.result, { size: 11, mono: true, selectable: true, wrap: true }),
          ])
          : null,
      ]
      : [];
    return ui.box({ w: "full", fill: "surface-1", border: "border-weak", radius: 6, pad: 12 }, nodes(
      ui.col({ w: "full", gap: 8 }, nodes(
        ui.text(operation.description, { size: 12, color: "text-weak", wrap: true }),
        fieldNodes,
        listNodes,
        messageNode,
        state.error ? errorBox(state.error) : null,
        resultNodes,
      )),
    ));
  };

  const render = (view, context) => {
    ensureContext(context);
    const env = environment();
    const busy = state.busy;
    const selected = operations.find((operation) => operation.name === state.selectedName) || null;
    const header = ui.col({ w: "full", gap: 6 }, nodes(
      ui.text("CODE APP", { size: 10, weight: 600, color: "accent", tracking: 1.2 }),
      ui.text("Workspace controls", { size: 20, weight: 600, color: "text-strong" }),
      ui.text(context.directory, { size: 11, mono: true, color: "text-weak", wrap: true, selectable: true }),
      ui.button({
        text: "Open folder in Explorer ↗",
        size: "small",
        variant: "ghost",
        label: "Open folder in Explorer",
        help: context.directory,
        onPress: view.Handler(() => {
          state.linkError = "";
          try {
            System.Reveal(context.directory);
          } catch (caught) {
            state.linkError = errorMessage(caught);
          }
          changed.Fire();
        }),
      }),
      state.linkError ? errorBox(state.linkError) : null,
      ui.text(`Environment: ${env || "Workspace default"}`, { size: 11, color: "text-weak", wrap: true }),
    ));
    const sections = GROUPS.map((group) => {
      const groupOperations = operations.filter((operation) => operation.group === group);
      const buttons = groupOperations.map((operation) => ui.button({
        key: operation.name,
        text: operation.label,
        size: "small",
        pressed: state.selectedName === operation.name,
        disabled: busy,
        loading: busy && state.selectedName === operation.name,
        onPress: view.Handler(() => activate(operation, context)),
      }));
      return ui.col({ key: group, w: "full", gap: 8 }, nodes(
        ui.text(group, { size: 11, weight: 600, color: "text-weaker" }),
        ui.row({ w: "full", gap: 6, wrap: true }, buttons),
        selected && selected.group === group ? buildSectionDetail(view, selected, context, env, busy) : null,
      ));
    });
    return ui.col({ w: "full", gap: 14, pad: 18 }, nodes(header, sections));
  };

  const version = () => `${changed.Version()}:${workspace.Version()}:${allEditors.map((editor) => editor.Version()).join(".")}`;

  return { render, version };
}

function createWorkspaceControls(deps) {
  const { ctx, changed, workspace, Dialog, Server, Workspace, System } = deps;
  const folderEditor = ctx.CreateEditor((workspace.Get() || WORKSPACE_DEFAULT).folder || "");
  const state = { busy: false, picking: false, error: "", manualOpen: false };
  const panel = createActionPanel(deps);
  const version = () => `${changed.Version()}:${workspace.Version()}:${folderEditor.Version()}:${panel.version()}`;

  const targetFolder = () => (workspace.Get() || WORKSPACE_DEFAULT).folder || "";

  const selectFolder = (directory) => {
    const saved = workspace.Get() || WORKSPACE_DEFAULT;
    workspace.Set({ ...saved, folder: directory });
    if (folderEditor.Text() !== directory) folderEditor.SetText(directory);
    state.error = "";
    changed.Fire();
  };

  const useFolder = () => {
    if (state.busy || state.picking) return;
    const directory = folderEditor.Text().trim();
    if (!/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(directory)) {
      state.error = "Enter an absolute project folder path.";
      changed.Fire();
      return;
    }
    selectFolder(directory);
  };

  const browse = () => {
    if (state.busy || state.picking) return;
    if (!Workspace || typeof Workspace.PickDirectoryAsync !== "function") {
      state.error = "The native folder picker requires OpenCode Desktop. Use manual entry below.";
      changed.Fire();
      return;
    }
    state.picking = true;
    state.error = "";
    changed.Fire();
    task.spawn(async () => {
      try {
        const directory = await Workspace.PickDirectoryAsync({ title: "Choose the Code App project folder" });
        if (directory) selectFolder(directory);
      } catch (caught) {
        state.error = errorMessage(caught);
      } finally {
        state.picking = false;
        changed.Fire();
      }
    });
  };

  const render = (view) => {
    const target = targetFolder();
    const controlsDisabled = state.busy || state.picking;
    return ui.col({ w: "full", gap: 12, pad: 16 }, nodes(
      ui.col({ w: "full", gap: 4 }, [
        ui.text("Project folder", { size: 16, weight: 600, color: "text-strong" }),
        ui.text("Your last selection is remembered. Check the folder before running an action.", { size: 12, color: "text-weak", wrap: true }),
      ]),
      ui.col({ w: "full", gap: 8 }, nodes(
        ui.button({
          text: state.picking ? "Opening folder picker…" : target ? "Change folder…" : "Choose folder…",
          label: "Choose Code App project folder",
          variant: "primary",
          loading: state.picking,
          disabled: controlsDisabled,
          onPress: view.Handler(() => browse()),
        }),
        ui.text(target || "No project folder selected", {
          role: "status",
          size: 12,
          mono: true,
          color: target ? "text-base" : "text-weaker",
          wrap: true,
          selectable: true,
        }),
        ui.button({
          text: "Enter a path manually",
          size: "small",
          variant: "ghost",
          pressed: state.manualOpen,
          disabled: controlsDisabled,
          onPress: view.Handler(() => {
            if (state.busy || state.picking) return;
            state.manualOpen = !state.manualOpen;
            changed.Fire();
          }),
        }),
        state.manualOpen
          ? ui.col({ w: "full", gap: 6 }, [
            ui.text("Project folder", { size: 11, color: "text-weak" }),
            ui.field({
              editor: folderEditor,
              placeholder: "C:\\dev\\my-code-app",
              label: "Code App project folder",
              disabled: controlsDisabled,
              onSubmit: view.Handler(() => useFolder()),
            }),
            ui.row({ gap: 8 }, [
              ui.button({
                text: "Use folder",
                size: "small",
                disabled: controlsDisabled,
                onPress: view.Handler(() => useFolder()),
              }),
            ]),
          ])
          : null,
        state.error ? errorBox(state.error) : null,
      )),
      target
        ? panel.render(view, {
          directory: target,
          sessionId: undefined,
          serverId: undefined,
          onBusy: (busy) => {
            state.busy = !!busy;
            changed.Fire();
          },
        })
        : null,
    ));
  };

  return { render, version };
}

module.exports = { createActionPanel, createWorkspaceControls, errorBox };
