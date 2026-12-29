<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
          ░██                   ░██                           ░██
          ░██                   ░██                           ░██
░████████ ░██ ░██████ ░██    ░██░████████  ░███████  ░███████ ░██    ░██
░██    ░██░██      ░██░██    ░██░██    ░██░██    ░██░██    ░██░██   ░██
░██    ░██░██ ░███████░██    ░██░██    ░██░██    ░██░██    ░██░███████
░███   ░██░██░██   ░██░██   ░███░███   ░██░██    ░██░██    ░██░██   ░██
░██░█████ ░██ ░█████░██░█████░██░██░█████  ░███████  ░███████ ░██    ░██
░██                          ░██
░██                    ░███████

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

_Reference applications that demonstrate Leyyo components and application patterns._

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/playbook-mono

Full, runnable example applications of the Leyyo platform: each one shows how Leyyo is used in a
real service, from its config to its tests. Small pieces live in leyyo/samples-mono; here every
workspace is a whole application. Applications are never published to npm: every workspace is
`"private": true` and has no publish script (playbook-t132). Each workspace versions on its own.

| Workspace                                                                        | Package                                                                          | What it is                                                                             |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [hook](https://github.com/leyyo-dev/playbook-mono/tree/main/workspaces/hook)     | [`@leyyo/playbook-hook`](https://www.npmjs.com/package/@leyyo/playbook-hook)     | a sample receiver of Leyyo's hooks over HTTP, with the scheduler as the example (7250) |
| [orders](https://github.com/leyyo-dev/playbook-mono/tree/main/workspaces/orders) | [`@leyyo/playbook-orders`](https://www.npmjs.com/package/@leyyo/playbook-orders) | an orders API with its OpenAPI document, samples and Swagger UI (7251)                 |

## Commands

| Command                    | What it does                                                           |
| -------------------------- | ---------------------------------------------------------------------- |
| `npm run check`            | typecheck, lint, format check, knip and the tests                      |
| `npm run build`            | builds every workspace into its `dist/`                                |
| `npm test`                 | runs the tests                                                         |
| `npm run fix`              | formats and fixes lint problems                                        |
| `leyyo start -w hook`      | starts an application from its sources, watching them                  |
| `leyyo commit "<message>"` | commits everything, raising the version of every workspace when needed |
