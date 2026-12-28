# Security Policy

## Reporting a Vulnerability

Mezon Capps run inside capability-scoped sandboxes with strict bundle verification and SSRF guards. If you discover a sandbox escape, signature/digest bypass, SSRF bypass, privilege escalation, or storage key exposure in `@mezon/capp-sdk` or its native runtimes:

1. **Do not open a public GitHub issue.**
2. Report privately via GitHub Security Advisories (`https://github.com/mezonai/capp-sdk/security/advisories/new`) or email `security@mezon.ai`.
3. Include minimal reproduction steps, affected package/crate version, and expected vs actual behavior.

We aim to acknowledge reports within 48 hours and coordinate a fix before public disclosure.
