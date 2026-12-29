# PyPI and TestPyPI

Reviewed 2026-12-26 using the [packaging tutorial](https://packaging.python.org/en/latest/tutorials/packaging-projects/) and [pending publisher guide](https://docs.pypi.org/trusted-publishers/creating-a-project-through-oidc/).

Ask the user to sign in or use password recovery on [PyPI](https://pypi.org/account/login/) or [TestPyPI](https://test.pypi.org/account/login/). If new, register on that site, verify email, enable two-factor authentication and store recovery codes privately. Accounts, projects and tokens are independent.

Set destination=pypi or testpypi explicitly. Run pypi_registry action=auth_status. Token presence cannot establish account membership. Prefer trusted_publisher for Actions. For local uploads use a token issued by the selected site. Replace a first-release account-wide token with a project-scoped token afterward. Use PYPI_TOKEN or TESTPYPI_TOKEN in the MCP server environment, token_env for another variable, or demurely_ref for a keyring reference. Verify the owner locally and pass the username as account.

Build with uv or python (python3 -m build). Install Twine for strict checks. Use validate on the exact wheel and source distribution, then publish with uploader=uv or twine. Compare all files with verify. package_verify installs dependencies and build backends from pypi.org for both destinations, because anyone can register a name on TestPyPI. The preview states this. A dependency that exists only on TestPyPI will not resolve, so verify it separately. To install from TestPyPI by hand use the returned command, which passes --no-deps.
