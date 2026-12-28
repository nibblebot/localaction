#!/bin/sh
# Releases the current main: make release VERSION=0.2.0
# Checks everything first, then tags and pushes to both remotes; the tag on github starts
# .github/workflows/release.yml. Safe to rerun after a failed push.
set -eu

die() {
	echo "release: $1" >&2
	exit 1
}

version=${1#v}
echo "$version" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+' || die 'usage: make release VERSION=X.Y.Z'
tag=v$version
cd "$(dirname "$0")/.."

[ "$(git branch --show-current)" = main ] || die 'not on main'
[ -z "$(git status --porcelain)" ] || die 'uncommitted changes'
scripts/release-notes.sh "$version"
commit=$(git rev-parse HEAD)
if tagged=$(git rev-parse -q --verify "refs/tags/$tag^{commit}"); then
	[ "$tagged" = "$commit" ] || die "$tag already exists on another commit"
fi
for remote in origin github; do
	git fetch -q "$remote" main
	git merge-base --is-ancestor FETCH_HEAD "$commit" || die "$remote/main has commits main lacks"
done

make gate
make e2e

[ -n "$tagged" ] || git tag -a "$tag" -m "$tag" "$commit"
# github last: its tag publishes the release.
for remote in origin github; do
	git push --atomic "$remote" "$commit:refs/heads/main" "refs/tags/$tag"
done
echo "Pushed $tag. Progress: https://github.com/nibblebot/localaction/actions/workflows/release.yml"
