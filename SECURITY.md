# Security Policy

## Supported builds

Security fixes land on `main` and in the official releases at
[github.com/cixxwastaken/larp-rtx/releases](https://github.com/cixxwastaken/larp-rtx/releases).
Source builds from other branches or forks, community launchers, and repacks are
not covered by this policy.

## Reporting a vulnerability

**Do not open a public issue containing exploit details, tokens, personal data,
or a binary attachment.**

Private vulnerability reporting is enabled for this repository. Submit a report
using GitHub's **Report a vulnerability** control on the
[Security advisories page](https://github.com/cixxwastaken/larp-rtx/security/advisories).
Reports submitted through this private form are not public Issues or Discussions.

If the reporting control is unavailable, contact a repository maintainer through
a verified private channel. Do not send vulnerability details through public
Issues, Pull Requests, Discussions, comments, or chat. Ask only for a secure
reporting channel until a maintainer confirms one.

Please include:

- the exact commit, tag, or release asset and its SHA-256;
- platform, GPU/driver, and whether the build was source-built or downloaded;
- the smallest reproduction, or the affected file and line;
- the impact you believe it has;
- whether a binary, workflow, dependency, or downloaded file is involved.

Never attach game files, saves, personal data, or a prebuilt binary. A minimal
text patch or a link to one is preferred.

Reports generated with AI assistance are welcome when the tool and the evidence
are disclosed. A report without a reproduction or an affected line is harder to
triage and we may ask for more evidence; that does not by itself mean the issue
is not a vulnerability.

## Scope

In scope: the `larp` source tree, build scripts, CI workflows, release packaging,
and the official release assets.

Out of scope: game files and saves, third-party launchers, repacks, mods,
anti-cheat or DRM bypasses, and issues that require a pirated or modified game
copy. Report those to the upstream project or vendor.

## Verifying a download

Official assets are the files attached to a release at
[github.com/cixxwastaken/larp-rtx/releases](https://github.com/cixxwastaken/larp-rtx/releases).
PR test artifacts are not releases and are not supported builds.

Release notes may list a SHA-256 for the archive, and GitHub shows a digest for
each uploaded asset. Hash the downloaded **archive before extracting** it: the
hash of the ZIP is not the hash of `bin\larp.exe` inside it. See
[Verifying a download](docs/releases.md#verifying-a-download) for the PowerShell
command; on Linux use `sha256sum the-file.zip`. A matching hash proves the file
is byte-identical to the published asset; it does not prove the build is free of
bugs or malware.
