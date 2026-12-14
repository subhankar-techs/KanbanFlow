# Canva MCP Test Report — Editable Banner via Claude (in Chrome)

**Date:** 2026-10-28
**Tester:** Claude Code, driving Chrome through the `claude-in-chrome` MCP extension
**Goal:** Create an editable 1200 × 400 px web banner on Canva by sending a prompt to Claude on claude.ai with the **Canva connector (MCP)**, then check how the Canva MCP behaves from the AI's side.

![Final banner](docs/canva-banner-final.png)

---

## 1. TL;DR

| Item | Result |
|---|---|
| Banner created in your Canva account | ✅ **"KanbanFlow web banner"**, 1200 × 400 px |
| Edit link (resized design) | https://www.canva.com/d/JijkZ2LDeoF4XaZ |
| Headline, tagline and CTA are real editable text | ✅ (Inter, bold, `#fafafa`) |
| Exact size requested (1200 × 400) | ⚠️ Not from generation. Canva generated 2240 × 1260, and Claude had to call **Resize Design** |
| Claude's layout fix (overlap) saved | ❌ **Not saved**. The edit was left in an open transaction, and the chat hit the free-plan limit before committing |
| Final overlap fix | ✅ Done by hand in the Canva editor via Chrome. Canva showed "All changes saved" |
| Total time from prompt to "Design ready" | ~50 s. Full agent run until it paused: ~2.5 min |
| MCP tool calls made | 11 visible (5 job polls, 3 reads, 1 resize, 1 edit, plus the generate widget) |

**Verdict:** The Canva MCP works for **generate → poll → read → resize → edit** and produces genuinely editable text. It is **asynchronous and fussy**:
- It enforces polling windows.
- It doesn't hit custom sizes on generation.
- Edits are **unverified and uncommitted** until the agent finalizes them.

An interrupted agent leaves a half-finished design.

---

## 2. Setup

| Step | What happened |
|---|---|
| 1 | Opened `canva.com` in Chrome. You were signed out, so you signed in yourself (Claude does not enter credentials). |
| 2 | Opened `claude.ai → Settings → Connectors`. **Canva was not connected.** Only Figma was listed. |
| 3 | You connected the Canva connector yourself (OAuth "Allow"). After that, *Connectors → Yours* showed **Canva ✓**. |
| 4 | Note: the claude.ai session after reconnecting was a **Free plan** account (earlier it showed the CreflowX workspace with Figma). The model in chat was **Sonnet 5.5 (Medium)**. |

### Architecture (who talks to whom)

```
Claude Code (this terminal)
   │  claude-in-chrome MCP  (clicks, typing, screenshots, page text)
   ▼
Chrome ── claude.ai chat (Sonnet 5.5)
                │  Canva connector = remote MCP server (OAuth to your Canva account)
                ▼
            Canva API ──► design created in your Canva account
   ▲
   └─ Claude Code then opens the design in a Canva tab to verify and fix it
```

So two MCPs were tested at once:
1. **claude-in-chrome MCP**: Claude Code driving the browser.
2. **Canva MCP connector**: claude.ai's Claude creating and editing designs.

---

## 3. The prompt sent on claude.ai

> Using the Canva connector, create an editable web banner (1200 x 400 px) in my Canva account for my app "KanbanFlow". Headline: "KanbanFlow". Tagline: "Plan, track and ship faster - now with an AI assistant". Call-to-action: "Get started free". Style: modern, indigo-to-purple gradient, white text, clean sans-serif. Keep every element editable (no flattened image). When done, give me the Canva edit link and list which Canva tools you used.

Chat: `https://claude.ai/chat/49aeda1e-1aed-46d2-88e6-0945758b631b` (title auto-set to "Canva web banner for KanbanFlow").

---

## 4. Canva MCP tool-call timeline (as captured from the chat UI)

