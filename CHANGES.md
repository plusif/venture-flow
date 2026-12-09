# Venture Flow: Orders + phone navigation update

Copy these files into your repo, keeping the same folders, then commit and push:

    git add .
    git commit -m "Add orders"
    git push

Browsers keep the old files cached. If you ever add the service worker, bump CACHE_NAME.
The first load after the update upgrades the local database to version 5 (adds the `orders` store). Existing data is untouched.

## New files
- js/nav.js        phone navigation controller (bottom bar, More sheet, active state, Advisor badge)
- css/bottom-nav.css bottom bar and More sheet styles (phones only, screens up to 600px wide)
- js/orders.js   the whole Orders feature (list, detail, tracker, payments, costs, events, advisor rules, dashboard card, CSV export)
- css/orders.css styles

## Small edits to existing files
| File | Change |
|---|---|
| index.html | orders.css and bottom-nav.css links, Orders tab button, `view-orders` section, bottom bar + More sheet markup, `viewport-fit=cover`, orders.js (before app.js) and nav.js (after app.js) |
| css/style.css | `#app` also gets `height: 100dvh` so the bottom bar is not hidden behind the phone browser toolbar |
| js/database.js | DB version 4 -> 5, new `orders` store |
| js/state.js | `AppState.orders`; delivered orders count in `totalSalesAmount` |
| js/categories.js | labels for the 3 system categories orders create |
| js/app.js | load orders per venture, clear them with the other data (also on logout), render on tab open, re-render Timeline on tab open |
| js/ventures.js | deleting a venture deletes its orders |
| js/exports.js | orders included in the JSON backup |
| js/events.js | editing an order-linked event by hand keeps its link |
| js/dashboard.js | Orders card |
| js/advisor.js | order advice rules; FIX: Urgent items used to sort last (`\|\| 3` treated priority 0 as missing) |

## How orders feed the rest of the app
| Order step | Timeline event |
|---|---|
| Registered | support, Market Validation, Ksh 0 |
| Payment / deposit | support, Order Payment, amount |
| Materials / labour / transport | friction, Expense, amount |
| Ready (all units made) | support, Production Complete, Ksh 0 |
| Delivered | support, Sale, Ksh 0 (order value is added to Sales total once) |
| Cancelled / terminated | friction, Order Cancelled, Ksh 0 (+ Order Refund with the refund amount) |
| Postponed | friction, Delay, Ksh 0 |

Net position therefore equals real cash: money received minus money spent.
Editing or deleting an order entry updates or removes its timeline event automatically.

## Phone navigation
On screens up to 600px wide the top menu is replaced by a bottom bar: Timeline, Orders, Dashboard, Advisor and More.
More opens a sheet with every section in two groups:
- Daily work: Timeline, Orders, Inventory, Debts
- Review and manage: Dashboard, Advisor, Reports, Ventures
When you are on a section that is not in the bar (for example Debts), the More button shows that section's icon and name.
The Advisor badge shows on the bar. Wider screens keep the original top menu. app.js is unchanged for this.

## Late entry orders
Orders now have a **📝 Late Entry** button next to **＋ New Order**, like the Timeline.
- Opens the order form for a past day (defaults to yesterday, today is not allowed) with a deposit date field.
- Any order dated before the day it is recorded is flagged "📝 Late entry": dashed card, badge, "Recorded on" in its details, and its Timeline events are marked late too.
- Backfill the rest with the normal buttons, using past dates: materials, daily progress, payments, delivery. Each entry recorded after its own date shows a "📝 Late" tag.
- Editing a late order keeps its flag. The CSV export has a "Late entry" column.
