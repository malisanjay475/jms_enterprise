# Visitor directory

Open Visitors → All visitors with a management or visitor viewer account.
Pending approvals still take priority on entry. The directory starts with 30 days.
All history removes the date restriction. Select a visit to see its timeline and
expand the latest 25 records matching the mobile number in authorized factories.
Shared phones can produce repeat or duplicate warnings. A repeat means an earlier
checked-in visit by visit date and record ID. A duplicate means two open entries
with the same mobile. Neither warning changes gate admission.

Counts represent visits, including groups, before the status filter. Holding passes
counts inside visits with numbered passes. It does not prove which physical cards
were returned. Overstay follows the booked end time or end of day in IST.
The page refreshes every 30 seconds while visible with the dialog closed.

Inside now and Upcoming reset other filters while keeping the factory.
Print muster list always includes all inside visits for the selected factory scope,
even overnight visits, with group sizes. Check the timestamp and local sync status
before relying on a printed list. Excel uses all filtered pages. Large files use
browser memory. Pages are separate reads, so retry if the register changes during
export. The directory detects changing totals or repeated IDs, but cannot guarantee
a single snapshot across requests.

## Visitor workspace

Approvals shows requests you can decide, the latest refresh time and up to five
recent records for today in IST. The side panel shows the selected factory scope
for viewers with directory access. Other users see their own visits for today.
Use View today’s visits to open that day. The register includes gate times and
pass numbers. Reports and Settings have shortcuts to individual sections.
On small screens swipe across the tab bar to reach the remaining sections.
The gate and public registration pages use the same visitor stylesheet.

## Release and rollback

Deploy the three visitor pages and both visitor-workspace and visitor-directory assets together with the backend module.
GET /api/visitors/visits with view=all and page (one-based) opts into pagination.
Size accepts 25, 50, 100 or 200. The response adds counts, page and size.
history=1 removes dates. Other callers retain the existing list behavior.
The stats response adds comparison for authorized factories. No migration,
configuration, gate app or scanner update is needed.

Verify the viewer's factory scope, approvals, photos, next page, filtered export,
overnight muster list and reports after deployment. Roll back the page, assets
and visitor route changes together and restart the application. No data rollback
is required.

Daily traffic pairs the blue visit line with teal arrival bars. Short periods
and monthly comparisons use paired bars. Hover or focus a period for counts,
then click or press Enter to open the directory by visit date. Dashboard arrivals
use check-in dates. Reports count arrivals among visits in the selected period.
Visit type and the five busiest departments use the selected report filters.