| # | Tool | Key input | Result |
|---|---|---|---|
| 1 | *Generate / create design* (shown as Canva's in-chat widget "Generating design… Working on it") | the prompt's content | Returned an async **job** `e0f01ab3-…`. The raw request was not exposed in the UI. |
| 2 | **Get Create Design Job** | `job_id`, `continuation_token`, `user_intent` | ❌ **HTTP 409**, `{"code":10}` |
| 3 | **Get Create Design Job** | same token | `status: "polled_too_early"`, with `polling_policy.wait_seconds: 9`: "Wait at least 9 seconds, then poll again" |
| 4–5 | **Get Create Design Job** ×2 | new tokens | still running |
| 6 | **Get Create Design Job** | token `seq:3` | ✅ `status: "completed"`, `design.id: DAHZT0tl-Mc`, edit link `canva.link/…` |
| 7 | **Read Design** | `fields: [design_metadata, page_metadata, design_content]` | Page is **2240 × 1260**, `design_type: "unknown"`. Content: the 3 text strings. Title "KanbanFlow web banner". |
| 8 | **Resize Design** | `design_type: {type: "custom", width: 1200, height: 400}` | ✅ `status: success`. Produced a **new** design `DAHZT5tndcE` (a resize creates a copy). |
| 9 | **Read Design** | `fields: [page_metadata, design_content, thumbnails]` | Confirms **1200 × 400**, `design_type: "custom"`, and the text is intact |
| 10 | **Read Design** | thumbnail check | Claude noticed **overlapping elements** after the resize |
| 11 | **Edit Design** | `transaction_id`, 6 ops (`position_element` ×4, `resize_element`, `format_text font_size 20`), **`finalize: "keep_open"`** | `status: "edits_unverified"`. Every op was `applied_unverified`, plus `next_required_action: "STOP… compare before/after thumbnail…"` |
| — | *(chat paused)* | — | "Paused: Your free usage returns at 11:30 PM." No commit or finalize call was made. |

### What the Edit Design response revealed about the design structure

- **Background:** one image (`isMediaReplaceable: true`). You can swap it in Canva.
- **Text (3 elements, fully editable):**

  | Text | Size | Weight | Font |
  |---|---|---|---|
  | "KanbanFlow" | 62.8 px | bold | Inter (`fontRef YAFdJvSyp_k`) |
  | "Plan, track and ship faster - now with an AI assistant" | 20 px | normal | Inter |
  | "Get started free" | 16.6 px | bold | Inter, centered |

- **Decorative Kanban illustration:** **16 separate `rect` elements, each with an image fill** (`isMediaReplaceable: false`). They can be moved, resized or deleted individually, but they are raster pieces, not vector shapes, so you **can't recolor them** like native Canva shapes.
- **CTA button background:** also an image-filled rect. The button text is editable, but the button colour is not a simple fill.

So the "no flattened image" requirement was **mostly met**. The text is live, and the illustration is split into movable layers, but those layers are images, not vectors.

---

## 5. Verification in the Canva editor (via claude-in-chrome)

1. Opened the resized design: tab title **"KanbanFlow web banner – 1200 × 400px"**.
2. **Bug confirmed:** the tagline was rendered *on top of* the "Get started free" button. Claude's Edit Design fix had not been saved, because it was in an open transaction that was never committed.
3. Clicked the headline. Canva's text toolbar showed **Inter · 47.1 · Bold**, which proves it is live text. (Canva shows 47.1 at this zoom level against the MCP's 62.8 design px.)
4. Dragged the **headline** up and the **tagline** into the gap below it. The CTA button stayed in place.
5. Canva's cloud icon showed **"All changes saved"**.
6. Final screenshot: `docs/canva-banner-final.png`, shown at the top of this report.

---

## 6. Findings: how the Canva MCP works from the AI's side

### What works well
- **Real editable output.** Text comes back as Canva text elements with font, size, colour and alignment, not a picture.
- **Rich introspection.** `Read Design` and `Edit Design` return the full document tree (element IDs, `locator_id`, position, size, fills, text runs). The agent can reason about layout precisely.
- **Granular edit ops:** `position_element`, `resize_element`, `format_text`, and others, batched in one call.
- **Resize to custom dimensions** works and keeps text editable.
- **Self-checking guidance.** The server explicitly tells the agent to compare before/after thumbnails before making further edits. That is good guard-railing.

