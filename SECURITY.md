# Security

Mergen Gate is a safety tool, so reports about bypasses are welcome and taken seriously.

**Report privately:** use GitHub's "Report a vulnerability" (Security tab) on this repository. Please do not open a public issue for a bypass.

In scope: ways for an agent or a web page to get a call approved without the user, ways to read the approval page without its token, secrets leaking into receipts, and install/uninstall touching files it should not.

Out of scope (documented limits): the gate is not a sandbox; classification is a heuristic; `--lan` is plain HTTP on your own network.
