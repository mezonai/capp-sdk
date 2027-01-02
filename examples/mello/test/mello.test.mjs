import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { CapabilityBroker, ShadowDomRenderer, WasmCappSandbox } from "@mezon/capp-host-web";
import { generateEd25519KeyPair } from "@mezon/capp-bundle";
import { generateMezonWebAppData } from "@mezon/capp-sdk/auth";

const here = path.dirname(fileURLToPath(import.meta.url));
const exampleDir = path.resolve(here, "..");
const wasmPath = path.join(exampleDir, "dist", "app.wasm");
const manifestPath = path.join(exampleDir, "mezon.app.json");

const MELLO_API = "https://mello.mezon.vn/api";
const NUMERIC_MEZON_USER_ID = 1840651785483718;

function findButton(shadow, label) {
  return Array.from(shadow.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === label
  );
}

function shadowText(shadow) {
  return shadow.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

async function flushAsync(ms = 40) {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, ms / 6));
  }
}

async function mountHarness({ fetcher, initialKv = {}, authDateSec = Math.floor(Date.now() / 1000) }) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const wasmBytes = new Uint8Array(fs.readFileSync(wasmPath));
  const authKeys = generateEd25519KeyPair();
  const appToken = "test-mello-app-token";
  const postedCards = [];
  const openedLinks = [];

  const win = new Window({ url: "https://host.mezon.test/" });
  const prevDoc = globalThis.document;
  const prevWindow = globalThis.window;
  globalThis.document = win.document;
  globalThis.window = win;

  const container = win.document.createElement("div");
  win.document.body.appendChild(container);

  let sandbox;
  let renderer;
  let broker;
  let pendingQueue = Promise.resolve();

  const dispatchCapPacket = (pkt) => {
    const copy = pkt.slice();
    pendingQueue = pendingQueue.then(async () => {
      const resp = await broker.handleCapCallBytes(copy);
      if (resp && sandbox) {
        sandbox.receiveHostMessage(resp);
      }
    });
  };

  broker = new CapabilityBroker({
    manifest,
    platform: "web",
    userId: String(NUMERIC_MEZON_USER_ID),
    channelId: "chan-mello-1",
    authPrivateKeyHex: authKeys.privateKeyHex,
    authPublicKeyHex: authKeys.publicKeyHex,
    hostSessionAppToken: appToken,
    getHostSession: () =>
      generateMezonWebAppData({
        appToken,
        queryId: `q_${crypto.randomBytes(4).toString("hex")}`,
        authDate: authDateSec,
        user: {
          id: NUMERIC_MEZON_USER_ID,
          username: "alice.nguyen",
          display_name: "Alice Nguyen",
          avatar_url: "",
        },
      }),
    netDeps: {
      dnsLookup: async () => ["203.0.113.20"],
      fetcher,
    },
    onPostCard: (card) => postedCards.push(card),
    onOpenDeepLink: (target) => openedLinks.push(target),
    onControlMessage: (bytes) => sandbox?.receiveHostMessage(bytes),
  });

  for (const [k, v] of Object.entries(initialKv)) {
    broker.kv.set(k, v);
  }

  renderer = new ShadowDomRenderer(container, {
    sendControlMessage: (bytes) => sandbox.receiveHostMessage(bytes),
    mintGestureToken: () => broker.gestures.mint(),
    theme: "dark",
    dir: "ltr",
  });

  sandbox = await WasmCappSandbox.create(wasmBytes, {
    onCommit: (pkt) => renderer.applyCommit(pkt),
    onCapCall: (pkt) => dispatchCapPacket(pkt),
  });

  sandbox.mount({
    instanceId: "inst-mello-1",
    platform: "web",
    hostVersion: "2.4.0",
    supportedFeatures: ["chat_card_post"],
    user: { scopedId: String(NUMERIC_MEZON_USER_ID), displayName: "Alice Nguyen" },
    channel: { scopedId: "chan-mello-1", type: "text" },
  });

  const settle = async () => {
    for (let i = 0; i < 12; i++) {
      await pendingQueue;
      await flushAsync(20);
    }
    await pendingQueue;
  };

  await settle();

  const shadow = container.shadowRoot;
  const cleanup = () => {
    sandbox.unmount();
    win.close();
    globalThis.document = prevDoc;
    globalThis.window = prevWindow;
  };

  return { win, shadow, broker, postedCards, openedLinks, settle, cleanup };
}

