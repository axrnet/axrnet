# Security Policy

## Supported versions

Security fixes are prepared against the current AXRNET development line. AXRNET is pre-1.0; compatibility and support commitments may change before the first stable release.

## Reporting a vulnerability

Please do not publish exploit details, credentials, personal data, or a proof of concept in a public issue. Use GitHub's private vulnerability reporting / Security Advisories feature when it is enabled for the repository.

The repository's private reporting channel must be enabled and tested before AXRNET is promoted as a publicly supported production framework. If private reporting is unavailable, maintainers must establish a private contact channel before asking a reporter to disclose sensitive technical details.

## Scope and deployment notes

The bundled AXRNET Studio dashboard is a local in-memory demo, not an authentication boundary or a production admin panel. Applications must independently configure authentication, authorization, TLS, trusted proxies, secrets, database permissions, CSRF protection, and operational endpoint access.
