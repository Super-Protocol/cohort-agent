#!/usr/bin/env bash
#
# A path a .gitignore here describes is a path the repository generates, and
# nothing generated may enter the Docker build context: every image starts from
# `COPY . .` and builds from the sources inside the container, so an artifact
# left in the builder's working tree makes the image depend on that tree rather
# than on the sources alone (.dockerignore says the rest, SUP-1338).
#
# This check exists because the omission it looks for cannot fail any other way.
# CI builds from a fresh checkout, where no artifact exists; only a local
# `docker buildx build` on a machine that has the stale directory sees it, and
# what it produces there is a working image with the wrong contents.
#
# Only `**/<pattern>` counts as coverage. A bare pattern in .dockerignore is
# anchored to the context root, while the bare .gitignore entry it would be
# compared against matches at any depth: a root-anchored `.env` leaves
# `apps/dashboard/.env.local` in the context, which `next build` reads.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

status=0

# `spikes/` is excluded whole, so what its own .gitignore names cannot reach the
# context either way.
while read -r ignore_file; do
  while read -r entry; do
    # Comments, blanks and re-inclusions describe nothing to exclude.
    [[ -z ${entry} || ${entry} == '#'* || ${entry} == '!'* ]] && continue

    # A pattern anchored to a directory (`results/data/`, `certs/*.key`) is
    # specific to the project it sits in; this check only speaks for the
    # unanchored names, which are the generated-artifact ones.
    pattern=${entry%/}
    [[ ${pattern} == */* ]] && continue

    if ! grep -qxF -e "**/${pattern}" .dockerignore; then
      echo "::error file=.dockerignore,title=Build context::${ignore_file} ignores" \
           "'${entry}' at any depth, and .dockerignore has no '**/${pattern}';" \
           "add it — a bare '${pattern}' there would only cover the context root"
      status=1
    fi
  done < "${ignore_file}"
done < <(git ls-files | grep -E '(^|/)\.gitignore$' | grep -v '^spikes/')

if [[ ${status} -eq 0 ]]; then
  echo "every generated path the .gitignore files name is out of the build context"
fi
exit ${status}
