# GitHub Packages and AWS CodeArtifact

Use GitHub Packages for scoped npm packages. CodeArtifact supports npm and Python. A profile selects one format and destination. Keep the profile file outside the checkout. Never accept credential values or endpoint URLs in tool arguments.

## Local setup

The operator creates `~/.notarize/registries.json` as a regular file owned by the current user with mode 0600. Keep the parent directory private. Use separate profiles for each repository and format. Start with read access. Only enable `publish` after checking who can install the package and who may publish it.

```json
{
  "github-kit": {
    "provider": "github", "format": "npm",
    "owner": "example", "packages": ["@example/kit"],
    "token_env": "NOTARIZE_GITHUB_PACKAGES_READ",
    "write_token_env": "NOTARIZE_GITHUB_PACKAGES_WRITE",
    "repository": "example/kit", "publish": true
  },
  "aws-kit": {
    "provider": "codeartifact", "format": "npm",
    "domain": "example", "owner": "123456789012",
    "region": "us-east-1", "repository": "packages",
    "packages": ["@example/kit"],
    "aws_profile": "reader", "write_aws_profile": "publisher",
    "mirror_from_github": "github-kit", "publish": true
  },
  "aws-python": {
    "provider": "codeartifact", "format": "pypi",
    "domain": "example", "owner": "123456789012",
    "region": "us-east-1", "repository": "packages",
    "packages": ["example-kit"],
    "aws_profile": "reader", "write_aws_profile": "publisher",
    "publish": true
  }
}
```

- **GitHub Packages** requires a lowercase owner scope. Use a [classic PAT](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry) with read:packages for reads and write:packages for publication. In Actions, map the workflow token to both named variables and grant appropriate package permissions. Set the profile repository to the exact workflow repository and pass GITHUB_ACTIONS and GITHUB_REPOSITORY. The check verifies repository access and workflow context. Check package linkage, inherited access and actual visibility in GitHub separately.
- **CodeArtifact** uses AWS CLI v2. Authenticate each named profile locally. When both AWS profile fields are omitted the CLI uses the existing AWS session, including credentials supplied by an OIDC workflow. Check which variables the MCP host forwards. The server checks the STS caller and native repository endpoint. Readers need GetRepositoryEndpoint, ListPackageVersions and ListPackageVersionAssets. Publishers need endpoint access, [token permissions](https://docs.aws.amazon.com/codeartifact/latest/ug/tokens-authentication.html), PublishPackageVersion and appropriate metadata permissions such as PutPackageMetadata for npm. The server obtains a 15-minute token at execution and leaves global login settings alone.
- **Routing** must match the profile. For npm behind a custom domain, an optional `npm_alias` such as `https://packages.example.org/npm/packages/` permits that existing route in project configuration. Publication uses the native endpoint. Python accepts the native upload endpoint and its `simple/` index. Avoid conflicting environment overrides. npm `private: true` prevents publication even with a profile.
- **Mirroring** is optional. Remove `mirror_from_github` for AWS-only npm publishing. When configured, the profile accepts the GitHub registry in publishConfig and requires the GitHub tarball to match before uploading to AWS. Keep the same local tarball for both calls. Each destination has its own confirmation and recovery state.

## Release procedure

1. Pass the same profile to package_inspect, package_build and package_verify. With a profile, omit destination. Builds and smoke tests receive no registry credentials. Prepare dependencies and Python build backends locally. Private checks use offline package manager settings, and pip skips dependencies. Packages requiring downloads or isolated source builds can fail. Run only trusted code. A temporary home does not restrict filesystem or network access by project scripts.
2. Call npm_registry or pypi_registry with action=auth_status, path, name and profile. Check the identity. This does not test publishing rights. Run status with an exact version before resuming.
3. Use action=publish with the same inputs plus artifacts and reviewed sha256 values in order. For npm select a tag. For Python choose uploader=uv or twine. Show the preview and confirm each destination separately. Private profiles support direct publication only. Use existing provider-specific CI workflows. The package_ci generator targets public registries.
4. Run action=verify using the original files. GitHub answers a tarball download with one redirect to its package file store. Verification follows exactly that hop, without the token, and refuses any other redirect. AWS compares the [asset SHA-256 hashes](https://docs.aws.amazon.com/codeartifact/latest/ug/list-assets.html). A matching digest verifies the file, without checking dist-tags or consumer permissions. On partial failure, retry only the incomplete destination with the entire original file list. Only missing files upload. A mismatch requires investigation.
5. Run package_verify with published=true and the profile. Report installation failures separately from hash verification. Never retry a private package against a public registry.

Example Python preview with local paths replaced for your project

```json
{
  "action": "publish", "profile": "aws-python",
  "path": "/work/kit", "name": "example-kit",
  "artifacts": ["/work/kit/dist/example_kit-1.0.0-py3-none-any.whl", "/work/kit/dist/example_kit-1.0.0.tar.gz"],
  "uploader": "twine"
}
```
