set -e
here=$(cd "$(dirname "$0")" && pwd)
v=$1
if [ "$v" = baseline ]; then exit 0; fi
if [ "$v" = unported ]; then
  sed -i -E 's#("@volar/[a-z-]+": )"[^"]+"#\1"2.5.0-alpha.0"#' packages/ts-plugin/package.json
  printf '\nminimumReleaseAge: 0\n' >> pnpm-workspace.yaml
else
  for p in "$here/$v"/*.patch; do git apply -v "$p"; done
fi
git diff --stat
