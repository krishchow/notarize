# First release walkthrough

For Demurely 0.1.0 inspect packages/typescript and packages/python. Check TypeScript exports under dist and the Python console script. Compare these files to the release SHA256SUMS.

- demurely-0.1.0.tgz
- demurely-0.1.0-py3-none-any.whl
- demurely-0.1.0.tar.gz

For fresh builds install locked prerequisites first. Use package_build manager=npm with build_script=true for TypeScript and manager=uv for Python. Review fresh digests independently. Do not replace reviewed archives mid-release.

Verify each package locally. Check registry status and authenticate. Stage npm and finish interactive approval. For Python choose a pending publisher or a local token. Demurely's workflow takes tested files from a tagged GitHub Release. Preserve that source of artifacts when adapting it. Check each registry independently after interruptions. Never republish a reference release as a test.

After verification users install with npm install demurely@0.1.0 or python -m pip install demurely==0.1.0.
