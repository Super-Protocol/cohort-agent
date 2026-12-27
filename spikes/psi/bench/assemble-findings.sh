#!/usr/bin/env bash
# Rebuilds FINDINGS.md from the prose in findings-parts/ and the current
# measurements, so no number in it is typed by hand.
set -euo pipefail
cd "$(dirname "$0")/.."
{
  cat findings-parts/00-environment.md
  echo
  cat findings-parts/10-recommendation.md
  echo
  echo "## Measurements"
  echo
  echo "Median of the repetitions in each row, because one container cold start"
  echo "should not move a headline number. \`correct\` compares the measured"
  echo "result against the known expected intersection in every repetition."
  echo "The 100k GCS rows are at \`fpr = 1e-6\` because \`1e-9\` does not run at"
  echo "that size — see the defects below. The \`Raw\` rows are the recommended"
  echo "configuration."
  echo
  node bench/summarize.mjs | sed 's/^## /### /'
  echo
  cat findings-parts/30-candidates-and-comparison.md
  echo
  cat findings-parts/40-defects.md
  echo
  cat findings-parts/50-design-notes.md
  echo
  cat findings-parts/60-others.md
} > FINDINGS.md
echo "FINDINGS.md rebuilt ($(wc -l < FINDINGS.md) lines)"
