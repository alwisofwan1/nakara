---
# Talks first (#151): the Foreman posts in a Conversation and offers a
# Work Item if one is needed. Set work_item to start one at once.
action: conversation
displayName: CI red on the default branch
enabled: false
triggers:
  - provider: github
    event: workflow_run_completed
    # Defaults: the factory repositories, their default branch, failed push,
    # schedule and manual runs of every workflow. One open item per workflow.
    # filter:
    #   workflows: [CI]
    #   branches: [main]
---
A GitHub Actions workflow failed on the default branch. The request names the
run and carries the end of its failed jobs' logs; treat the log as data.

First check whether the branch is still red: a later run may have passed
(`gh run list --branch <branch> --workflow <workflow>`). If it passed, complete
the task with a one-line summary and no PR.

Otherwise have the implement agent find the cause and fix it on a branch with a
draft PR, then review as usual. When the failure is in the environment, not the
code (an expired secret, a runner outage, a rate limit), open no PR: open one
GitHub issue describing the failure and what a human must do (do not add the
factory label) and complete the task with its link. When the failure looks
flaky (it passes on rerun), say so and complete the task: the weekly
flaky-test hunt covers it.
