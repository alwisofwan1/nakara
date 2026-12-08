---
displayName: Flaky test hunt
enabled: false
triggers:
  - provider: schedule
    event: cron_fired
    schedule:
      cron: "0 4 * * 3" # Wednesdays 04:00 UTC
---
A scheduled check with no requester waiting. Have one agent look for flaky
tests in each factory repository over the last 14 days of GitHub Actions runs:
a job that failed and then passed on a rerun of the same commit
(`gh run list --json databaseId,headSha,conclusion,attempt,workflowName`,
`gh run view <id> --attempt <n> --log-failed`).

- For each test that failed that way more than once, find why it is flaky
  (timing, ordering, shared state, the network) and fix it in one draft PR per
  repository when the fix is clear, reviewed as usual.
- When the cause is not clear, open one GitHub issue per test with the runs,
  the failing assertion and what was ruled out (do not add the factory label).
- When nothing was flaky, complete the task with a one-line summary and no PR.
