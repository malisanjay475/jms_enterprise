#!/usr/bin/env bash
# Fails when the staging-only Order vs Sales demo (PR #2380) is in the tree.
#
# The demo lives on develop (staging) on purpose. Release branches are cut from
# develop, so every develop -> main release brings it back unless someone takes
# it out by hand. CI runs this on PRs to main and before a production deploy so
# a release that still carries the demo fails loudly instead of shipping it.
#
# Usage: bash scripts/check-no-staging-demo.sh   (from the repo root)
set -euo pipefail

found=()

if [ -e BACKEND/src/modules/orderSalesDemo ]; then
  found+=("BACKEND/src/modules/orderSalesDemo/ (the demo module folder)")
fi

if grep -q "registerOrderSalesDemoRoutes" BACKEND/src/app/registerRoutes.js 2>/dev/null; then
  found+=("registerOrderSalesDemoRoutes in BACKEND/src/app/registerRoutes.js (the route wiring)")
fi

if grep -q "/order-sales-chart" BACKEND/PUBLIC/assets/app.js 2>/dev/null; then
  found+=("/order-sales-chart in BACKEND/PUBLIC/assets/app.js (the menu item)")
fi

if [ "${#found[@]}" -eq 0 ]; then
  echo "OK: the staging-only Order vs Sales demo is not in this tree."
  exit 0
fi

echo "::error title=Staging-only demo on a production branch::The Order vs Sales demo (PR #2380) is staging-only and must not reach main."
echo ""
echo "The staging-only Order vs Sales demo is still in this tree:"
for item in "${found[@]}"; do
  echo "  - ${item}"
done
echo ""
echo "It belongs on develop (staging) only. Take it out on the release branch:"
echo ""
echo "    git show 437f8fdc --format= | git apply --index"
echo "    git commit -m \"chore: take the staging-only Order vs Sales demo off production\""
echo "    git push"
echo ""
echo "Then re-run this check. Do not remove the demo from develop."
exit 1
