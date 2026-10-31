#!/usr/bin/env bash
# run-batch.sh — the T06 batch loop: per-material CORRECT bg fingerprints
# (the batch QC report caught a placeholder-hue run once — this runner
# carries the real map so the loop never repeats that mistake)
set -e
REPO=${REPO:-"G:/Individual work/workHub/compo"}
export WORK=${WORK:-"$TEMP/compo-t01"}
export TARGET=white
run() { bash "$REPO/corpus/ecommerce-listing/T01-cutout-white/tools/run-material.sh" "$@" >/dev/null 2>&1; }
run perfume-pink-bg      1200 900  244,125,141 60
run headphones-yellow-bg 1200 800 224,186,46  60
run sneaker-red-bg       1200 800 203,4,27    40
run sneaker-soft-bg      1200 1500 237,228,225 45
MULTIOK=1 run display-multi-object 1200 1800 182,164,144 45
echo "batch loop complete"
