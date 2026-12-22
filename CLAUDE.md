# MCF Web

The website and internal tools of MCF Soluciones (self-service laundromats in Madrid, plus stores
in Mexico): the public site at mcfsoluciones.com, and behind PIN sign-in the Hub, Reportes,
gastos, tickets/facturas, the kiosk status pages, the accountant's access and the investors' page. Static pages in
`public/` with Vercel functions in `api/`, Turso (libSQL) as the database, and AWS Lambdas in
`lambda/` for the daily sales import and the kiosk watch.

**The full reference (architecture, schema, routes, env vars, Lambdas, business concepts) is
[docs/reference.md](docs/reference.md).** Read the section for the area you change. Other docs:
`docs/adding-a-sucursal.md`.

How work is done here (issue → branch → merge, docs in every commit) is in
`.claude/rules/solo-workflow.md`, which loads automatically. **The default branch is `master`**:
read `main` in that file as `master`.

## Commands

| For | Run |
|---|---|
| Install | `npm ci` (the cloud hook runs it) |
| Checks before every merge | `node --test "tests/kiosk/*.test.js"` (temporary file databases, never production), and `node --check` on changed `.js` files |
| Run locally | `npx vercel dev` (needs the env vars in `docs/reference.md`) |

## Deploy

- **Site and functions:** Vercel project `mcf-web`, connected to GitHub: merging into `master`
  deploys production. Production must always be `master`: never deploy a branch to production with
  the CLI, or `master` falls behind what's live.
- **Lambdas** (`lambda/mcf_dailySales`, `lambda/mcf_kioskWatch`, the Gmail importers): deployed by
  hand with `aws lambda update-function-code`, as in `docs/reference.md`. Ask first.

## Cloud sessions

The cloud environment may carry the production Turso and AWS credentials. Tests never use them.
Anything that writes to Turso, sends a Telegram alert or invokes a Lambda is a production write:
ask first.

To reach Turso from a cloud session, the environment's network must allow the database host
(`mcf-eflores89.aws-us-west-2.turso.io`, added 2026-12-16), and Node scripts must run with
`NODE_USE_ENV_PROXY=1`: Node's built-in fetch, which `@libsql/client` uses, ignores the session's
proxy otherwise and fails with `getaddrinfo ENOTFOUND`.

## Guardrails

- **Spain and Mexico stay separate:** Mexican stores never enter Spain's numbers (see
  `api/_lib/sucursales.js` and its tests). The investors' net income adds both, at the owner's request.
- **The kiosk's error catalog** is `laundry-replacement`'s `error-catalog.json`, copied to
  `public/data/kiosk-errors.json`; a test checks they match.
- **The accountant sees only released months.** An owner sets "Liberado hasta" in /reporte → Configuración;
  every route she reaches enforces it on the server (see Accountant Access in `docs/reference.md`).
- **Investors** see only their own loan, at `/inversores`. Its terms are in `api/_lib/investors.js` and are contractual:
  change them only when the owner asks (see Investor Access in `docs/reference.md`).
- Money and tax documents (tickets, facturas, NIF) are legal records: change their content only
  when the owner asks.

## Language

UI copy is Spanish (es-ES). Code, docs, commits and issues are in English.
