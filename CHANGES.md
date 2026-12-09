# Venture Flow: Orders update

Copy these files into your repo, keeping the same folders, then commit and push:

    git add .
    git commit -m "Add orders"
    git push

Browsers keep the old files cached. If you ever add the service worker, bump CACHE_NAME.
The first load after the update upgrades the local database to version 5 (adds the `orders` store). Existing data is untouched.

## New files
- js/orders.js   the whole Orders feature (list, detail, tracker, payments, costs, events, advisor rules, dashboard card, CSV export)
- css/orders.css styles

## Small edits to existing files
| File | Change |
|---|---|
| index.html | orders.css link, Orders tab button, `view-orders` section, orders.js script (before app.js) |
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
