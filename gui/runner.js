const RPC_ID = "codeapp-js";

function requestOptions(server, directory) {
  const options = { directory };
  if (server) options.server = server;
  return options;
}

function responseError(res) {
  if (typeof res.error === "string" && res.error) return res.error;
  const json = res.json;
  if (typeof json === "string" && json) {
    try {
      const parsed = JSON.parse(json);
      if (parsed && typeof parsed === "object") {
        if (typeof parsed.message === "string") return parsed.message;
        if (typeof parsed.error === "string") return parsed.error;
        if (parsed.error && typeof parsed.error.message === "string") return parsed.error.message;
      }
    } catch {
      // Plain text error body.
    }
    return json;
  }
  if (json && typeof json === "object") {
    if (typeof json.message === "string") return json.message;
    if (typeof json.error === "string") return json.error;
    if (json.error && typeof json.error.message === "string") return json.error.message;
  }
  if (typeof res.text === "string" && res.text.trim()) return res.text;
  return `Request failed (${res.status ?? "unknown"}).`;
}

function readResponse(res) {
  if (res.json !== undefined) return res.json;
  if (typeof res.text === "string" && res.text.length) {
    try { return JSON.parse(res.text); } catch { return res.text; }
  }
  return undefined;
}

// Every call names a workspace, including calls made before a chat exists.
// Services are read on each call: the server can reconnect or restart.
function createRunner(Server, target) {
  const scoped = () => {
    const current = target() || {};
    const directory = current.directory;
    if (!directory || !String(directory).trim()) throw new Error("Choose a project folder first.");
    return { server: current.server, directory };
  };
  const call = async (method, input) => {
    const { server, directory } = scoped();
    const res = await Server.RpcAsync(RPC_ID, method, input, requestOptions(server, directory));
    if (!res || typeof res !== "object") throw new Error("No response from the Code App service.");
    if (!res.ok) throw new Error(responseError(res));
    return res;
  };
  const decode = (res) => {
    let value = readResponse(res);
    if (typeof value === "string") {
      try { value = JSON.parse(value); } catch { throw new Error("Unexpected response from the Code App service."); }
    }
    return value;
  };
  return {
    execute: async (name, input) => {
      const value = readResponse(await call("execute", { name, input }));
      return typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2);
    },
    list: async (kind, overlay = {}) => {
      const value = decode(await call("list", { kind, ...overlay }));
      if (!Array.isArray(value)) throw new Error("Unexpected response from the Code App service.");
      return value;
    },
    project: async () => {
      const value = decode(await call("project", {}));
      if (!value || typeof value !== "object") throw new Error("Unexpected response from the Code App service.");
      return value;
    },
  };
}

module.exports = { createRunner, requestOptions, RPC_ID };