function sampleBoard1() {
  return {
    id: "board-1",
    workspace_id: "ws-1",
    name: "Mello Platform",
    code: "MEL",
    columns: [
      {
        id: "col-todo",
        name: "To Do",
        position: 0,
        color: "#579dff",
        tickets: [
          // Intentionally out of order using Mello's real 1 << 32 sparse int64 positions
          {
            id: "t-15",
            ticket_number: 15,
            ticket_code: "MEL-15",
            title: "Third ticket at 2x gap",
            description: "",
            position: 8589934592,
            labels: [],
            members: [],
            comment_count: 0,
            attachment_count: 0,
            github_link_count: 0,
            github_link_kinds: [],
            checklist_item_count: 0,
            checklist_checked_count: 0,
            custom_fields: [],
          },
          {
            id: "t-12",
            ticket_number: 12,
            ticket_code: "MEL-12",
            title: "Ship Wasm Kanban board viewer",
            description: "Read-only board view for Mezon",
            position: 4294967296,
            end_date: "2020-01-01T00:00:00Z",
            pic_user: { id: "u1", name: "Alice Nguyen", email: "alice@ncc.asia" },
            labels: [{ id: "lbl-1", name: "Feature", color: "#579dff" }],
            members: [{ user_id: "u1", name: "Alice Nguyen", email: "alice@ncc.asia" }],
            comment_count: 4,
            attachment_count: 1,
            github_link_count: 2,
            github_link_kinds: ["pull_request", "issue"],
            checklist_item_count: 5,
            checklist_checked_count: 3,
            custom_fields: [
              {
                field_id: "cf-1",
                name: "Priority",
                type: "dropdown",
                value: "high",
                options: [{ id: "high", label: "High Priority", color: "#e26a2c" }],
                is_visible_on_card: true,
                position: 0,
              },
              {
                field_id: "cf-2",
                name: "Hidden Field",
                type: "text",
                display_value: "ShouldNotAppear",
                is_visible_on_card: false,
                position: 1,
              },
              {
                field_id: "cf-3",
                name: "QA Ready",
                type: "checkbox",
                value: true,
                is_visible_on_card: true,
                position: 2,
              },
            ],
          },
          {
            id: "t-13",
            ticket_number: 13,
            ticket_code: "",
            title: "Fix login redirect edge case",
            description: "",
            position: 6442450944,
            labels: [{ id: "lbl-2", name: "Bug", color: "#f87462" }],
            members: [],
            comment_count: 0,
            attachment_count: 0,
            github_link_count: 0,
            github_link_kinds: [],
            checklist_item_count: 0,
            checklist_checked_count: 0,
            custom_fields: [],
          },
          {
            id: "t-11",
            ticket_number: 11,
            ticket_code: "MEL-11",
            title: "Prepended negative sparse ticket",
            description: "",
            position: -4294967296,
            labels: [],
            members: [],
            comment_count: 0,
            attachment_count: 0,
            github_link_count: 0,
            github_link_kinds: [],
            checklist_item_count: 0,
            checklist_checked_count: 0,
            custom_fields: [],
          },
        ],
      },
      {
        id: "col-prog",
        name: "In Progress",
        position: 1,
        color: "#faa53d",
        tickets: [
          {
            id: "t-14",
            ticket_number: 14,
            ticket_code: "MEL-14",
            title: "Audit KV token persistence",
            description: "",
            position: 4294967296,
            labels: [],
            members: [{ user_id: "u2", name: "Bob Tran", email: "bob@ncc.asia" }],
            comment_count: 1,
            attachment_count: 0,
            github_link_count: 0,
            github_link_kinds: [],
            checklist_item_count: 2,
            checklist_checked_count: 1,
            custom_fields: [],
          },
        ],
      },
      {
        id: "col-done",
        name: "Done",
        position: 2,
        color: "#4bce97",
        tickets: [
          {
            id: "t-10",
            ticket_number: 10,
            ticket_code: "MEL-10",
            title: "Set up Mello API allowlist",
            description: "",
            position: 4294967296,
            end_date: "2020-01-01T00:00:00Z",
            labels: [{ id: "lbl-3", name: "Chore", color: "#8590a2" }],
            members: [],
            comment_count: 0,
            attachment_count: 0,
            github_link_count: 0,
            github_link_kinds: [],
            checklist_item_count: 0,
            checklist_checked_count: 0,
            custom_fields: [],
          },
        ],
      },
    ],
  };
}

