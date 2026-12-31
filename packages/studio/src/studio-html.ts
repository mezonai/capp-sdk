export function renderStudioHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Mezon Capp Studio — Signed .mza Builder &amp; Mobile QR Generator</title>
  <style>
    :root {
      --bg: #f4f6fb;
      --surface: #ffffff;
      --surface-alt: #f8fafc;
      --text: #0f172a;
      --muted: #64748b;
      --border: #cbd5e1;
      --primary: #4f46e5;
      --primary-hover: #4338ca;
      --success-bg: #ecfdf5;
      --success-fg: #047857;
      --danger-bg: #fef2f2;
      --danger-fg: #dc2626;
      --code-bg: #eef2ff;
    }
    body[data-theme="dark"] {
      --bg: #020617;
      --surface: #0f172a;
      --surface-alt: #1e293b;
      --text: #f8fafc;
      --muted: #94a3b8;
      --border: #334155;
      --primary: #6366f1;
      --primary-hover: #818cf8;
      --success-bg: #052e16;
      --success-fg: #4ade80;
      --danger-bg: #450a0a;
      --danger-fg: #f87171;
      --code-bg: #1e1b4b;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    header {
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      padding: 14px 24px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .brand { display: flex; flex-direction: column; gap: 2px; }
    .brand h1 { margin: 0; font-size: 19px; font-weight: 700; }
    .brand span { font-size: 12px; color: var(--muted); }
    .hdr-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .layout {
      max-width: 1320px;
      margin: 20px auto;
      padding: 0 20px 40px;
      display: grid;
      grid-template-columns: minmax(340px, 1.05fr) minmax(360px, 1fr);
      gap: 20px;
      align-items: start;
    }
    @media (max-width: 960px) {
      .layout { grid-template-columns: 1fr; }
    }
    .stack { display: flex; flex-direction: column; gap: 20px; }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 18px;
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
    }
    .card h2 {
      margin: 0 0 12px;
      font-size: 16px;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .tabs {
      display: flex;
      gap: 6px;
      background: var(--surface-alt);
      padding: 4px;
      border-radius: 10px;
      border: 1px solid var(--border);
      margin-bottom: 14px;
    }
    .tab-btn {
      flex: 1;
      border: none;
      background: transparent;
      color: var(--muted);
      padding: 8px 10px;
      border-radius: 7px;
      font-weight: 600;
      font-size: 13px;
      cursor: pointer;
    }
    .tab-btn.active {
      background: var(--surface);
      color: var(--text);
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
    }
    .field { margin-bottom: 12px; }
    .field-row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }
    label {
      display: block;
      font-size: 12px;
      font-weight: 600;
      color: var(--muted);
      margin-bottom: 4px;
    }
    input[type="text"],
    input[type="number"],
    input[type="url"],
    input[type="password"],
    select {
      width: 100%;
      padding: 9px 11px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface-alt);
      color: var(--text);
      font: inherit;
      font-size: 13px;
    }
    .checkbox-row {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      margin: 10px 0 14px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 8px 14px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface-alt);
      color: var(--text);
      font: inherit;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      text-decoration: none;
    }
    .btn:hover:not(:disabled) { border-color: var(--primary); }
    .btn.primary {
      background: var(--primary);
      color: #ffffff;
      border-color: transparent;
    }
    .btn.primary:hover:not(:disabled) { background: var(--primary-hover); }
    .btn.danger { color: var(--danger-fg); }
    .btn.sm { padding: 5px 10px; font-size: 12px; }
    .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
    .chip {
      font-size: 11px;
      padding: 4px 8px;
      border-radius: 999px;
      background: var(--code-bg);
      color: var(--text);
      border: 1px solid var(--border);
      cursor: pointer;
    }
    .chip.active { border-color: var(--primary); font-weight: 700; }
    .status-banner {
      padding: 9px 12px;
      border-radius: 8px;
      font-size: 13px;
      margin-bottom: 12px;
      display: none;
    }
    .status-banner.ok { display: block; background: var(--success-bg); color: var(--success-fg); }
    .status-banner.err { display: block; background: var(--danger-bg); color: var(--danger-fg); }
    .qr-box {
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 18px;
      background: var(--surface-alt);
      border: 1px solid var(--border);
      border-radius: 12px;
      gap: 12px;
    }
    .qr-frame {
      background: #ffffff;
      padding: 12px;
      border-radius: 12px;
      border: 1px solid #e2e8f0;
      display: flex;
      align-items: center;
      justify-content: center;
      min-width: 260px;
      min-height: 260px;
    }
    .qr-payload {
      width: 100%;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      padding: 8px 10px;
      border-radius: 8px;
      background: var(--surface);
      border: 1px solid var(--border);
      word-break: break-all;
    }
    .meta-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      margin-top: 12px;
    }
    .meta-cell {
      background: var(--surface-alt);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 10px;
      font-size: 12px;
    }
    .meta-cell .k { color: var(--muted); font-size: 11px; }
    .meta-cell .v { font-weight: 600; word-break: break-all; }
    .badge {
      display: inline-block;
      font-size: 11px;
      font-weight: 700;
      padding: 3px 8px;
      border-radius: 999px;
      background: var(--success-bg);
      color: var(--success-fg);
    }
    .key-box {
      background: var(--surface-alt);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px;
      font-size: 12px;
      margin-bottom: 10px;
    }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
    .dropzone {
      border: 2px dashed var(--border);
      border-radius: 10px;
      padding: 20px;
      text-align: center;
      background: var(--surface-alt);
      cursor: pointer;
      margin-bottom: 12px;
    }
    .dropzone.drag { border-color: var(--primary); }
    .bundle-list-wrap { max-width: 1320px; margin: 0 auto 40px; padding: 0 20px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid var(--border); vertical-align: middle; }
    th { font-size: 11px; text-transform: uppercase; color: var(--muted); }
    .hidden { display: none !important; }
  </style>
