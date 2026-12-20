# GitHub webhooks, when a public URL can reach Nakara (#187, part B)

> **Status: APPROVED by the Operator (2026-12-20).** The proposed answer to
> each [open question](#open-questions) (Q1–Q4) stands as the decision: a
> valid delivery wakes the poll, reconciliation every 10 minutes, no
> redelivery, and Setup lists the events an existing App needs ticked.

## Summary

Part A (#189) gave Nakara its own GitHub App, so the 60-second poll reads with
the App's token and rate limit. Nakara still learns of a merge, a review or a
failed check up to a minute late, and it reads GitHub every minute when
nothing changed.

Part B adds **optional** webhooks. When the Operator turns them on and a
public URL reaches Nakara, GitHub tells Nakara that something changed, and
Nakara reads it within seconds. The poll slows to a reconciliation every 10
minutes. With webhooks off, the default, nothing changes. Everything works
without them (Operator, 2026-12-14; 2026-12-20: build it, off by default).

Two slices, two PRs:

1. **The route**: `POST /webhooks/github`, proved by its HMAC only, which wakes
   the poll; the setting; the ADR amendment.
2. **Setup**: turn webhooks on from Setup. Nakara sets the App's webhook URL
   and secret through GitHub's API, and shows the last delivery and the
   events to tick.

## How the area works today

- **The poll** (`GithubPoller`, `src/intake/github.ts`) runs every
  `NAKARA_POLL_SECONDS` (60): quotas, labelled-issue and workflow-run intake
  per factory, then the PR sweep (`sweepPullRequests`), which refreshes the
  open-PR read model (#186, kv `github:openPrs:<repo>`) and runs each item's
  `PullRequestGate.poll` and `PrFeedbackPoller.poll`, which raise
  `pr_merged`, `pr_closed`, `checks_updated` and `pr_feedback`. Overlapping
  `poll()` calls share one run. `POST /api/github/poll` (the status bar's
  Retry) polls at once.
- **The App** is made from a manifest with no webhook (`hook_attributes`
  absent); `github-app.json` already has a `webhookSecret` field, empty.
- **Auth** (ADR 0004): every request proves the token or a CF Access JWT;
  only loopback GET `/healthz` and `/metrics` are open. No route is open to
  the internet today.

## Slice 1: the route

### Behavior

1. `POST /webhooks/github` (also under the base path) is the only route a
   request reaches without the token. Its proof is the HMAC:
   `X-Hub-Signature-256` must equal `sha256=` + HMAC-SHA256 of the **raw
   body** with the App's webhook secret, compared in constant time.
2. It answers:
   - `404` when webhooks are off or no secret is set: the route does not
     exist for anyone.
   - `401` when the signature is missing or wrong. Nothing is read from the
     body.
   - `202` when it is valid, before any GitHub read; `200` for a `ping`.
   - `413` above 25 MB (GitHub's limit).
3. A valid delivery is recorded once by `X-GitHub-Delivery`; a repeated id
   answers `202` and does nothing more.
4. A delivery whose event is one Nakara acts on (Q1) **wakes the poll**: the
   poll runs after a 5-second quiet period, so a burst of deliveries (a push
   with ten checks) makes one poll. Any other event is recorded and ignored.
5. With webhooks on, the regular poll runs every 10 minutes (Q2) instead of
   `NAKARA_POLL_SECONDS`; with them off, as before. Turning the setting on or
   off restarts the timer at once.
6. The last delivery (time, event, outcome) and the count of refused
   signatures since start are kept for Setup and the status bar.

### Technical design

- `src/web/webhooks.ts`: a Hono app mounted in `server.ts` **before** the
  auth middleware, after `secureHeaders`. The Host check still applies.
  `bodyLimit(25 MB)`, `await c.req.arrayBuffer()`, `createHmac`,
  `timingSafeEqual`. It parses JSON only after the signature passes.
- Migration 033: `github_deliveries(id TEXT PRIMARY KEY, event TEXT,
  received_at TEXT)`; the hourly sweep deletes rows older than 7 days.
- `instance-settings.ts`: `settings:github-webhooks` (`"1"` when on), with
  `webhooksSetting` and `saveWebhooks`, as the other settings.
- `GithubPoller`: `wake(reason)` (debounced 5 s, sharing `poll()`), and
  `setInterval(seconds)` to restart its timer. `main.ts` passes the interval
  from the setting.
- ADR 0004 gains an amendment: the webhook route is open, its only proof is
  the HMAC with a secret only Nakara and GitHub hold, it reads nothing from an
  unverified body, and a valid delivery only makes Nakara read GitHub with
  its own token (it never acts on the payload's content).

## Slice 2: Setup

### Behavior

1. Setup's GitHub App card has a **Webhooks** row: Off by default, with "Turn
   on" when `NAKARA_PUBLIC_URL` is set. Without a public URL it says webhooks
   need one, and how (`NAKARA_PUBLIC_URL`, a tunnel); nothing else.
2. Turning on:
   - generates a 32-byte secret if the App has none and saves it in
     `github-app.json`;
   - sets the App's webhook through GitHub's API (`PATCH /app/hook/config`:
     URL `<publicUrl>/webhooks/github`, content type json, the secret), signed
     with the App's JWT;
   - saves the setting. GitHub sends a `ping`, which the row shows as the
     first delivery.
3. The row shows the webhook URL, the last delivery ("ping · 12 s ago",
   "pull_request · 3 min ago"), refused signatures if any, and the events to
   tick in the App's settings with a link to them (Q3).
4. Turning off saves the setting; the poll goes back to every
   `NAKARA_POLL_SECONDS`. The App's webhook stays pointed at Nakara (GitHub's
   API sets only its URL and secret, not whether it is active), and the route
   answers its deliveries 404 while off.
5. A new App made from Setup subscribes to the events in its manifest
   (`default_events`), with `hook_attributes` (URL, `active: true`) when a
   public URL is set, so turning on needs no ticking; until then the route
   answers 404.

### Technical design

- `GithubAppTokens.api` gains a method and body (`PATCH`).
- `PUT /api/github-app/webhooks { on }` (409 without an App or a public URL,
  502 when GitHub refuses); `GET /api/github-app` gains
  `webhooks: { on, url, secret (whether one is set), lastDelivery, refused,
  events, settingsUrl }`. The toggle sets the poll's pace at once
  (`GithubPoller.retime`).
- `GithubAppSection` (`web/routes/setup.tsx`) renders the row.

## Decisions

| Decision | Options | Chosen | Why |
| --- | --- | --- | --- |
| What a delivery does | (a) Wake the poll. (b) Apply the payload to the read model and raise Events from it. | (a) | Every Event already comes from the poll's reads (gate, feedback, intake), tested; a payload is GitHub's word at one moment, out of order with others; reading GitHub again with Nakara's own token is the truth. Debounced, a burst costs one poll. |
| Proof | HMAC only, or HMAC plus GitHub's IP ranges. | HMAC only | The secret is only Nakara's and GitHub's; IP ranges change and a tunnel hides them. |
| Where the route sits | Before the auth middleware, or exempt inside it. | Before it | The token check never sees it, so no exemption logic in the check. |
| Relay (Cloudflare Worker and queue) | Now, or later. | Later | It needs a Cloudflare account and a deploy; the route serves a relay too. |

## Assumptions

- **A1.** Only the GitHub App's webhook is supported; not a repository or
  organization webhook made by hand.
- **A2.** The public URL reaches Nakara's `/webhooks/github` without another
  login in front (code-server's, Cloudflare Access): that is the Operator's
  setup; Setup says so.
- **A3.** Two PRs, each `(#187)`; the issue closes with the second.

## Open questions

- **Q1. Events that wake the poll.** Proposed: `issues` (opened, labeled,
  edited), `issue_comment`, `pull_request`, `pull_request_review`,
  `pull_request_review_comment`, `check_suite`, `check_run`, `status`,
  `workflow_run` (completed). All others are recorded and ignored.
- **Q2. Reconciliation interval with webhooks on.** Proposed: 10 minutes.
  Alternative: 15 minutes (the issue says 10 to 15).
- **Q3. Existing App's events.** Proposed: Setup lists the events and links to
  the App's settings to tick them (GitHub's API cannot change an App's event
  subscriptions). Alternative: offer to remake the App from the manifest.
- **Q4. Failed deliveries.** Proposed: not redelivered; the 10-minute
  reconciliation catches up what a lost delivery missed. Alternative: on each
  reconciliation, list the App's failed deliveries and ask GitHub to redeliver
  them.

## Out of scope

- A relay for setups with no inbound route.
- Acting on the payload's content (see Decisions).
- Repository or organization webhooks made by hand.

## Validation criteria

### Slice 1
- With webhooks off, `POST /webhooks/github` is 404, signed or not.
- With them on: a wrong or missing signature is 401 and wakes nothing; a valid
  `pull_request` delivery is 202 and the poll runs once after 5 s even when
  three deliveries come within it; a repeated delivery id does nothing; a
  `ping` is 200; a body over 25 MB is 413.
- The poll runs every 10 minutes while webhooks are on, and every
  `NAKARA_POLL_SECONDS` after they are turned off, without a restart.
- No other route is reachable without the token.

### Slice 2
- Turning on with a public URL saves a secret (mode 600 file), sends the
  App's hook config with that URL and secret, and the row shows the `ping`.
- Without a public URL there is no Turn on.
- No response carries the secret.

### Done when (from #187)
- With webhooks on, a merged PR reaches its Work Item within seconds; with
  them off, within a poll, as today.