function sampleBoard2() {
  return {
    id: "board-2",
    workspace_id: "ws-1",
    name: "API Roadmap",
    code: "API",
    columns: [
      {
        id: "col-api-1",
        name: "Backlog",
        position: 0,
        color: "#8590a2",
        tickets: [
          {
            id: "a-1",
            ticket_number: 1,
            ticket_code: "API-1",
            title: "Document webhook retry policy",
            description: "",
            position: 4294967296,
            labels: [{ id: "lbl-docs", name: "Docs", color: "#579dff" }],
            members: [],
            comment_count: 0,
            attachment_count: 0,
            github_link_count: 0,
            github_link_kinds: [],
            checklist_item_count: 0,
            checklist_checked_count: 0,
            custom_fields: [],
          },
        ],
      },
    ],
  };
}

test("Mello board: numeric Mezon ID login, sparse 64-bit ordering, Done vs Overdue dates, popovers collapsed, share & deep link", async () => {
  const h = await mountHarness({
    fetcher: async (url, init) => {
      if (url === `${MELLO_API}/auth/mezon-login` && init.method === "POST") {
        const parsed = JSON.parse(init.body);
        assert.ok(typeof parsed.hashData === "string" && parsed.hashData.length > 0);
        const decoded = Buffer.from(parsed.hashData, "base64").toString("utf8");
        const params = new URLSearchParams(decoded);
        assert.ok(params.get("query_id"), "decoded hashData must contain query_id");
        assert.ok(params.get("hash"), "decoded hashData must contain hash");
        const user = JSON.parse(params.get("user"));
        assert.equal(user.id, NUMERIC_MEZON_USER_ID, "Mello expects numeric 64-bit Mezon user.id");
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            access_token: "mello_tok_1",
            user: { id: "u1", name: "Alice Nguyen", email: "alice@ncc.asia" },
          }),
        };
      }
      if (url === `${MELLO_API}/workspaces` && init.method === "GET") {
        assert.equal(init.headers.Authorization, "Bearer mello_tok_1");
        return {
          status: 200,
          headers: {},
          body: JSON.stringify([{ id: "ws-1", name: "Engineering", role: "owner" }]),
        };
      }
      if (url === `${MELLO_API}/workspaces/ws-1/boards` && init.method === "GET") {
        assert.equal(init.headers.Authorization, "Bearer mello_tok_1");
        return {
          status: 200,
          headers: {},
          body: JSON.stringify([
            { id: "board-1", workspace_id: "ws-1", name: "Mello Platform", code: "MEL" },
            { id: "board-2", workspace_id: "ws-1", name: "API Roadmap", code: "API" },
            {
              id: "board-closed",
              workspace_id: "ws-1",
              name: "Old Closed Board",
              code: "OLD",
              closed_at: "2026-12-01T00:00:00Z",
            },
          ]),
        };
      }
      if (url === `${MELLO_API}/boards/board-1` && init.method === "GET") {
        assert.equal(init.headers.Authorization, "Bearer mello_tok_1");
        return { status: 200, headers: {}, body: JSON.stringify(sampleBoard1()) };
      }
      throw new Error(`Unexpected fetch: ${init.method} ${url}`);
    },
  });

  try {
    assert.equal(h.broker.kv.get("mello_access_token"), "mello_tok_1");
    assert.equal(h.broker.kv.get("mello_workspace_id"), "ws-1");
    assert.equal(h.broker.kv.get("mello_board_id"), "board-1");

    // Boards & Filter popovers start collapsed so only the board is visible on mount
    const boardsPopover = h.shadow.querySelector("[aria-label='Workspaces and boards']");
    const filterPopover = h.shadow.querySelector("[aria-label='Ticket filters']");
    assert.equal(boardsPopover?.style.display, "none", "Boards popover should start collapsed");
    assert.equal(filterPopover?.style.display, "none", "Filter popover should start collapsed");

    const text = shadowText(h.shadow);
    assert.match(text, /Engineering \/ Mello Platform \[MEL\]/);
    assert.match(text, /Signed in: Alice Nguyen \(alice@ncc\.asia\)/);
    assert.doesNotMatch(text, /Old Closed Board/);
    assert.match(text, /To Do/);
    assert.match(text, /In Progress/);
    assert.match(text, /Done/);
    assert.match(text, /✓ 3\/5/);
    assert.match(text, /Priority: High Priority/);
    assert.match(text, /✓ QA Ready/);
    assert.doesNotMatch(text, /ShouldNotAppear/);
    assert.match(text, /GH 2 \(PR, issue\)/);
    assert.match(text, /@Alice/);

    // Verify 64-bit sparse ticket position ordering (-4294967296 < 4294967296 < 6442450944 < 8589934592)
    const i11 = text.indexOf("MEL-11");
    const i12 = text.indexOf("MEL-12");
    const i13 = text.indexOf("MEL-13");
    const i15 = text.indexOf("MEL-15");
    assert.ok(i11 !== -1 && i12 !== -1 && i13 !== -1 && i15 !== -1, "All To Do tickets must render");
    assert.ok(i11 < i12 && i12 < i13 && i13 < i15, `Unexpected sparse ticket order: ${i11}, ${i12}, ${i13}, ${i15}`);

    // Verify To Do past due date says "Overdue Jan 1" while Done past due date says plain "Jan 1"
    const overdueMatches = text.match(/Overdue Jan 1/g) ?? [];
    assert.equal(overdueMatches.length, 1, "Only non-Done ticket should show Overdue Jan 1");
    const doneIdx = text.indexOf("Set up Mello API allowlist");
    const doneSlice = text.slice(doneIdx, doneIdx + 80);
    assert.match(doneSlice, /Jan 1/);
    assert.doesNotMatch(doneSlice, /Overdue Jan 1/);

    // Also verify dropdown option-label fallback when display_value is omitted
    const dueEl = Array.from(h.shadow.querySelectorAll("span")).find(
      (s) => s.textContent?.trim() === "Overdue Jan 1 ·"
    );
    const metaEl = Array.from(h.shadow.querySelectorAll("span")).find((s) =>
      s.textContent?.includes("✓ 3/5")
    );
    assert.ok(dueEl && metaEl, "Due date and sibling meta nodes must be separate");
    assert.equal(dueEl.style.color, "var(--mz-text-danger)");
    assert.equal(metaEl.style.color, "var(--mz-text-muted)");

    const shareBtn = findButton(h.shadow, "Share Board");
    assert.equal(shareBtn.disabled, false);
    shareBtn.click();
    await h.settle();
    assert.equal(h.postedCards.length, 1);
    assert.equal(h.postedCards[0].title, "Mello Platform [MEL]");
    assert.match(h.postedCards[0].body, /To Do: 4/);
    assert.match(h.postedCards[0].body, /In Progress: 1/);

    findButton(h.shadow, "Open in Mello").click();
    await h.settle();
    assert.deepEqual(h.openedLinks, ["https://mello.mezon.vn/boards/board-1"]);
  } finally {
    h.cleanup();
  }
});

