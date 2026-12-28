---
"@march-madness/web": minor
"@march-madness/client": patch
---

Prepare the 2027 test tournament using the 2026 fixtures. Keep new drafts separate from archived brackets. Local countdowns, scoring, refunds, and payout controls now follow sanvil time. Bracket reads use the requested block’s timestamp to determine whether a signature is needed.

Pin viem to the version used by the existing development environment so fresh installs typecheck consistently.
