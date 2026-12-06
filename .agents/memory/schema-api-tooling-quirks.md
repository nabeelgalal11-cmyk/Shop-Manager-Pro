---
name: Schema and API tooling quirks
description: Environment-specific constraints encountered when publishing database schema changes and regenerating the OpenAPI client.
---

When adding a narrow database change, prefer an explicit additive SQL migration against `DATABASE_URL` if Drizzle push stops on an unrelated destructive prompt. Do not force truncation of existing master data just to apply an additive column.

When regenerating the OpenAPI clients, verify that the current Orval setup can resolve the local YAML input before relying on it; in this workspace the installed Orval version can fail even with an absolute target and clean the generated directories, so preserve the checked-in clients and make only narrow contract additions when needed. Validate the source YAML separately: resolver errors can mask existing indentation errors that prevent parsing.

Orval endpoints combining path and query parameters can emit a TypeScript query type and a Zod path schema with the same exported `*Params` name. Check both generated barrels before using such a contract; avoid fixing collisions by hand-editing generated output.

**Why:** The combined schema/type barrel rejects duplicate names even though code generation itself reports success.

**How to apply:** Prefer unambiguous parameter contracts for new endpoints, or explicitly configure distinct generated names, then typecheck the generated libraries.

For integration tests that import the full API app, use the established `tsx/cjs` runner. Running these route tests through the ESM test runner can fail before tests start because a named export from `@workspace/api-zod` is unavailable in the current package build.

**Why:** The workspace database contained existing customer data that triggered an unrelated unique-constraint prompt, while Orval failed before parsing the local OpenAPI file and cleaned generated output. A separate YAML parse also revealed existing indentation errors in schema properties.

**How to apply:** Use additive migrations for isolated schema changes. Before client generation, validate the OpenAPI YAML with a parser, then confirm Orval resolves its input; preserve generated clients until both checks succeed. Run full API route tests with the `tsx/cjs` hook used by the existing integration suites.