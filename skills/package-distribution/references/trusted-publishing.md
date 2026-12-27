# GitHub trusted publishing

Reviewed 2026-12-26. See [npm OIDC](https://docs.npmjs.com/trusted-publishers/) and [PyPI trusted publishing](https://docs.pypi.org/trusted-publishers/).

Inspect existing workflows with package_ci action=inspect. Preserve tag conventions and release-asset selection. For a new workflow generate, review YAML and write to an unused filename. Each target specifies directory, destination and environment. Set stage=true for staged npm, manager for pnpm or modern Yarn, and build=true for compiled output. Node builds expect a lockfile. Use GitHub-hosted runners. Protect each environment with reviewers and restrict deployment tags before enabling triggers. Validate locally and review the diff. Validation cannot check dashboard settings.

For a new Python project run pypi_registry action=trusted_publisher with repository=krishchow/demurely, name=demurely, destination=pypi and the package path. Enter these values at the [pending publisher dashboard](https://pypi.org/manage/account/publishing/) or the [TestPyPI equivalent](https://test.pypi.org/manage/account/publishing/).

| Field | Value |
|---|---|
| Project | demurely |
| Owner | krishchow |
| Repository | demurely |
| Workflow | publish.yml |
| Environment | pypi |

Use the filename alone. A pending publisher permits creation at first successful upload. For an existing project use Publishing under project settings. For npm bootstrap the first version locally if necessary and configure the repository, environment, filename and allowed actions in package settings.

A version tag push can already start publication. Check existing runs before a separately approved manual dispatch. Pass repository, tag and targets. Protect tags against changes and require the reviewed file at that tag.
