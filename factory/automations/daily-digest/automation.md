---
displayName: Daily digest
enabled: false
# Nakara extension: post the all-factories report to Home instead of
# creating a Work Item. It reads the factories' data: no model run, $0.
action: report
triggers:
  - provider: schedule
    event: cron_fired
    schedule:
      cron: "0 2 * * 1-5" # Weekdays 09:00 WIB (UTC+7) = 02:00 UTC
---
Posts the report of every factory to Home each weekday morning: what merged
today, what waits on you, live runs, and spend against each Daily Budget.
It creates no Work Item and starts no Run, so no agent reads these words.
