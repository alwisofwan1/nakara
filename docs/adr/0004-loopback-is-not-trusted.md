# Loopback is not trusted: every API request proves it is the operator

The web UI and API serve exactly one **Operator**, who proves it with the token cookie (or `Authorization: Bearer`) on every request, loopback included; only `/healthz` and `/metrics` stay open to loopback. Requests whose `Host` is not the configured host, a loopback name on the configured port, or the `publicUrl` host are refused before anything else, and `x-forwarded-host` from loopback is not trusted. Trusting loopback let any other Unix user on the VPS, and any web page through DNS rebinding while an SSH tunnel was open, create **Work Items** and rewrite agents without a token. The cost is opening `?token=` once per browser.

## Amendment: Cloudflare Access is a second proof

Behind Cloudflare Access, a request whose `Cf-Access-Jwt-Assertion` is signed by the team's Access keys, names our application's audience, has not expired and carries an Operator email (`NAKARA_ACCESS_*`) proves the Operator too. The signature is what makes it a proof: a process on the host can set the header but cannot sign it, so loopback stays untrusted. Unset, nothing changes.

## Amendment: GitHub's webhook is proved by its HMAC (#187)

`POST /webhooks/github` is the one route a request reaches without the token or an Access JWT. Its proof is `X-Hub-Signature-256`: the HMAC-SHA256 of the raw body with the GitHub App's webhook secret, which only Nakara (in the mode-600 `github-app.json`) and GitHub hold, compared in constant time before anything in the body is read. The Host check still applies. It is off unless the Operator turns webhooks on and the App has a secret; off, it answers 404 for anyone. A valid delivery does one thing: it makes the poll read GitHub sooner, with Nakara's own token. Nothing in a payload is acted on, so a forged or replayed delivery can at most cost one extra poll, and each delivery id is honoured once.