### Problems found
| # | Issue | Impact | Mitigation |
|---|---|---|---|
| 1 | **Async job + strict polling window.** The first poll got **409 `{"code":10}`**, the next got `polled_too_early (wait 9 s)` | Wasted tool calls and tokens, plus scary "Failed" badges in the UI | The agent should respect `polling_policy.wait_seconds` before re-polling |
| 2 | **Generation ignores custom size.** 1200 × 400 was requested, but it produced 2240 × 1260 (`design_type: unknown`) | An extra Resize step | Either ask for a supported preset, or plan on generate → resize |
| 3 | **Resize creates a new design** (`DAHZT0tl-Mc` → `DAHZT5tndcE`) | Two designs now sit in your Canva: the original 16:9 one and the 1200 × 400 copy | Delete the 2240 × 1260 original if you don't need it |
| 4 | **Resize breaks the layout.** Text overlapped the button after scaling to 3:1 | Needs an edit pass | The agent did plan the right fix |
| 5 | **Edits are unverified and stay open** (`finalize: "keep_open"`). They were never committed because the run stopped | ❌ **The fix was lost**, and the user saw a broken design | Always finalize or commit. Long multi-step MCP runs are fragile on rate-limited plans |
| 6 | **Free plan message limit.** The run paused mid-workflow ("free usage returns at 11:30 PM") | The task was left unfinished, and no final answer or edit link was posted in chat | Use a paid plan, or keep Canva tasks short |
| 7 | **Decorative graphics are image fills** | You can't recolor the illustration or the button natively | Replace them with Canva shapes if brand colours must change |

### claude-in-chrome MCP observations (driving side)
- Navigation, clicks, typing, drag-and-drop on the Canva canvas, screenshots and page-text extraction all worked reliably.
- `get_page_text` captured the full JSON request and response of every expanded Canva tool call. That is how this report got exact data.
- A `javascript_tool` read of the chat DOM was **blocked** by the extension's safety filter, because the output contained signed URLs and tokens. That is expected and good. `get_page_text` was used instead.
- A GIF recording was captured (50 frames) but **not exported**. Exporting downloads a file, so it was skipped without your approval.
- Sign-in to Canva and the Canva OAuth "Allow" were done **by you**. The agent does not handle credentials or grant OAuth on your behalf.

---

## 7. Artifacts left in your Canva account

| Design | ID | Size | Status |
|---|---|---|---|
| **KanbanFlow web banner** (final) | `DAHZT5tndcE` | 1200 × 400 | ✅ Final, overlap fixed: https://www.canva.com/d/JijkZ2LDeoF4XaZ |
| KanbanFlow web banner (original generation) | `DAHZT0tl-Mc` | 2240 × 1260 | Original from generation; you can delete it |
| Untitled design | `DAHZT5ypXek` | 1200 × 400 | Blank page from the earlier manual attempt; you can delete it |

Nothing was deleted automatically.

---

## 8. Recommendations

1. For Canva via MCP, **phrase prompts with a Canva preset** (e.g. "LinkedIn banner", "Twitter header") to avoid the resize round-trip, or accept generate → resize as normal.
2. Ask the agent to **"finalize/commit edits and show the final thumbnail"** explicitly. Otherwise, edits may stay unverified or open.
3. Run multi-step design tasks on a **paid plan**. This flow needed about 11 tool calls in one turn, and the free plan cut it off.
4. If the brand colours must be editable, ask for **"native Canva shapes, not image fills"** for the button and illustration.
5. **For KanbanFlow's own MCP (`/api/mcp`):** Canva's patterns are worth copying:
   - Returning the full object after a write
   - `user_intent` on every call
   - Explicit `next_required_action` guidance

   Avoid the 409-on-early-poll behaviour. Return a normal "still running" status instead.
