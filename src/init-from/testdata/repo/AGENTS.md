# Orders platform

<!-- maintained by the platform team -->

## Rules

- Handlers return errors in the `{ "error": ... }` envelope only.
- [ ] List endpoints use cursor pagination, not offset.
1. Every mutation is audit-logged.

| Area | Owner |
| --- | --- |
| Orders | Team Relay |

```bash
cargo test --all
```
