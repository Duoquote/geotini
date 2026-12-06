# Security

geotini is a parser for input you usually don't control: a string from a URL or a form, a value from a column someone else wrote. So a decoder bug can be a security bug, and I'd like to hear about those privately before they're public.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: open the [Security tab](https://github.com/Duoquote/geotini/security) and press "Report a vulnerability", or go straight to [the form](https://github.com/Duoquote/geotini/security/advisories/new). Only the maintainer sees the report. Please don't open a public issue or pull request for it.

The most useful report has the implementation and its version, the string or value that does it (or a short program that makes one), and what happened. For a hang or a memory problem, say how long the input is and how much time or memory it took.

I'll answer in the private report on GitHub, usually within a week. Once a fix is ready we agree on when it goes out, and the advisory is published with the release that fixes it. Tell me if you want to be credited.

## What counts

Anything an untrusted string or binary value can make a decoder do that it shouldn't:

- Crashes. A panic, a segfault, a stack overflow or any error other than the refusal error the implementation documents (`GeotiniError` with a code from SPEC.md section 14, or the language's equivalent). In libgeotini and the SQLite, DuckDB and PostgreSQL extensions a crash takes the host process down with it, so those count the same.
- Hangs. Decoding is linear in the length of the input (SPEC.md section 15), so a string whose decoding time grows faster than its length is a bug.
- Memory blowups. A decoder must not reserve more from a count than SPEC.md section 15 allows, and with `maxLength` and `maxPositions` set it must stay within them. Memory well beyond those bounds counts, on valid input and on input that gets refused.
- Wrong decoding. A valid string that decodes to other numbers than SPEC.md gives, or a string the spec says to refuse that decodes anyway.
- Disagreement. A valid string or value that decodes differently in two implementations, or is accepted by one and refused by another. Two systems that read the same input differently can be played against each other, so this counts even when each answer looks fine on its own.

A flaw in SPEC.md itself counts too, like two different valid strings with the same geometry, settings and coding choices (section 16.3).

Some things are known and documented in SPEC.md section 22, so they aren't vulnerabilities: the CRC-32C check isn't a signature and anyone can compute it, a string without a check passes unless the reader requires one, a valid string can hold coordinates off the globe or rings that cross, and a large valid string within the limits builds a large geometry. Plain bugs that aren't about untrusted input, like a wrong error code or a typo in a README, can go in a normal issue.

## Supported versions

Each package has its own version. The latest 0.1.x release of each one gets security fixes:

- JavaScript: `@duoquote/geotini` on npm and JSR
- Python: `geotini` on PyPI
- Rust: `geotini` on crates.io
- Go: `github.com/duoquote/geotini/src/go` and its `orb` module
- Java: `io.github.duoquote:geotini` and `geotini-jts` on Maven Central

Older releases don't get fixes, so update to the latest 0.1.x. libgeotini, the SQLite, DuckDB and PostgreSQL extensions and the PL/pgSQL functions aren't published yet: fixes for them land on `main`, and you build from there.
