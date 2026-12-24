# Design

Decisions of leyyo/playbook-mono, dated. A decision taken by Claude while building is marked
"(Claude)"; it stands until the user says otherwise.

## The hook server is a sample receiver (the user, 2026-12-24)

`@leyyo/playbook-hook` had grown into a server of its own (2026-11-08 to 2026-12-23): a module per
area with its registry API, stores on PostgreSQL shared by replicas, a broker side. By `prd.11`
("without a hook, nothing happens") the server on the other side of a hook, its lists and its
management belong to the product, so the user had it shrunk to what shows the contract.

- **Kept**: the routes of `/leyyo/hooks`, the channels with shared and broadcast polls, requests,
  signatures, the split of service and operator credentials, and one area as the example (two
  events of the scheduler in the log, one command).
- **Left**: the modules for data sources, errors, logger levels, maintenance and most of the
  scheduler; the stores; the broker side. A server over a broker is built on `brokerHookTransport`
  and `brokerHookReplier` of `@leyyo/broker`. The last version with all of it is commit `3d8f093`.
- **Memory only** (Claude): the channels stay in the process, and outside `development` and `test`
  the start asks for `HOOK_MEMORY_REASON` (`prd.12`). A store would bring back most of what left.
