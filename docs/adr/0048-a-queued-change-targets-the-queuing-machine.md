---
status: accepted
---

# A queued change targets the queuing machine

When several developers share a Logbook, a change that one of them queues without a target machine could be claimed by another developer's watcher and implemented on that developer's machine. So `bridge queue` now records the machine it runs on as the change's target machine unless the change owner names another with `--machine <name>` or asks for an untargeted change with `--any-machine`. A watcher delegates an untargeted change only while its machine's `delegate_untargeted` setting is on; the setting is off by default. Like the other watcher settings, it is per-machine and applies live, through `bridge settings --delegate-untargeted <on|off>` and the viewer's settings screen (ADR 0044). A change targeted at another machine is still skipped whatever the setting. Claims still go through a pushed Logbook commit (ADR 0009); this decision only narrows which queued changes a watcher tries to claim, as the delegation pause stops it from claiming any (ADR 0026). Manual `bridge delegate` stays the change owner's explicit act and ignores the target machine. Changes that were queued untargeted before the upgrade wait until the change owner re-queues them with `--machine` or turns the setting on for one machine.

The herdr-app mod in the herdr-app-config repository still defaults its queue form to "Any machine" and has no field for `delegate_untargeted`. A follow-up change there, with this change as its prerequisite, makes "This machine" the default, maps "Any machine" to `--any-machine`, and adds the setting to its watcher Settings window. The two should ship together.

## Considered options

- **Keep untargeted delegation as the default and add an opt-out setting.** Rejected: every teammate would have to remember to turn it off, and one who forgets takes the others' changes.
- **Leave `bridge queue` untargeted by default and rely on the setting alone.** Rejected: the setting cannot tell the change owner's other device from a colleague's machine. Untargeted changes would wait silently, and anyone who turns the setting on would take colleagues' changes again.
- **An enum setting such as `queue_scope`.** Rejected: one on/off choice is all that is needed, and the boolean matches `--trust-repository <on|off>`.
- **A warning when manual `bridge delegate` runs on a machine other than the target.** Rejected for now: manual delegation is already the change owner's direct request.
- **Read the setting only when the watcher starts.** Rejected: the other watcher settings apply live, and a restart would be easy to forget.
