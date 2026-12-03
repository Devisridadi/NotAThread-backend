# When a customer asks about their information

The privacy policy on the website promises the following. Answer only requests sent from the email address
of the account (or after you are sure who is asking). A customer you added from WhatsApp or another direct
sale may have no email: answer on the mobile number you have for them.

| Request | What to do |
|---|---|
| A copy of their information | Admin, Customers: their profile and addresses; their orders, requests and reviews from the same screen's links or the lists. Send it to the account's email address |
| Correct something | They can change profile and addresses themselves. Past orders keep the address they were sent to |
| Close the account | First finish open orders, requests and refunds, and hide their approved reviews (Admin, Reviews). Then run the command below |

```powershell
cd backend
npm run customer:close -- --email name@example.com --reason "Asked by email on 3 December"            # shows what would happen
npm run customer:close -- --email name@example.com --reason "Asked by email on 3 December" --confirm  # does it
```

For a customer with no email, use `--mobile 9876543210` instead of `--email`.

It removes the name, email, mobile, sign-in, addresses, cart, wishlist and notifications, and records the
action in the audit log. Orders, payments, refunds and receipts stay (8 years). It cannot be undone. It
needs `DATABASE_MIGRATION_URL` (the owner role).

## What is removed by itself

The worker removes contact messages 2 years after they arrive, and the reference photos of closed requests
2 years after they were closed (`data.retention`, nightly).

## What you must do by hand

- Order records older than 8 years: nothing removes them yet. Revisit before 2034.
- Your own off-site backup copies: delete them after 12 months.
