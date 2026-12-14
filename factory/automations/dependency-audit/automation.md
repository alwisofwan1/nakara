---
# Talks first (#151): the Foreman posts in a Conversation and offers a
# Work Item if one is needed. Set work_item to start one at once.
action: conversation
displayName: Dependency audit
enabled: false
triggers:
  - provider: schedule
    event: cron_fired
    schedule:
      cron: "0 3 * * 1" # Mondays 03:00 UTC
---
A scheduled check with no requester waiting. Have one agent audit the
dependencies of each factory repository with the tool its package manager
ships (`npm audit`, `pip-audit`, `cargo audit`, `govulncheck`, ...).

- A fix that only bumps a patch or minor version and keeps the tests green
  goes in one draft PR per repository, reviewed as usual.
- A fix that needs a major upgrade, a code change, or has no fixed version yet
  goes in one GitHub issue per repository listing each advisory, its severity
  and the suggested way out (do not add the factory label).
- When nothing is vulnerable, complete the task with a one-line summary and no
  PR.
