# Development instructions

- This is the isolated M0 work area for Asterport (星泊), an independent project selectively reusing ChisaBot experience. See `docs/asterport.zh-CN.md` for the project definition and naming conventions. Historical source names and attribution must remain intact.
- Develop on the private repository's `main`. Publish selected cohesive batches on the public repository's `opensource` branch; never mirror or merge the complete private development history into the public repository. Follow `docs/release-policy.zh-CN.md` and inspect the target remote before every push.
- Use `docs/blueprint.zh-CN.md` as the target architecture and `docs/adr/0001-local-first.md` as the current implementation boundary. Planned features are not implemented capabilities.
- Keep all new implementation inside this project. Treat the existing ChisaBot source and production systems as read-only unless the user explicitly expands the scope.
- Reuse existing implementations only after recording their source, license, dependencies, and tests in the migration inventory. Do not copy credentials, private data, runtime profiles, or deployment overlays.
- Keep the runtime contract independent of UI, model provider, device, and domain. Run/Attempt are one concept. Each platform-owned Agent step has its own child Task/Run.
- Do not implement a new model loop to substitute for evaluating mature runtimes. Test doubles prove contracts only, not real Agent compatibility.
- Keep cancellation requests distinct from confirmed stop; unknown results are not permission to repeat a side effect. Capabilities are approved deployment metadata, not trusted self-reporting.
- Use Node's built-in test runner. Core admission/lifecycle tests are dependency-free; Pi/ACP integration tests use the exact SDK versions in pnpm-lock.yaml. See README for local verification commands. Test meaningful admission and failure semantics, not just source structure.
- For Unity project/editor operations, prefer Unity CLI; use Unity MCP only when CLI lacks the capability, cannot connect, or cannot complete the operation.
