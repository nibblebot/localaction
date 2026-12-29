#!/bin/sh
# Releases the current main: make release VERSION=0.2.0
# Checks everything first, then tags and pushes to both remotes; the tag on github starts
# .github/workflows/release.yml, and this waits for that run to pass. Safe to rerun after a failure.
set -eu

die() {
	echo "release: $1" >&2
	exit 1
}

version=${1#v}
echo "$version" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+' || die 'usage: make release VERSION=X.Y.Z'
tag=v$version
repo=nibblebot/localaction
cd "$(dirname "$0")/.."

[ "$(git branch --show-current)" = main ] || die 'not on main'
[ -z "$(git status --porcelain)" ] || die 'uncommitted changes'
gh auth status --hostname github.com >/dev/null 2>&1 || die 'gh is missing or not logged in: gh auth login'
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

# GitHub can accept a tag without starting the workflow, so a push alone is not a release. Failed
# queries count as "not yet": the network may drop while waiting.
echo "Pushed $tag. Waiting for the release workflow to start."
run=
tries=0
while [ -z "$run" ]; do
	if [ "$tries" -ge 24 ]; then
		die "no workflow run for $tag after 2 minutes. Check https://github.com/$repo/actions, then push the tag again:
  git push github :refs/tags/$tag
  git push github $tag"
	fi
	[ "$tries" -eq 0 ] || sleep 5
	tries=$((tries + 1))
	run=$(gh run list -R "$repo" --workflow release.yml --event push --branch "$tag" \
		--commit "$commit" --limit 1 --json databaseId --jq '.[0].databaseId // empty') || run=
done

url=https://github.com/$repo/actions/runs/$run
echo "Running: $url"
result=
tries=0
while [ -z "$result" ]; do
	[ "$tries" -lt 180 ] || die "still not finished after 30 minutes: $url"
	[ "$tries" -eq 0 ] || sleep 10
	tries=$((tries + 1))
	result=$(gh run view "$run" -R "$repo" --json status,conclusion \
		--jq 'select(.status == "completed") | .conclusion') || result=
done
[ "$result" = success ] || die "the workflow ended with '$result': $url
  see why:   gh run view $run -R $repo --log-failed
  try again: gh run rerun $run -R $repo --failed"
echo "Released $tag: https://github.com/$repo/releases/tag/$tag"
