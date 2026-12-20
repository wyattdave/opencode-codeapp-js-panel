// Operation definitions mirror the server RPC's `execute` names in rpc.mjs.
const text = (key, label, required = false, placeholder) => ({ key, label, required, placeholder });
const pick = (key, label, resource) => ({ key, label, resource, required: true });

const operations = [
  { name: "sign-in", label: "Sign in to Power Apps", group: "Getting started", description: "Sign in using the Power Apps authentication flow. No chat, model request, or existing app configuration is required.", action: "Sign in to Power Apps", fields: [] },
  { name: "change-account", label: "Change authentication account", group: "Getting started", description: "Clear cached authentication and show the Power Apps account picker.", action: "Change account", fields: [] },
  { name: "sign-out", label: "Log out", group: "Getting started", description: "Clear the cached Power Platform login. This affects other CAP sessions using the same authentication cache.", action: "Log out", fields: [] },
  { name: "setup", label: "Set up workspace", group: "Workspace", description: "Copy the app template and install the bundled codeapp agent as the project default. Existing files are preserved except supplied app metadata and the HTML title.", action: "Set up workspace", fields: [text("appDisplayName", "App name"), text("description", "Description"), text("logoPath", "Logo path"), { key: "skills", label: "Include bundled skills", type: "checkbox" }] },
  { name: "skills", label: "Browse skills", group: "Workspace", description: "Read a skill bundled with codeapp-js. Browsing does not install skills or change the workspace.", action: "Read selected skill", fields: [pick("skill", "Skill", "skills")] },
  { name: "import", label: "Import app", group: "Workspace", description: "Import a solution into dist/ and update power.config.json. Existing app files may be replaced.", action: "Import selected app", fields: [pick("app", "Code App", "apps")] },
  { name: "list-mockups", label: "Browse mockups", group: "Workspace", description: "Find HTML mockups in agent/. Choose a file to open in Review.", action: "Refresh mockups", fields: [] },
  { name: "change-environment", label: "Change environment", group: "Power Platform", description: "Remember the selected environment and update workspace configuration only if it already exists. Setup uses the remembered selection.", action: "Use selected environment", fields: [pick("target", "Environment", "environments")] },
  { name: "deploy", label: "Deploy app", group: "Power Platform", description: "Push the workspace app to Power Platform.", action: "Deploy app", fields: [text("solutionId", "Solution ID (optional)"), { key: "debugger", label: "Enable debugger", type: "checkbox" }] },
  { name: "debugger", label: "Toggle debugger", group: "Power Platform", description: "Add or remove the debugger bootstrap in the current app build. This does not deploy; use Deploy app separately.", action: "Toggle debugger", fields: [] },
  { name: "add-dataverse", label: "Add Dataverse table", group: "Data & automation", description: "Generate a data source for an existing Dataverse table.", action: "Add selected table", fields: [pick("table", "Dataverse table", "tables")] },
  { name: "add-connector", label: "Add connector", group: "Data & automation", description: "Generate a connector using its first available connection. Sign in or create a connection in Power Apps first.", action: "Add selected connector", fields: [pick("apiName", "Connector", "connectors")] },
  { name: "add-flow", label: "Add flow", group: "Data & automation", description: "Generate a connector for an existing Power Automate flow. Choose from the list or enter a flow ID directly.", action: "Add selected flow", fields: [pick("flowId", "Power Automate flow", "flows"), text("flowId", "Flow ID (manual entry)")] },
  { name: "add-environment-variable", label: "Create environment variable", group: "Data & automation", description: "Create a JSON environment variable in Dataverse.", action: "Create environment variable", fields: [text("name", "Display name", true), text("publisherPrefix", "Publisher prefix", true), { key: "value", label: "JSON object value", type: "textarea", required: true, placeholder: "{\"enabled\": true}" }] },
  { name: "create-table", label: "Create Dataverse table", group: "Data & automation", description: "Create a Dataverse table and optional columns.", action: "Create table", fields: [text("displayName", "Display name", true), text("schemaName", "Schema name"), text("pluralName", "Plural name"), text("primaryDisplayName", "Primary name column"), text("publisherPrefix", "Publisher prefix"), text("ownershipType", "Ownership", false, "UserOwned or OrganizationOwned"), text("description", "Description"), { key: "fields", label: "Columns (one per line)", type: "fields", placeholder: "Title:text\nStatus:choice:New|Active" }] },
];

function formInput(values) {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === "boolean" || String(value ?? "").trim() !== "")
    .map(([key, value]) => [key, key === "fields" && typeof value === "string" ? value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : value]));
}

module.exports = { operations, formInput };
