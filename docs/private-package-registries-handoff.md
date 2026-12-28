# Private package registries

Research handoff, 2026-12-26. Keep this backlog in the repository. GitHub Packages and CodeArtifact profiles are implemented. See the [current guide](../skills/package-distribution/references/private-registries.md). The remaining design notes below include future capabilities and illustrative schemas. Do not expose URL arguments.

## Profile and policy

Create a user-owned profile store outside project trees with restrictive permissions. A project may suggest a profile name. Only an operator can create or change a profile through a confirmed preview.

~~~json
{
  "name": "company-python",
  "ecosystem": "python",
  "kind": "artifactory",
  "index_url": "https://packages.example.com/python/simple/",
  "upload_url": "https://packages.example.com/python-local/",
  "credential_ref": "op://Engineering/Packages/token"
}
~~~

Treat credential_ref as a read reference. Require a separate write_credential_ref, explicit scopes or normalized project names, permitted download origins and write capability before uploading. Model package identity, access and endpoint separately. Add optional CA path, auth kind, provider account, region, domain, repository and immutable profile revision. Resolve references locally via keychain, environment, Demurely or a provider broker. Never persist resolved values.

1. Resolve the selected profile before lookup. Compare project, workspace, user and environment routes. Stop on any ambiguity, including missing profiles. Never probe public services for availability or dependencies. Normalize scope and path segments before matching. Reject encoded separators, traversal, userinfo, query strings and fragments in endpoints. Require HTTPS and certificate validation, including a configured private CA where needed.
2. Discover read capabilities using authenticated read-only requests scoped to this repository. Intersect detected support with declared policy. Default to metadata and downloads only. Represent publish, identity, tags, stage, OIDC, hashes and resumable uploads individually. Return the missing capability and required profile setting or provider action. Never emulate staging with direct publication.
3. Resolve identity immediately before preview and execution. Bind approval to principal, endpoint set, profile revision, visibility, name, version, tag and all digests. Refresh credentials only for the same verified identity and destination. Persist sanitized attempt state and reconcile before retries.
4. Use a disposable home and replacement environment. Never run vendor login commands that edit global settings. Disallow arbitrary redirects. For approved external file stores make a new request without registry credentials, cookies or referrer. Suppress signed URLs and provider bodies in errors, logs and jobs.

## npm adapters

Build a temporary mode-0600 npmrc with an explicit default registry, exact scope mappings, path-specific authentication and an optional CA file. Point userconfig and globalconfig to temporary paths in a neutral working directory. Match path components including the trailing slash. Reject conflicting publishConfig, environment overrides and unauthorized scopes before sending a name. See [npm configuration](https://docs.npmjs.com/cli/v11/configuring-npm/npmrc/).

| Provider | Implementation and acceptance test |
|---|---|
| [GitHub Packages](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry) | Require a lowercase owner scope at npm.pkg.github.com. Check repository association and package access. Support a classic PAT with read:packages or write:packages as needed, or Actions GITHUB_TOKEN with packages read or write and repository grants. Reject owner mismatch offline. Verify linked repository access with a separate read principal. |
| [CodeArtifact](https://docs.aws.amazon.com/codeartifact/latest/ug/npm-auth.html) | Resolve STS caller and discover the npm endpoint by account, region, domain and repository. Obtain a short-lived token with GetAuthorizationToken and sts:GetServiceBearerToken. Require GetRepositoryEndpoint, ReadFromRepository and appropriate PublishPackageVersion and PutPackageMetadata grants. Simulate expiry, refresh once and reject changed accounts or repository paths. |
| [Verdaccio](https://verdaccio.org/docs/setup-npm/) | Support custom base paths, scoped routing, provider token authentication and CA bundles. Verify private installation and publication through an isolated fixture. Reject a wrong CA and unsupported stage requests. |
| Generic npm-compatible | Require endpoint, scope, credential prefix and capabilities. Verify read-only defaults and fail closed on unsupported whoami, tags or write operations. Check tarball SHA-256 independently of provider integrity fields. |

## Python adapters

Use the [Simple Repository API](https://packaging.python.org/en/latest/specifications/simple-repository-api/) with JSON negotiation and HTML fallback. Lowercase names and collapse runs of dash, underscore and dot to one dash. Resolve file links relative to the normalized trailing-slash project URL. Parse hashes, yanked flags and requires-python. Validate advertised digests and download every reviewed artifact to compute SHA-256. A missing hash requires byte comparison. If a file cannot be fetched mark it unverified and block duplicate upload. Distinguish authenticated 404 from 401, 403 and propagation delay.

Configure one explicit install index, independently select the upload URL and optionally a deployment-specific verification index. Respect [uv index semantics](https://docs.astral.sh/uv/concepts/indexes/). Disable public defaults and implicit extra indexes. Test a same-name public package with a higher version and assert zero requests to it.

| Provider | Implementation and acceptance test |
|---|---|
| [CodeArtifact](https://docs.aws.amazon.com/codeartifact/latest/ug/python-configure-twine.html) | Discover the pypi repository endpoint. Append simple/ for reads only. Use username aws and temporary token for the selected path. Verify renewal after wheel upload by listing before resuming the sdist. |
| [Artifactory](https://jfrog.com/help/r/jfrog-artifactory-documentation/pypi-repositories) | Read via a virtual repository and publish only to the explicit local deployment endpoint. Verify against that local repository before trusting a delayed virtual listing. Simulate stale and conflicting upstream copies. |
| devpi and compatible | Bind user and index path separately. Support scoped basic or token authentication as declared. Verify relative links, missing hashes, inherited indexes and denied deployment without forwarding credentials. |
| Generic Simple index | Require HTTPS and explicit read credentials. A Simple API alone grants no upload capability. Test HTML-only, JSON, malformed records and a read-only deployment rejection. |

## Fixtures and delivery

Start with pure routing, normalization and capability tests. Add fake runners, a recording HTTP transport and simulated CodeArtifact and Artifactory responses for expiry, 403, partial upload, stale listing and cross-origin redirect. Assert zero public DNS or HTTP requests for every conflict. Scan previews, logs and state for canary secrets.

Run Verdaccio on an internal Docker network with uplinks disabled, an ephemeral volume, a TLS reverse proxy under a path prefix and throwaway reader and publisher users. Preload images and archives offline. Inspect proxy logs for exact scope and credential boundaries. Compare global configuration before and after, then destroy the fixture. Require separate confirmation for missing files only. Release adapters independently after table tests pass and changed identity, endpoint, revision or digest invalidates prior approval.