test("Mello board: collapsible Filter & Boards popovers, search/label/column filters, and auto-closing board switch", async () => {
  const fetchedUrls = [];
  const h = await mountHarness({
    initialKv: {
      mello_access_token: "tok_ok",
      mello_workspace_id: "ws-1",
      mello_board_id: "board-1",
    },
    fetcher: async (url) => {
      fetchedUrls.push(url);
      if (url === `${MELLO_API}/workspaces`) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify([{ id: "ws-1", name: "Engineering", role: "owner" }]),
        };
      }
      if (url === `${MELLO_API}/workspaces/ws-1/boards`) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify([
            { id: "board-1", workspace_id: "ws-1", name: "Mello Platform", code: "MEL" },
            { id: "board-2", workspace_id: "ws-1", name: "API Roadmap", code: "API" },
          ]),
        };
      }
      if (url === `${MELLO_API}/boards/board-1`) {
        return { status: 200, headers: {}, body: JSON.stringify(sampleBoard1()) };
      }
      if (url === `${MELLO_API}/boards/board-2`) {
        return { status: 200, headers: {}, body: JSON.stringify(sampleBoard2()) };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
  });

  try {
    const boardsPopover = h.shadow.querySelector("[aria-label='Workspaces and boards']");
    const filterPopover = h.shadow.querySelector("[aria-label='Ticket filters']");
    assert.equal(boardsPopover.style.display, "none");
    assert.equal(filterPopover.style.display, "none");

    // 1. Open Filter popover and narrow To Do from 4 -> 1/4
    findButton(h.shadow, "Filter").click();
    await h.settle();
    assert.equal(filterPopover.style.display, "flex", "Filter popover should open on click");

    const input = h.shadow.querySelector("input[type='text']");
    assert.ok(input, "Search input should exist");
    input.value = "login redirect";
    input.dispatchEvent(new h.win.Event("input", { bubbles: true }));
    await h.settle();

    let text = shadowText(h.shadow);
    assert.match(text, /Filter •/);
    assert.match(text, /1\/4/);
    assert.match(text, /Fix login redirect edge case/);
    assert.doesNotMatch(text, /Ship Wasm Kanban board viewer/);

    // 2. Clear Filters restores input value and all tickets
    findButton(h.shadow, "Clear Filters").click();
    await h.settle();
    assert.equal(input.value, "");
    text = shadowText(h.shadow);
    assert.match(text, /Ship Wasm Kanban board viewer/);
    assert.match(text, /Fix login redirect edge case/);

    // 3. Label chip filters to only Feature tickets
    findButton(h.shadow, "Feature").click();
    await h.settle();
    text = shadowText(h.shadow);
    assert.match(text, /Ship Wasm Kanban board viewer/);
    assert.doesNotMatch(text, /Fix login redirect edge case/);
    assert.doesNotMatch(text, /Audit KV token persistence/);

    // 4. Column focus chip isolates Done column
    findButton(h.shadow, "Clear Filters").click();
    await h.settle();
    findButton(h.shadow, "Done (1)").click();
    await h.settle();
    text = shadowText(h.shadow);
    assert.match(text, /Set up Mello API allowlist/);
    assert.doesNotMatch(text, /Ship Wasm Kanban board viewer/);

    // 5. Open Boards popover, switch to second board, and verify popover auto-closes
    findButton(h.shadow, "Boards").click();
    await h.settle();
    assert.equal(boardsPopover.style.display, "flex", "Boards popover should open on click");

    findButton(h.shadow, "API Roadmap (API)").click();
    await h.settle();
    assert.equal(boardsPopover.style.display, "none", "Boards popover should auto-close after selecting board");
    assert.ok(fetchedUrls.includes(`${MELLO_API}/boards/board-2`));
    assert.equal(h.broker.kv.get("mello_board_id"), "board-2");
    text = shadowText(h.shadow);
    assert.match(text, /API Roadmap \[API\]/);
    assert.match(text, /Document webhook retry policy/);
  } finally {
    h.cleanup();
  }
});

