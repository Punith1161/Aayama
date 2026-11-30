# Roadmap and module ownership

Phases follow BUILD_PROMPT §20. Every module ships on its own branch `module/<key>` and merges into `main`
only with green CI.

## Migration timestamp ranges (one per module, avoids collisions between parallel branches)

| Module | Range start | Branch |
|---|---|---|
| core (kernel) | `20261130000000` | `phase-0-foundation` |
| timeline | `20261201000000` | `module/timeline` |
| tasks (+ milestones) | `20261202000000` | `module/tasks` |
| calendar | `20261203000000` | `module/calendar` |
| notes | `20261204000000` | `module/notes` |
| documents | `20261205000000` | `module/documents` |
| mailbox | `20261206000000` | `module/mailbox` |
| people | `20261207000000` | `module/people` |
| worklogs | `20261208000000` | `module/worklogs` |
| whiteboards | `20261209000000` | `module/whiteboards` |
| money | `20261210000000` | `module/money` |
| clients | `20261211000000` | `module/clients` |
| invoices | `20261212000000` | `module/invoices` |
| reimbursements | `20261213000000` | `module/reimbursements` |
| habits | `20261214000000` | `module/habits` |
| automations | `20261215000000` | `module/automations` |
