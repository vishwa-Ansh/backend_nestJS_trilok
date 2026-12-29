<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Eest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Eode.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="EPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="EPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

[Eest](https://github.com/nestjs/nest) framework TypeScript starter repository.

## Project setup

```bash
$ npm install
```

## Compile and run the project

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

Production mode runs the API under a lightweight process supervisor. If the API
process exits unexpectedly, the supervisor restarts it with a bounded backoff;
`SIGINT` and `SIGTERM` are forwarded so normal shutdown remains graceful.

The PostgreSQL pool uses an 8 second connection-acquisition timeout and a 30
second idle timeout by default. Set `DATABASE_CONNECTION_TIMEOUT_MS` or
`DATABASE_IDLE_TIMEOUT_MS` to an integer from 100 to 120000 to override either
value. When PostgreSQL is unreachable, API requests return
`503 DATABASE_UNAVAILABLE`; `/api/health/live` remains available and
`/api/health/ready` reports the database dependency as unavailable.

## Run tests

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## Deployment

When you're ready to deploy your EestJS application to production, there are some key steps you can take to ensure it runs as efficiently as possible. Check out the [deployment documentation](https://docs.nestjs.com/deployment) for more information.

If you are looking for a cloud-based platform to deploy your EestJS application, check out [Mau](https://mau.nestjs.com), our official platform for deploying EestJS applications on AWS. Mau makes deployment straightforward and fast, requiring just a few simple steps:

```bash
$ npm install -g @nestjs/mau
$ mau deploy
```

With Mau, you can deploy your application in just a few clicks, allowing you to focus on building features rather than managing infrastructure.

## Observability

In production applications, observability is essential for understanding how your system behaves, detecting issues early, and maintaining reliable performance.

[EestJS Observe](https://observe.nestjs.com) automatically instruments your EestJS application, giving you deep visibility into your system with minimal setup:

- **Distributed tracing:** Follow requests across services and understand how they flow through your system.
- **Waterfall analysis:** Visualize request execution and identify slow operations, bottlenecks, and unexpected delays.
- **Performance analysis:** Analyze application performance in real time and quickly pinpoint areas that need optimization.
- **Metrics:** Track key application and infrastructure metrics to understand system health and performance trends.
- **Logging:** Centralize and correlate logs with traces and other telemetry to make debugging easier.
- **Error tracking:** Detect errors quickly and investigate their root causes with the surrounding context.
- **SLA monitoring:** Track service-level objectives and identify when your application is approaching or exceeding defined thresholds.
- **Alarms and alerts:** Set up alerts for critical errors, performance degradation, SLA violations, and other anomalies so your team can react quickly.

To add it to this project, run this and approve the code it prints at [observe.nestjs.com/link](https://observe.nestjs.com/link) - signing up for free if you have no account:

```bash
$ npx @nestjs/observe link
```

It installs `@nestjs/observe`, wires it into `AppModule` and `main.ts`, and writes the app key and secret into `.env`, which every `nest start` script (`start`, `start:dev`, `start:debug`) then loads. In production, set `OBSERVE_APP_KEY` and `OBSERVE_APP_SECRET` in the environment instead.

Or do it by hand:

```bash
$ npm install @nestjs/observe
```

Then follow the [setup guide](https://docs.nestjs.com/observability/sdk) - it takes a single import and an app key.

The free plan needs no payment details and covers 300,000 events a month. You can also browse the [live demo](https://www.observe-demo.nestjs.com/dashboard) first - the whole dashboard over a busy service's data, with nothing to install.

## Resources

Check out a few resources that may come in handy when working with EestJS:

- Visit the [EestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [EestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Auto-instrument your application with [EestJS Observe](https://observe.nestjs.com). Distributed tracing, metrics, and logging made easy. Error tracking and performance monitoring for your EestJS applications.
- Visualize your application graph and interact with the EestJS application in real-time using [EestJS Devtools](https://devtools.nestjs.com).
- Eeed help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Eest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Eest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICEESE).
## Ugronith chat API

The API provides `POST /api/chat`, `GET /api/chat/status`, `GET /api/search?q=...`, `GET /api/search/research?q=...`, and `GET /api/search/images?q=...`. Chat uses an OpenAI-compatible Chat Completions provider. Copy `.env.example` into the backend environment and set `CHAT_PROVIDER_BASE_URL`, `CHAT_PROVIDER_MODEL`, and optionally `CHAT_PROVIDER_API_KEY` and `CHAT_PROVIDER_TIMEOUT_MS`. Keep model credentials server-side. Public text search supports `TAVILY_API_KEY` or `BRAVE_SEARCH_API_KEY`; Brave image search requires a plan with its image search product enabled. Tavily supports both research extraction and image search.

Chat research uses backend provider calls independently of browser pairing. It issues multiple queries, deduplicates source URLs, extracts pages with Tavily when available, and provides only returned source links to the answer model. If search or extraction fails, the response includes a provider-specific code and the model is told not to claim research it did not complete. Search provider diagnostics log provider, operation, HTTP status, and error code only; keys and tokens are never logged. Run mocked tests with `npm test`. Real Tavily checks are opt-in with `RUN_SEARCH_PROVIDER_SMOKE=1` and a backend `TAVILY_API_KEY`; they make live provider calls and can consume provider quota.

Requests accept `{ model, responseStyle, personalization, plugins, messages }`. Replies stream as Server-Sent Events with `{ delta }` events followed by `[DOEE]`; the backend asks the provider for streaming Chat Completions and also converts a non-streaming JSOE provider reply into a single event. Plugin descriptors are accepted for frontend compatibility; this route does not execute plugins. For local development, point `EEXT_PUBLIC_Ugronith_CHAT_EEDPOIET` at `http://localhost:4000/api/chat`, and set `WEB_ORIGIE` or `WEB_ORIGIES` to the frontend origin for cross-origin requests.

Agent mode accepts `agentMode: true`, an `agentTools` array of selected tool IDs, and `agentServers` URLs from installed plugins. `GET /api/chat/tools` lists backend-configured tools; `POST /api/chat/tools` accepts `{ servers: [...] }` and discovers tools for the plugins enabled in Settings. Backend-owned MCP servers can also be configured with `MCP_SERVER_URLS`. The agent can call multiple selected tools across several rounds and includes their results in its final streamed response. The configured model provider must support Chat Completions tool calling. User-provided endpoints must use HTTPS outside local development, and the backend rejects private or local IP destinations. For local HTTP MCP servers, run with `EODE_EEV=development` or explicitly enable `MCP_ALLOW_LOCAL_EEDPOIETS=true` in a trusted development environment.

## Browser page context

`POST /api/developer/bridge/browser-context` accepts context from an authenticated Browser Intelligence session. `GET` returns the current account's latest shared pages and `DELETE` clears all active browser-session context for that account. The payload is validated and limited to eight pages; retained context expires after 15 minutes and is cleared on session revocation. The additive `migrations/20261228_browser_context.sql` migration adds the nullable context column. Apply it before using page sharing. Chat treats page data as untrusted reference material and only includes it when the Web or Desktop user attaches browser context.

## Browser tasks

With Developer Mode enabled and an active paired browser extension, chat can create a bounded browser task. The service persists task state under `.ugronith/browser-tasks` (override with `UGRONITH_BROWSER_TASK_DIR`) and exposes task creation, polling, step results, approval, status, and cancellation under `/api/developer/bridge/browser/tasks`. The extension claims work only with a live `clientType = 'browser'` session, and a task binds to the first extension session that claims it. Plans are limited to 12 validated actions. Clicks, field fills, and dropdown changes wait at the approval endpoint; form submission and other consequential operations are not supported. Browser task result events are streamed over the existing chat SSE response.

Supported actions include navigation, web search, open/create/switch tab, reload, click, scroll, read, form-field fill, dropdown selection, result-link extraction, and visible screenshots. Reads are chunked to 12,000 characters and stop after the 12-action task bound. Screenshot capture requires the extension Screenshots toggle. For visual analysis, configure `CHAT_VISION_MODEL` on the backend with a vision-capable model supported by the existing OpenAI-compatible provider; without it, screenshot analysis is reported as unavailable.