test("Mello board: HTTP 401 triggers fresh Mezon login and replays workspaces -> boards -> board", async () => {
  let wsAttempts = 0;
  let loginCalls = 0;
  const h = await mountHarness({
    initialKv: {
      mello_access_token: "expired_jwt",
      mello_workspace_id: "ws-1",
      mello_board_id: "board-1",
    },
    fetcher: async (url, init) => {
      if (url === `${MELLO_API}/workspaces`) {
        wsAttempts += 1;
        if (wsAttempts === 1) {
          assert.equal(init.headers.Authorization, "Bearer expired_jwt");
          return { status: 401, headers: {}, body: JSON.stringify({ error: "unauthorized" }) };
        }
        assert.equal(init.headers.Authorization, "Bearer fresh_jwt");
        return {
          status: 200,
          headers: {},
          body: JSON.stringify([{ id: "ws-1", name: "Engineering", role: "owner" }]),
        };
      }
      if (url === `${MELLO_API}/auth/mezon-login` && init.method === "POST") {
        loginCalls += 1;
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            access_token: "fresh_jwt",
            user: { id: "u1", name: "Alice Nguyen", email: "alice@ncc.asia" },
          }),
        };
      }
      if (url === `${MELLO_API}/workspaces/ws-1/boards`) {
        assert.equal(init.headers.Authorization, "Bearer fresh_jwt");
        return {
          status: 200,
          headers: {},
          body: JSON.stringify([
            { id: "board-1", workspace_id: "ws-1", name: "Mello Platform", code: "MEL" },
          ]),
        };
      }
      if (url === `${MELLO_API}/boards/board-1`) {
        assert.equal(init.headers.Authorization, "Bearer fresh_jwt");
        return { status: 200, headers: {}, body: JSON.stringify(sampleBoard1()) };
      }
      throw new Error(`Unexpected fetch: ${init.method} ${url}`);
    },
  });

  try {
    assert.equal(loginCalls, 1, "Should re-authenticate once via /auth/mezon-login on 401");
    assert.equal(wsAttempts, 2, "Should replay GET /workspaces after re-auth");
    assert.equal(h.broker.kv.get("mello_access_token"), "fresh_jwt");
    assert.match(shadowText(h.shadow), /Mello Platform \[MEL\]/);
    assert.match(shadowText(h.shadow), /Ship Wasm Kanban board viewer/);
  } finally {
    h.cleanup();
  }
});

