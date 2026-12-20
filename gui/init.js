const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const { createActionPanel, createWorkspaceControls } = require("./panel-ui");
const { pruneRestoredPanel, sessionWorkspaceKey } = require("./restore");

function cleanNodes(...items) {
  return items.flat(Infinity).filter((item) => item !== null && item !== undefined && item !== false);
}

module.exports = plugin.defineWindow((ctx) => {
  const Sessions = ctx.GetService("Sessions");
  const Server = ctx.GetService("Server");
  const Store = ctx.GetService("Store");
  const Dialog = ctx.GetService("Dialog");
  const Layout = ctx.GetService("Layout");
  const Workspace = ctx.GetService("Workspace");
  const System = ctx.GetService("System");
  const changed = ctx.CreateSignal();

  const bar = Store.Value("bar", { hidden: false });
  const workspace = Store.Value("workspace", { folder: "", environment: "" });
  bar.Changed.Connect(() => changed.Fire());
  workspace.Changed.Connect(() => changed.Fire());

  const deps = { ctx, changed, workspace, Dialog, Server, Workspace, System };
  const workspaceControls = createWorkspaceControls(deps);
  const sessionPanel = createActionPanel(deps);

  let drawerOpen = false;
  const explicitlyOpened = new Set();
  const checks = new Set();

  const barHidden = () => !!(bar.Get() || {}).hidden;

  const showBar = () => {
    const current = bar.Get() || { hidden: false };
    bar.Set({ ...current, hidden: false });
    changed.Fire();
  };
  const hideBar = () => {
    drawerOpen = false;
    const current = bar.Get() || { hidden: false };
    bar.Set({ ...current, hidden: true });
    changed.Fire();
  };
  const setDrawerOpen = (open) => {
    drawerOpen = !!open;
    changed.Fire();
  };

  const checkRestoredPanels = () => {
    const session = Sessions.Routed();
    if (!session || !session.directory) return;
    const key = sessionWorkspaceKey(session);
    if (checks.has(key)) return;
    let stored = [];
    try {
      stored = Layout.StoredPanels(session.id) || [];
    } catch {
      return;
    }
    const hasOwn = stored.some((id) => id === "codeapp-js:panel" || id === "codeapp-js:controls" || id === "panel" || id === "controls");
    if (!hasOwn) return;
    checks.add(key);
    task.spawn(async () => {
      await pruneRestoredPanel({ Layout, Server }, session, explicitlyOpened);
    });
  };

  const openPanelForSession = (sessionId) => {
    const session = (sessionId && Sessions.Get(sessionId)) || Sessions.Routed();
    if (!session) return false;
    explicitlyOpened.add(sessionWorkspaceKey(session));
    Layout.OpenPanel("panel", { sessionId: session.id });
    return true;
  };

  const openControls = () => {
    if (openPanelForSession()) return;
    showBar();
    setDrawerOpen(true);
  };

  Sessions.RoutedChanged.Connect((session) => {
    drawerOpen = false;
    if (session) checkRestoredPanels();
    changed.Fire();
  });
  Sessions.Changed.Connect(() => {
    checkRestoredPanels();
  });

  ctx.AddSlot({
    id: "launcher",
    at: "window.bottom",
    render: (view) => {
      const version = `${workspaceControls.version()}:${bar.Version()}`;
      return view.Memo("codeapp-launcher", version, () => {
        if (Sessions.Routed() || barHidden()) return null;
        const open = drawerOpen;
        const launcher = ui.row({ w: "full", gap: 12, align: "center", wrap: true, px: 16, py: 8, fill: "bg-weak", border: "border-weak" }, [
          ui.col({ gap: 2, grow: 1, minW: 180 }, [
            ui.text("Code App", { size: 12, weight: 600, color: "text-strong" }),
            ui.text("Sign in and set up a project — no chat required.", { size: 12, color: "text-weak", wrap: true }),
          ]),
          ui.button({
            text: open ? "Hide controls" : "Open controls",
            size: "small",
            onPress: view.Handler(() => setDrawerOpen(!drawerOpen)),
          }),
          ui.button({
            text: "Hide bar",
            size: "small",
            variant: "ghost",
            label: "Hide Code App bar",
            help: "Restore with Show Code App bar in the command palette.",
            onPress: view.Handler(() => hideBar()),
          }),
        ]);
        const drawer = open
          ? ui.box({
            w: "full",
            fill: "surface-1",
            border: "border-weak",
            radius: 8,
            maxH: 520,
            scrollY: true,
            role: "region",
            label: "Code App workspace controls",
          }, [
            ui.row({ w: "full", gap: 8, align: "center", justify: "between", px: 16, py: 10 }, [
              ui.text("Code App workspace", { size: 13, weight: 600, color: "text-strong" }),
              ui.button({
                text: "Close",
                size: "small",
                variant: "ghost",
                label: "Close Code App controls",
                onPress: view.Handler(() => setDrawerOpen(false)),
              }),
            ]),
            ui.divider({}),
            workspaceControls.render(view),
          ])
          : null;
        return ui.col({ w: "full", gap: 0 }, cleanNodes(launcher, drawer));
      });
    },
  });

  ctx.AddCommand({
    id: "controls",
    title: "Open Code App controls",
    run: () => openControls(),
  });
  ctx.AddCommand({
    id: "show-bar",
    title: "Show Code App bar",
    run: () => showBar(),
  });

  ctx.AddMenuItem({
    menu: "session.panel",
    id: "panel",
    title: "Code App",
    opened: (sessionId) => Layout.PanelState("panel", sessionId) !== "closed",
    run: (sessionId) => {
      const targetId = sessionId || Sessions.Routed()?.id;
      if (targetId && openPanelForSession(targetId)) return;
      showBar();
      setDrawerOpen(true);
    },
  });

  ctx.AddPanel({
    id: "panel",
    title: "Code App",
    list: (sessionId, open) => {
      const ids = Array.isArray(open) ? open : [];
      return ids.some((id) => id === "panel" || id === "codeapp-js:panel")
        ? [{ instance: "panel", title: "Code App", fallback: true }]
        : [];
    },
    render: (view, props) => {
      const session = Sessions.Get(props.sessionId);
      const serverId = session ? session.serverId : undefined;
      const version = `${sessionPanel.version()}:${props.sessionId}:${props.directory}:${serverId || ""}`;
      return view.Memo("codeapp-panel", version, () => {
        if (!props.sessionId) return null;
        return ui.box({ w: "full", h: "full", scrollY: true }, [
          sessionPanel.render(view, {
            directory: props.directory,
            sessionId: props.sessionId,
            serverId,
            onBusy: undefined,
          }),
        ]);
      });
    },
  });

  ctx.AddSettingsPage({
    id: "codeapp",
    title: "Code App",
    entries: [{ id: "codeapp", title: "Code App controls", keywords: "cap power platform deploy dataverse environment mockups" }],
    render: (view) => {
      const version = workspaceControls.version();
      return view.Memo("codeapp-settings", version, () => ui.col({ w: "full", h: "full", scrollY: true }, [
        workspaceControls.render(view),
      ]));
    },
  });

  checkRestoredPanels();
});
