/** Typed REST & GitHub OAuth API client (subpath-safe relative URLs for / and /test/) */

async function request(url, options = {}) {
  const res = await fetch(url, {
    credentials: "include",
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { detail: text };
  }
  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || `HTTP ${res.status}`;
    const err = new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
    err.status = res.status;
    throw err;
  }
  return data;
}

export const api = {
  getMe() {
    return request("auth/me");
  },

  logout() {
    return request("auth/logout", { method: "POST" });
  },

  approveDeviceAuth(user_code) {
    return request("api/v1/auth/device/approve", {
      method: "POST",
      body: JSON.stringify({ user_code }),
    });
  },

  createProbeSession() {
    return request("api/v1/probe/session", { method: "POST" });
  },

  getProbeSession(token) {
    return request(`api/v1/probe/session/${encodeURIComponent(token)}`);
  },

  startBench(mode, hwMeta = {}) {
    return request("api/v1/bench/start", {
      method: "POST",
      body: JSON.stringify({ mode, ...hwMeta }),
    });
  },

  sendHeartbeat(ticket, stage, step_key) {
    return request("api/v1/bench/heartbeat", {
      method: "POST",
      body: JSON.stringify({ ticket, stage, step_key }),
    });
  },

  getStats() {
    return request("api/v1/stats");
  },

  getLeaderboard(params = {}) {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "" && v !== "all") {
        qs.set(k, String(v));
      }
    });
    return request(`api/v1/leaderboard?${qs.toString()}`);
  },

  getRun(id) {
    return request(`api/v1/submissions/${encodeURIComponent(id)}`);
  },

  identifySoc(payload) {
    return request("api/v1/identify-soc", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  submitRun(payload) {
    return request("api/v1/submissions", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  getCatalogSocs(q = "") {
    const qs = q ? `?q=${encodeURIComponent(q)}` : "";
    return request(`api/v1/catalog/socs${qs}`);
  },
};
