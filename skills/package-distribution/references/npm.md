# Public npm

Reviewed 2026-12-26 against [npm stage](https://docs.npmjs.com/cli/v11/commands/npm-stage/) and [trusted publishers](https://docs.npmjs.com/trusted-publishers/).

Use a current npm CLI with stage support. Check npm help stage locally. Trusted publishing requires npm 11.5.1 or later and Node 22.14.0 or later. Verify package scope, repository and public access.

Call npm_registry with path, name and action=auth_status. If necessary, have the user run npm login in their terminal, finish the browser flow and enable 2FA. The tool reads a public registry token from the user's .npmrc, NPM_TOKEN, token_env or an explicit Demurely keyring reference.

Prefer action=stage with artifacts for interactive first releases. Omit tag for an ordinary release: npm then applies latest and refuses a version below the current latest. A prerelease or a backport needs an explicit tag such as next. Never pass tag=latest for those. A new name gets a publicly visible placeholder before the staged version becomes installable. The tag is fixed when staging. Record the returned stage_id. Use stages to find interrupted submissions and stage_status with version or stage_id to inspect one.

For approve supply the original tarball, version and tag. The tool compares staged bytes before approval. If a browser challenge cannot complete over stdio, have the maintainer approve on npmjs.com or run npm stage approve with the reviewed ID locally. Run verify even after a timeout. Direct publish needs separate release intent.