</head>
<body data-theme="light">
  <header>
    <div class="brand">
      <h1>Mezon Capp Studio — Signed .mza &amp; Mobile QR Generator</h1>
      <span>Create or upload .mza bundles, Ed25519-sign them, host with CORS, and scan from Mezon Android/iOS</span>
    </div>
    <div class="hdr-actions">
      <span id="hdr-server-info" style="font-size:12px;color:var(--muted);">Loading...</span>
      <button id="btn-theme" class="btn sm" type="button">Dark Theme</button>
    </div>
  </header>

  <div class="layout">
    <div class="stack">
      <section class="card">
        <h2>
          <span>1. Create &amp; Sign .mza Bundle</span>
          <span class="badge" id="doctor-pill">Ready</span>
        </h2>

        <div id="build-status" class="status-banner"></div>

        <div class="tabs">
          <button id="tab-template" class="tab-btn active" type="button">Build from Template</button>
          <button id="tab-upload" class="tab-btn" type="button">Upload Existing .mza</button>
        </div>

        <form id="form-template">
          <div class="field">
            <label for="tpl-select">Project Template</label>
            <select id="tpl-select"></select>
          </div>
          <div class="field-row">
            <div class="field">
              <label for="tpl-name">Display Name (Channel / App Name)</label>
              <input id="tpl-name" type="text" placeholder="Mezon Chess" value="Mezon Chess" />
            </div>
            <div class="field">
              <label for="tpl-id">Reverse-DNS App ID</label>
              <input id="tpl-id" type="text" placeholder="ai.mezon.chess-match" />
            </div>
          </div>
          <div class="field-row">
            <div class="field">
              <label for="tpl-version">Version (SemVer)</label>
              <input id="tpl-version" type="text" placeholder="1.0.0" />
            </div>
            <div class="field">
              <label for="tpl-version-code">Version Code</label>
              <input id="tpl-version-code" type="number" min="1" value="1" />
            </div>
          </div>
          <div class="field">
            <label for="tpl-api-origin">Backend API Origin Override (optional https://...)</label>
            <input id="tpl-api-origin" type="url" placeholder="https://chess-api.yourdomain.com" />
          </div>
          <label class="checkbox-row">
            <input id="tpl-dual-sign" type="checkbox" checked />
            <span>Dual-sign with Developer + Registry Ed25519 keys</span>
          </label>
          <button id="btn-build-sign" class="btn primary" type="submit" style="width:100%;">
            Build, Verify &amp; Sign .mza
          </button>
        </form>

        <form id="form-upload" class="hidden">
          <div id="upload-dropzone" class="dropzone">
            <div style="font-weight:600;margin-bottom:4px;">Drop unsigned or signed .mza here, or click to select</div>
            <div id="upload-file-label" style="font-size:12px;color:var(--muted);">Max 16 MB · Re-signed with active Ed25519 keys</div>
            <input id="upload-file-input" type="file" accept=".mza" class="hidden" />
          </div>
          <div class="field">
            <label for="upload-name">Display Name</label>
            <input id="upload-name" type="text" placeholder="Optional App Name" />
          </div>
          <label class="checkbox-row">
            <input id="upload-dual-sign" type="checkbox" checked />
            <span>Include Registry Signature</span>
          </label>
          <button id="btn-upload-sign" class="btn primary" type="submit" style="width:100%;">
            Sign Uploaded .mza
          </button>
        </form>
      </section>

      <section class="card">
        <h2>2. Ed25519 Signing Keys</h2>
        <div class="key-box">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
            <strong>Developer Key</strong>
            <div class="btn-row">
              <button id="btn-gen-dev-key" class="btn sm" type="button">Regenerate</button>
              <a id="btn-exp-dev-key" class="btn sm" href="/api/keys/export?kind=dev" download="dev.key.json">Export</a>
            </div>
          </div>
          <div>Key ID: <span id="dev-key-id" class="mono">-</span></div>
          <div>Public: <span id="dev-key-pub" class="mono">-</span></div>
        </div>

        <div class="key-box">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
            <strong>Registry Key (Optional Dual-Sign)</strong>
            <div class="btn-row">
              <button id="btn-gen-reg-key" class="btn sm" type="button">Generate</button>
              <a id="btn-exp-reg-key" class="btn sm" href="/api/keys/export?kind=registry" download="registry.key.json">Export</a>
            </div>
          </div>
          <div>Key ID: <span id="reg-key-id" class="mono">-</span></div>
          <div>Public: <span id="reg-key-pub" class="mono">-</span></div>
        </div>

        <details>
          <summary style="font-size:12px;font-weight:600;color:var(--muted);cursor:pointer;">Import existing KeyPair JSON</summary>
          <div style="margin-top:8px;">
            <div class="field-row">
              <select id="import-key-kind">
                <option value="dev">Developer Key</option>
                <option value="registry">Registry Key</option>
              </select>
              <input id="import-key-file" type="file" accept=".json" />
            </div>
          </div>
        </details>
      </section>
    </div>

    <div class="stack">
      <section class="card">
        <h2>
          <span>3. Mobile Scan QR &amp; Hosted Bundle</span>
          <span id="active-sig-badge" class="badge hidden">Ed25519 Verified</span>
        </h2>

        <div id="qr-status" class="status-banner"></div>

        <div class="field">
          <label for="base-url-input">Hosted Base URL (reachable by phone on LAN or HTTPS tunnel)</label>
          <input id="base-url-input" type="url" placeholder="http://192.168.1.x:4330" />
          <div id="lan-chips" class="chips"></div>
        </div>

        <div class="tabs">
          <button id="qr-tab-direct" class="tab-btn active" type="button">Direct .signed.mza QR (Mobile Scan)</button>
          <button id="qr-tab-appid" class="tab-btn" type="button">Mezon App ID QR (app/install)</button>
        </div>

        <div id="qr-direct-hint" style="font-size:12px;color:var(--muted);margin-bottom:10px;">
          Scan with <strong>Mezon Mobile QR Scanner</strong> (Android / iOS on <code>feat/mezon-capp-host</code>) to register this bundle URL and add it directly to a Clan Channel.
        </div>

        <div id="qr-appid-panel" class="hidden" style="margin-bottom:12px;">
          <div class="field-row" style="margin-bottom:10px;">
            <div class="field" style="margin-bottom:0;">
              <label for="manual-appid-input">Existing Mezon App ID</label>
              <input id="manual-appid-input" type="text" placeholder="e.g. 1840654321098765" />
            </div>
            <div style="display:flex;align-items:flex-end;">
              <button id="btn-link-appid" class="btn" type="button" style="width:100%;">Use App ID</button>
            </div>
          </div>

          <details style="background:var(--surface-alt);border:1px solid var(--border);border-radius:8px;padding:10px;">
            <summary style="font-size:12px;font-weight:700;cursor:pointer;">Publish Bundle to Mezon API (AddApp RPC)</summary>
            <div style="margin-top:10px;">
              <div class="field">
                <label for="mezon-api-url">Mezon API Base URL</label>
                <input id="mezon-api-url" type="url" placeholder="https://api.mezon.ai" />
              </div>
              <div class="field">
                <label for="mezon-bearer">User Session Bearer Token (not stored)</label>
                <input id="mezon-bearer" type="password" placeholder="Paste your Mezon access token" />
              </div>
              <button id="btn-publish-mezon" class="btn primary sm" type="button">Register App &amp; Generate app/install QR</button>
              <div id="mezon-publish-result" style="font-size:12px;margin-top:8px;"></div>
            </div>
          </details>
        </div>

        <div class="qr-box">
          <div id="qr-svg-container" class="qr-frame">
            <span style="font-size:13px;color:#64748b;">Build or select a signed bundle to view QR</span>
          </div>
          <div id="qr-payload-text" class="qr-payload">No QR generated yet</div>
          <div class="btn-row" style="justify-content:center;">
            <button id="btn-copy-qr" class="btn sm" type="button" disabled>Copy QR Link</button>
            <button id="btn-dl-svg" class="btn sm" type="button" disabled>Download SVG</button>
            <button id="btn-dl-png" class="btn sm" type="button" disabled>Download PNG</button>
            <button id="btn-copy-mza-url" class="btn sm" type="button" disabled>Copy .signed.mza URL</button>
            <a id="btn-dl-mza" class="btn primary sm hidden" href="#">Download .signed.mza</a>
          </div>
        </div>

        <div id="active-meta-grid" class="meta-grid hidden">
          <div class="meta-cell"><div class="k">App ID &amp; Version</div><div id="meta-id" class="v mono">-</div></div>
          <div class="meta-cell"><div class="k">Bundle Size &amp; Mode</div><div id="meta-size" class="v">-</div></div>
          <div class="meta-cell"><div class="k">SHA-256</div><div id="meta-sha" class="v mono">-</div></div>
          <div class="meta-cell"><div class="k">Allowlist &amp; Caps</div><div id="meta-caps" class="v mono">-</div></div>
        </div>
      </section>
    </div>
  </div>

  <section class="bundle-list-wrap">
    <div class="card">
      <h2>4. Hosted Signed Bundles</h2>
      <table>
        <thead>
          <tr>
            <th>Bundle</th>
            <th>App ID</th>
            <th>Version</th>
            <th>Size</th>
            <th>Signed Keys</th>
            <th>Mezon App ID</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody id="bundles-tbody">
          <tr><td colspan="7" style="color:var(--muted);">No signed bundles yet.</td></tr>
        </tbody>
      </table>
    </div>
  </section>

  <script>
  (function () {
    let state = null;
    let activeSlug = null;
    let qrMode = "direct";
    let uploadedMza = null;
    let currentQrSvg = "";
    let currentQrUrl = "";

    const $ = (id) => document.getElementById(id);

    function setBanner(el, msg, isErr) {
      if (!msg) {
        el.className = "status-banner";
        el.textContent = "";
        return;
      }
      el.className = "status-banner " + (isErr ? "err" : "ok");
      el.textContent = msg;
    }

    async function apiJson(url, opts) {
      const resp = await fetch(url, opts);
      const data = await resp.json().catch(() => ({ error: "Invalid JSON response" }));
      if (!resp.ok) throw new Error(data.error || ("HTTP " + resp.status));
      return data;
    }

    function activeBundle() {
      if (!state || !activeSlug) return null;
      return state.bundles.find((b) => b.slug === activeSlug) || null;
    }

    function normalizedBaseUrl() {
      const raw = ($("base-url-input").value || "").trim().replace(/\\/+$/, "");
      return raw || (state ? state.defaultBaseUrl : location.origin);
    }

    function computeActiveQrTarget(bundle) {
      if (!bundle) return "";
      const mzaUrl = normalizedBaseUrl() + "/bundles/" + encodeURIComponent(bundle.slug) + ".signed.mza";
      if (qrMode === "appid") {
        if (!bundle.mezonAppId) return "";
        return "https://mezon.ai/app/install/" + encodeURIComponent(bundle.mezonAppId);
      }
      const p = new URLSearchParams();
      p.set("url", mzaUrl);
      if (bundle.displayName) p.set("name", bundle.displayName);
      p.set("sha256", bundle.sha256Hex);
      return "https://mezon.ai/capp/install?" + p.toString();
    }

    async function refreshQrPreview() {
      const bundle = activeBundle();
      const box = $("qr-svg-container");
      const payloadEl = $("qr-payload-text");
      const dlMza = $("btn-dl-mza");

      if (!bundle) {
        currentQrSvg = "";
        currentQrUrl = "";
        box.innerHTML = '<span style="font-size:13px;color:#64748b;">Build or select a signed bundle to view QR</span>';
        payloadEl.textContent = "No QR generated yet";
        $("active-sig-badge").classList.add("hidden");
        $("active-meta-grid").classList.add("hidden");
        dlMza.classList.add("hidden");
        $("btn-copy-qr").disabled = true;
        $("btn-dl-svg").disabled = true;
        $("btn-dl-png").disabled = true;
        $("btn-copy-mza-url").disabled = true;
        return;
      }

      const mzaUrl = normalizedBaseUrl() + "/bundles/" + encodeURIComponent(bundle.slug) + ".signed.mza";
      dlMza.href = mzaUrl + "?download=1";
      dlMza.download = bundle.manifest.id + ".signed.mza";
      dlMza.classList.remove("hidden");
      $("btn-copy-mza-url").disabled = false;

      $("active-sig-badge").classList.remove("hidden");
      $("active-sig-badge").textContent = bundle.registryKeyIdHex ? "Dual Ed25519 Verified" : "Dev Ed25519 Verified";
      $("active-meta-grid").classList.remove("hidden");
      $("meta-id").textContent = bundle.manifest.id + " v" + bundle.manifest.version + " (#" + bundle.manifest.version_code + ")";
      $("meta-size").textContent = bundle.sizeBytes + " bytes · " + bundle.manifest.ui_mode;
      $("meta-sha").textContent = bundle.sha256Hex;
      $("meta-caps").textContent =
        (bundle.manifest.capabilities.network_allowlist.join(", ") || "no network") +
        (bundle.manifest.capabilities.sfu_voice_room ? " · voice_room" : "");
      if (bundle.mezonAppId && !$("manual-appid-input").value) {
        $("manual-appid-input").value = bundle.mezonAppId;
      }

      const qrTarget = computeActiveQrTarget(bundle);
      currentQrUrl = qrTarget;
      if (!qrTarget) {
        currentQrSvg = "";
        box.innerHTML = '<span style="font-size:13px;color:#64748b;">Link or publish a Mezon App ID above to generate app/install QR</span>';
        payloadEl.textContent = "Waiting for Mezon App ID...";
        $("btn-copy-qr").disabled = true;
        $("btn-dl-svg").disabled = true;
        $("btn-dl-png").disabled = true;
        return;
      }

      payloadEl.textContent = qrTarget;
      try {
        const resp = await fetch("/api/qr.svg?data=" + encodeURIComponent(qrTarget));
        if (!resp.ok) throw new Error(await resp.text());
        const svg = await resp.text();
        currentQrSvg = svg;
        box.innerHTML = svg;
        $("btn-copy-qr").disabled = false;
        $("btn-dl-svg").disabled = false;
        $("btn-dl-png").disabled = false;
      } catch (err) {
        currentQrSvg = "";
        const errSpan = document.createElement("span");
        errSpan.style.color = "#dc2626";
        errSpan.style.fontSize = "12px";
        errSpan.textContent = "QR error: " + String(err);
        box.replaceChildren(errSpan);
      }
    }

    function applyTemplateDefaults(tplName) {
      if (!state) return;
      const tpl = state.templates.find((t) => t.name === tplName);
      if (!tpl) return;
      $("tpl-id").value = tpl.manifest.id;
      $("tpl-version").value = tpl.manifest.version;
      $("tpl-version-code").value = String(tpl.manifest.version_code);
      $("tpl-name").value = tpl.displayName;
      const firstNet = tpl.manifest.capabilities.network_allowlist[0] || "";
      $("tpl-api-origin").value = firstNet;
    }

    function renderBundlesTable() {
      const tbody = $("bundles-tbody");
      if (!state || state.bundles.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" style="color:var(--muted);">No signed bundles yet.</td></tr>';
        return;
      }
      tbody.replaceChildren();
      for (const b of state.bundles) {
        const tr = document.createElement("tr");
        if (b.slug === activeSlug) {
          tr.style.background = "var(--code-bg)";
        }

        const tdName = document.createElement("td");
        tdName.textContent = b.displayName + " (" + b.slug + ")";
        const tdId = document.createElement("td");
        tdId.className = "mono";
        tdId.textContent = b.manifest.id;
        const tdVer = document.createElement("td");
        tdVer.textContent = b.manifest.version;
        const tdSize = document.createElement("td");
        tdSize.textContent = b.sizeBytes + " B";
        const tdSigs = document.createElement("td");
        tdSigs.className = "mono";
        tdSigs.textContent = b.registryKeyIdHex ? b.devKeyIdHex + " + " + b.registryKeyIdHex : b.devKeyIdHex;
        const tdApp = document.createElement("td");
        tdApp.className = "mono";
        tdApp.textContent = b.mezonAppId || "-";

        const tdAct = document.createElement("td");
        const actWrap = document.createElement("div");
        actWrap.className = "btn-row";

        const btnSelect = document.createElement("button");
        btnSelect.type = "button";
        btnSelect.className = "btn sm primary";
        btnSelect.textContent = "QR / Select";
        btnSelect.addEventListener("click", () => {
          activeSlug = b.slug;
          $("manual-appid-input").value = b.mezonAppId || "";
          renderBundlesTable();
          void refreshQrPreview();
        });

        const btnDel = document.createElement("button");
        btnDel.type = "button";
        btnDel.className = "btn sm danger";
        btnDel.textContent = "Delete";
        btnDel.addEventListener("click", async () => {
          await apiJson("/api/bundles/" + encodeURIComponent(b.slug), { method: "DELETE" });
          if (activeSlug === b.slug) activeSlug = null;
          await loadState();
        });

        actWrap.appendChild(btnSelect);
        actWrap.appendChild(btnDel);
        tdAct.appendChild(actWrap);

        tr.append(tdName, tdId, tdVer, tdSize, tdSigs, tdApp, tdAct);
        tbody.appendChild(tr);
      }
    }

    function renderLanChips() {
      const wrap = $("lan-chips");
      wrap.replaceChildren();
      if (!state) return;
      const cur = $("base-url-input").value.trim();
      for (const u of state.candidateBaseUrls) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "chip" + (cur === u ? " active" : "");
        btn.textContent = u;
        btn.addEventListener("click", () => {
          $("base-url-input").value = u;
          renderLanChips();
          void refreshQrPreview();
        });
        wrap.appendChild(btn);
      }
    }

    async function loadState() {
      state = await apiJson("/api/state");
      $("hdr-server-info").textContent = "Bundles: " + state.bundles.length + " · Default URL: " + state.defaultBaseUrl;
      $("dev-key-id").textContent = state.keys.dev.keyIdHex;
      $("dev-key-pub").textContent = state.keys.dev.publicKeyHex;
      if (state.keys.registry) {
        $("reg-key-id").textContent = state.keys.registry.keyIdHex;
        $("reg-key-pub").textContent = state.keys.registry.publicKeyHex;
        $("btn-exp-reg-key").classList.remove("hidden");
      } else {
        $("reg-key-id").textContent = "Not generated (Dev-only mode)";
        $("reg-key-pub").textContent = "-";
        $("btn-exp-reg-key").classList.add("hidden");
      }

      if (!$("base-url-input").value) {
        $("base-url-input").value = state.defaultBaseUrl;
      }
      renderLanChips();

      const sel = $("tpl-select");
      const prevTpl = sel.value;
      sel.replaceChildren();
      for (const t of state.templates) {
        const opt = document.createElement("option");
        opt.value = t.name;
        opt.textContent = t.displayName + " (" + t.manifest.id + ")";
        sel.appendChild(opt);
      }
      if (prevTpl && state.templates.some((t) => t.name === prevTpl)) {
        sel.value = prevTpl;
      } else if (state.templates.length > 0) {
        sel.value = state.templates[0].name;
        applyTemplateDefaults(sel.value);
      }

      if (!activeSlug && state.bundles.length > 0) {
        activeSlug = state.bundles[0].slug;
      }
      renderBundlesTable();
      await refreshQrPreview();
    }

    $("btn-theme").addEventListener("click", () => {
      const next = document.body.dataset.theme === "dark" ? "light" : "dark";
      document.body.dataset.theme = next;
      $("btn-theme").textContent = next === "dark" ? "Light Theme" : "Dark Theme";
    });

    $("tab-template").addEventListener("click", () => {
      $("tab-template").classList.add("active");
      $("tab-upload").classList.remove("active");
      $("form-template").classList.remove("hidden");
      $("form-upload").classList.add("hidden");
    });

    $("tab-upload").addEventListener("click", () => {
      $("tab-upload").classList.add("active");
      $("tab-template").classList.remove("active");
      $("form-upload").classList.remove("hidden");
      $("form-template").classList.add("hidden");
    });

    $("qr-tab-direct").addEventListener("click", () => {
      qrMode = "direct";
      $("qr-tab-direct").classList.add("active");
      $("qr-tab-appid").classList.remove("active");
      $("qr-direct-hint").classList.remove("hidden");
      $("qr-appid-panel").classList.add("hidden");
      void refreshQrPreview();
    });

    $("qr-tab-appid").addEventListener("click", () => {
      qrMode = "appid";
      $("qr-tab-appid").classList.add("active");
      $("qr-tab-direct").classList.remove("active");
      $("qr-direct-hint").classList.add("hidden");
      $("qr-appid-panel").classList.remove("hidden");
      void refreshQrPreview();
    });

    $("tpl-select").addEventListener("change", (ev) => {
      applyTemplateDefaults(ev.target.value);
    });

    $("base-url-input").addEventListener("input", () => {
      renderLanChips();
      void refreshQrPreview();
    });

    $("form-template").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const btn = $("btn-build-sign");
      btn.disabled = true;
      setBanner($("build-status"), "", false);
      $("doctor-pill").textContent = "Building...";
      try {
        const res = await apiJson("/api/build-and-sign", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            template: $("tpl-select").value,
            displayName: $("tpl-name").value.trim(),
            id: $("tpl-id").value.trim(),
            version: $("tpl-version").value.trim(),
            versionCode: Number($("tpl-version-code").value),
            apiOrigin: $("tpl-api-origin").value.trim() || undefined,
            includeRegistrySig: $("tpl-dual-sign").checked,
          }),
        });
        activeSlug = res.bundle.slug;
        $("doctor-pill").textContent = "Doctor OK";
        setBanner($("build-status"), "Built & signed " + res.bundle.manifest.id + " (" + res.bundle.sizeBytes + " bytes)", false);
        await loadState();
      } catch (err) {
        $("doctor-pill").textContent = "Error";
        setBanner($("build-status"), String(err.message || err), true);
      } finally {
        btn.disabled = false;
      }
    });

    function loadMzaFile(file) {
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const bytes = new Uint8Array(reader.result);
        let bin = "";
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        uploadedMza = { filename: file.name, base64: btoa(bin) };
        $("upload-file-label").textContent = file.name + " (" + bytes.length + " bytes ready to sign)";
        if (!$("upload-name").value) {
          $("upload-name").value = file.name.replace(/\\.mza$/i, "");
        }
      };
      reader.readAsArrayBuffer(file);
    }

    $("upload-dropzone").addEventListener("click", () => $("upload-file-input").click());
    $("upload-file-input").addEventListener("change", (ev) => loadMzaFile(ev.target.files[0]));
    $("upload-dropzone").addEventListener("dragover", (ev) => {
      ev.preventDefault();
      $("upload-dropzone").classList.add("drag");
    });
    $("upload-dropzone").addEventListener("dragleave", () => $("upload-dropzone").classList.remove("drag"));
    $("upload-dropzone").addEventListener("drop", (ev) => {
      ev.preventDefault();
      $("upload-dropzone").classList.remove("drag");
      loadMzaFile(ev.dataTransfer.files[0]);
    });

    $("form-upload").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (!uploadedMza) {
        setBanner($("build-status"), "Select a .mza file first", true);
        return;
      }
      const btn = $("btn-upload-sign");
      btn.disabled = true;
      setBanner($("build-status"), "", false);
      try {
        const res = await apiJson("/api/upload-and-sign", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            filename: uploadedMza.filename,
            mzaBase64: uploadedMza.base64,
            displayName: $("upload-name").value.trim() || undefined,
            includeRegistrySig: $("upload-dual-sign").checked,
          }),
        });
        activeSlug = res.bundle.slug;
        setBanner($("build-status"), "Signed uploaded bundle: " + res.bundle.manifest.id, false);
        await loadState();
      } catch (err) {
        setBanner($("build-status"), String(err.message || err), true);
      } finally {
        btn.disabled = false;
      }
    });

    $("btn-gen-dev-key").addEventListener("click", async () => {
      await apiJson("/api/keys/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "dev" }),
      });
      await loadState();
    });

    $("btn-gen-reg-key").addEventListener("click", async () => {
      await apiJson("/api/keys/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "registry" }),
      });
      await loadState();
    });

    $("import-key-file").addEventListener("change", (ev) => {
      const file = ev.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const keyPair = JSON.parse(String(reader.result));
          await apiJson("/api/keys/import", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ kind: $("import-key-kind").value, keyPair }),
          });
          setBanner($("build-status"), "Imported keypair", false);
          await loadState();
        } catch (err) {
          setBanner($("build-status"), String(err.message || err), true);
        }
      };
      reader.readAsText(file);
    });

    $("btn-link-appid").addEventListener("click", async () => {
      const bundle = activeBundle();
      if (!bundle) return;
      setBanner($("qr-status"), "", false);
      try {
        await apiJson("/api/bundles/" + encodeURIComponent(bundle.slug) + "/link-app", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ appId: $("manual-appid-input").value.trim() }),
        });
        setBanner($("qr-status"), "Linked Mezon App ID", false);
        await loadState();
      } catch (err) {
        setBanner($("qr-status"), String(err.message || err), true);
      }
    });

    $("btn-publish-mezon").addEventListener("click", async () => {
      const bundle = activeBundle();
      if (!bundle) return;
      const btn = $("btn-publish-mezon");
      btn.disabled = true;
      setBanner($("qr-status"), "", false);
      try {
        const res = await apiJson("/api/bundles/" + encodeURIComponent(bundle.slug) + "/register-mezon", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            apiUrl: $("mezon-api-url").value.trim(),
            bearerToken: $("mezon-bearer").value.trim(),
            baseUrl: normalizedBaseUrl(),
          }),
        });
        $("manual-appid-input").value = res.appId;
        const pubRes = $("mezon-publish-result");
        pubRes.replaceChildren();
        pubRes.append(document.createTextNode("Registered App ID "));
        const idCode = document.createElement("code");
        idCode.className = "mono";
        idCode.textContent = String(res.appId || "");
        pubRes.append(idCode);
        if (res.appToken) {
          pubRes.append(document.createTextNode(" · App Token: "));
          const tokCode = document.createElement("code");
          tokCode.className = "mono";
          tokCode.textContent = String(res.appToken);
          pubRes.append(tokCode);
        }
        setBanner($("qr-status"), "Published to Mezon API! QR updated to app/install/" + res.appId, false);
        await loadState();
      } catch (err) {
        setBanner($("qr-status"), String(err.message || err), true);
      } finally {
        btn.disabled = false;
      }
    });

    async function copyText(text, label) {
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        setBanner($("qr-status"), "Copied " + label + " to clipboard", false);
      } catch {
        setBanner($("qr-status"), label + ": " + text, false);
      }
    }

    $("btn-copy-qr").addEventListener("click", () => void copyText(currentQrUrl, "QR URL"));
    $("btn-copy-mza-url").addEventListener("click", () => {
      const b = activeBundle();
      if (!b) return;
      void copyText(normalizedBaseUrl() + "/bundles/" + encodeURIComponent(b.slug) + ".signed.mza", ".signed.mza URL");
    });

    $("btn-dl-svg").addEventListener("click", () => {
      const b = activeBundle();
      if (!b || !currentQrSvg) return;
      const blob = new Blob([currentQrSvg], { type: "image/svg+xml" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = b.slug + "-qr.svg";
      a.click();
      URL.revokeObjectURL(url);
    });

    $("btn-dl-png").addEventListener("click", () => {
      const b = activeBundle();
      if (!b || !currentQrSvg) return;
      const img = new Image();
      const svgBlob = new Blob([currentQrSvg], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(svgBlob);
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = 560;
        canvas.height = 560;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        canvas.toBlob((pngBlob) => {
          if (!pngBlob) return;
          const pngUrl = URL.createObjectURL(pngBlob);
          const a = document.createElement("a");
          a.href = pngUrl;
          a.download = b.slug + "-qr.png";
          a.click();
          URL.revokeObjectURL(pngUrl);
        }, "image/png");
      };
      img.src = url;
    });

    loadState().catch((err) => {
      setBanner($("build-status"), "Failed to initialize Studio: " + String(err), true);
    });
  })();
  </script>
</body>
</html>`;
}
