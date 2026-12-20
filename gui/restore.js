const { createRunner } = require("./runner");

const OWN_TAB_KEYS = new Set(["codeapp-js:panel", "codeapp-js:controls", "panel", "controls"]);

function sessionWorkspaceKey(session) {
  return `${session.serverId || ""}\n${session.directory || ""}`;
}

// Earlier plugin versions auto-opened tabs and persisted them on every project.
// Retire only our restored tabs after a positive, read-only non-Code-App check.
// Never close other plugins' panels or a tab explicitly opened during the check.
async function pruneRestoredPanel(api, session, explicitlyOpened) {
  if (!session || !session.directory) return;
  const key = sessionWorkspaceKey(session);
  if (explicitlyOpened.has(key)) return;
  let stored;
  try {
    stored = api.Layout.StoredPanels(session.id) || [];
  } catch {
    return;
  }
  const restored = stored.filter((id) => OWN_TAB_KEYS.has(id));
  if (!restored.length) return;
  try {
    const runner = createRunner(api.Server, () => ({ server: session.serverId, directory: session.directory }));
    const project = await runner.project();
    if (project.isCodeApp !== false || explicitlyOpened.has(key)) return;
    for (const id of restored) {
      try {
        api.Layout.ClosePanel(id, { sessionId: session.id });
      } catch {
        // Keep closing the rest if one stale tab id is no longer recognized.
      }
    }
  } catch {
    // Unreachable/older servers and filesystem errors are not proof that this
    // is an ordinary project. Leave the layout untouched in those cases.
  }
}

module.exports = { pruneRestoredPanel, sessionWorkspaceKey };
