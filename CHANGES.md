# Venture Flow update: Orders (order + order items, ledger, Gantt) and phone navigation

Copy these files into your repo, keeping the same folders, then:

    git add .
    git commit -m "Orders: items, order timeline ledger, Gantt, bottom nav"
    git push

The first load upgrades the local database to version 6 (adds `orders` and `orderItems`).
Existing data is untouched. Orders saved by the earlier version (items inside the order) are migrated automatically on first load.

## New files
| File | Purpose |
|---|---|
| js/orders.js | Order + order item logic, production costs, order timeline (ledger) engine, timeline sync, forms and detail screens, advisor rules |
| js/orders-views.js | Orders tab: Cards, Tables (orders / items / payments), Gantt chart, Ledger (order timeline), CSV/PNG/SVG exports |
| js/nav.js, css/bottom-nav.css | Phone bottom navigation + grouped More sheet |
| css/orders.css | Styles for all of the above |

## The two objects
**Order** (the agreement between the workshop and the client): client, phone, delivery address, order date, due date, discount, agreement notes, payments, delivery, status (active, postponed, delivered, cancelled, terminated), costs shared by the whole order.

**Order item** (stored in its own table `orderItems`, linked by `orderId`): name, description, quantity, price each, measurements (length, width, height, unit, note), planned start/finish, materials (quantity, unit, unit cost, supplier), labour and other costs, daily progress, aggregate production cost, cost per unit, profit and margin.
Item details can be entered when the order is registered (name, quantity, price, description, measurements) and edited or added at any time afterwards (tap an item; "＋ Add item" on the order screen).

## Order timeline (the books) : Orders tab > Ledger
One row per event, oldest first (or newest first). Columns: Date, Order, Client, Event, Item, Qty, Each, Amount, Client account, Contractor account, Production cost, Order status.
- **Contractor account** starts at the order value and falls with every payment until it reaches 0 on completion (it rises again only if an item is added later).
- **Client account** rises with every payment until it equals the full order value.
- **Production cost** is the running total of materials, labour, transport and other spending on the order.
- An order starts **Open** and ends **Closed · Completed** (delivered and paid in full: both accounts settle), **Closed · Cancelled** or **Closed · Terminated** (the unpaid balance is written off, a refund reduces the client account).
- Events recorded: order opened, items added, payments, material purchases, labour/transport/other costs, daily progress, ready, delivered, postponed, resumed, reopened, cancelled/terminated, refund, completed.
- Search (client, order no., item, event), filter by client, by specific order, by event type (money, costs, progress, status) and by date range. Search matches the start of words, so "alan" finds Alan but not "balance".
- The same timeline is shown inside each order screen, and exported with "Export order timeline (CSV)".

## Production cost
- Each item has its own materials table and labour/other costs, and shows its aggregate production cost, cost per unit and margin.
- The order screen shows a Production cost table (per item, plus costs shared by the whole order).
- "＋ Materials" and "＋ Labour / cost" on the order screen feed costs as the work goes on; each cost can be for a specific item or the whole order.
- Every cost also appears as an expense on the main Timeline, so Net Position stays real cash.

## Tables and Gantt (Orders tab)
- Tables: Orders, Order items, Payments (every payment and refund between you and clients). Tap a row to open it. Each table exports to CSV.
- Gantt chart: each order as a bar from order date to due date (overdue in red, waiting-for-payment hatched), with item rows underneath showing planned window and progress. Markers for first payment, delivery, paid in full, cancellation. Range (all/60/30 days), zoom, items on/off. Download as PNG, SVG, or CSV data.

## Edits to existing files
| File | Change |
|---|---|
| index.html | orders.css and bottom-nav.css links; Orders tab button and `view-orders`; bottom bar + More sheet; `viewport-fit=cover`; scripts orders.js, orders-views.js (before app.js) and nav.js (after) |
| css/style.css | `#app` also gets `height: 100dvh` (bottom bar visible on phones) |
| js/database.js | version 6; `orders` and `orderItems` stores |
| js/state.js | `AppState.orders`, `AppState.orderItems`; delivered orders count in `totalSalesAmount` |
| js/categories.js | labels for the 3 categories orders create |
| js/app.js | load/clear orders and items per venture (also on logout); render Orders and Timeline when their tab opens |
| js/ventures.js | deleting a venture deletes its orders and items |
| js/exports.js | orders and orderItems included in the JSON backup |
| js/events.js | editing an order-linked timeline event by hand keeps its link |
| js/dashboard.js | Orders card |
| js/advisor.js | order advice rules; FIX: Urgent items used to sort last (`\|\| 3` treated priority 0 as missing) |

## How orders feed the main Timeline
| Order event | Timeline event |
|---|---|
| Registered | support, Market Validation, Ksh 0 |
| Payment / deposit | support, Order Payment, amount |
| Material / labour / transport / other cost | friction, Expense, amount |
| Ready | support, Production Complete, Ksh 0 |
| Delivered | support, Sale, Ksh 0 (order value added to Sales total once) |
| Cancelled / terminated | friction, Order Cancelled, Ksh 0 (+ Order Refund with the refund amount) |
| Postponed | friction, Delay, Ksh 0 |
Editing or deleting an entry updates or removes its timeline event.

## Notes
- Payments, costs and progress cannot be dated before the order date. Items added later carry the date you give them.
- Deleting an item removes its history from the ledger (cancel or terminate the order instead if you need to keep a record).
- Migration of orders from the earlier version: with several items, the old progress log is assigned to the first item and old costs stay shared; with one item everything moves into that item.
- Phone navigation: screens up to 600px wide get a bottom bar (Timeline, Orders, Dashboard, Advisor, More). More opens a sheet with all sections in two groups (Daily work; Review and manage). Wider screens keep the top menu.
