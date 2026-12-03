# Express: inherited router parameters

`express/router-parent-param` is an informational architecture signal in
full scans. It requires observable evidence of all three conditions:

- A locally created Express app/router mounts a locally created child router
  via a literal path with a named parameter.
- A direct child route invokes an inline or statically resolved local handler
  that reads that named request parameter, and the child route does not
  declare the same name.
- The child was created without options or with statically known options
  that omit `mergeParams` or set it to `false`.

The check understands lexical feature-flag blocks, CommonJS destructured
handler aliases with direct exports, and simple TypeScript/ESM named or
default imports of relative local handler modules. It does not execute Express,
resolve external handlers, trace calls into helpers, follow cross-file router
exports, reason about chains with middleware, expand computed paths or path
patterns, infer unknown/dynamic options, or run in a changed-file-only scan.
In these cases silence is not proof of correctness. Before changing the child
router, add an integration test that verifies the mounted parameter arrives
in the expected handler and rerun the real route tests. No automatic fix is
offered.
