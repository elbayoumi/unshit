# Search Plan — Pilot: N+1 Detection Tools for TypeScript / Prisma

**Gate G1:** Every channel below is planned with at least two query families or a written skip reason.

| # | Channel | Query families (minimum 2) or skip reason |
|---|---|---|
| 1 | Code hosting (GitHub) | (a) `"prisma" "n+1" eslint OR rule OR lint OR ast`, (b) `"query in loop" OR "await in loop" "prisma" OR "typeorm" OR "sequelize" typescript` |
| 2 | Package registries & marketplaces (npm, ESLint, Semgrep, VS Code) | (a) `npm: eslint-plugin prisma`, `npm: n+1 query detector typescript`, (b) `semgrep registry: prisma loop OR n+1`, `biome / oxlint prisma` |
| 3 | Official docs & issue trackers (Prisma, typescript-eslint, Biome) | (a) `site:github.com/prisma/prisma "n+1" OR "query in loop" lint`, (b) `site:typescript-eslint.io OR site:biomejs.dev "n+1" OR "prisma"` |
| 4 | Commercial products & their docs | (a) `SonarQube OR SonarCloud typescript "prisma" OR "n+1" OR "database query in loop"`, (b) `Codacy OR CodeClimate OR DeepSource OR Snyk Code typescript "n+1" OR "query in loop"` |
| 5 | Academic literature | (a) `"N+1" "ORM" static analysis detection TypeScript OR JavaScript`, (b) `"database query in loop" static analysis AST ORM` |
| 6 | Community discussion & curated lists (leads only) | (a) `awesome-prisma OR reddit r/prisma "n+1" static OR eslint`, (b) `stackoverflow "detect n+1" prisma static OR eslint` |
| 7 | Backward & forward snowballing | Follow references, comparisons, and "alternatives" sections from any Tier A/B/C candidate found in Channels 1–6. |