test("Mello board: invalid_hash falls back to Demo Mode board and Re-auth transitions to live board", async () => {
  let allowLogin = false;
  const h = await mountHarness({
    fetcher: async (url, init) => {
      if (url === `${MELLO_API}/auth/mezon-login` && init.method === "POST") {
        if (!allowLogin) {
          return { status: 401, headers: {}, body: JSON.stringify({ error: "invalid_hash" }) };
        }
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            access_token: "live_tok",
            user: { id: "u1", name: "Alice Nguyen", email: "alice@ncc.asia" },
          }),
        };
      }
      if (url === `${MELLO_API}/workspaces`) {
        assert.equal(init.headers.Authorization, "Bearer live_tok");
        return {
          status: 200,
          headers: {},
          body: JSON.stringify([{ id: "ws-1", name: "Engineering", role: "owner" }]),
        };
      }
      if (url === `${MELLO_API}/workspaces/ws-1/boards`) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify([
            { id: "board-1", workspace_id: "ws-1", name: "Mello Platform", code: "MEL" },
          ]),
        };
      }
      if (url === `${MELLO_API}/boards/board-1`) {
        return { status: 200, headers: {}, body: JSON.stringify(sampleBoard1()) };
      }
      throw new Error(`Unexpected fetch: ${init.method} ${url}`);
    },
  });

  try {
    let text = shadowText(h.shadow);
    assert.match(text, /Demo Mode — Live sign-in unavailable \(invalid_hash\)/);
    assert.match(text, /Mello Platform Sprint \[MEL\]/);
    assert.match(text, /Port Mello Kanban board to Mezon Capp Wasm/);

    allowLogin = true;
    findButton(h.shadow, "Re-auth").click();
    await h.settle();

    text = shadowText(h.shadow);
    assert.doesNotMatch(text, /Demo Mode/);
    assert.match(text, /Signed in: Alice Nguyen \(alice@ncc\.asia\)/);
    assert.match(text, /Mello Platform \[MEL\]/);
    assert.match(text, /Ship Wasm Kanban board viewer/);
    assert.equal(h.broker.kv.get("mello_access_token"), "live_tok");
  } finally {
    h.cleanup();
  }
});
