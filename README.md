# Nexali

Nexali is a personal-finance app for keeping track of where your money goes. Log your spending, set budgets that reset on your schedule, see reports on your habits, and split shared bills with friends without the awkward math.

## Features

- **Dashboard**: income, expenses and budget progress at a glance
- **Transactions**: add, search and filter your spending, export to CSV, or scan a receipt to fill it in
- **Budgets and categories**: your own categories and budgets on a reset cycle that fits you
- **Reports**: where your money goes by category, and how this period compares to the last
- **Split expenses**: split a bill with friends item by item, including tax and tip, and see who owes what
- **Friends and notifications**: add friends, and get alerts for budgets, friend requests and splits
- **Profile and settings**: avatar, timezone, currency and display preferences
- **Aura** (coming soon): an AI assistant that answers questions about your own finances, read-only

## Privacy and security

Nexali handles personal financial data. Every account's data is isolated at the database level, receipt images are processed and not stored, and deleting your account requires your password and removes your data. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Built with

React, TypeScript, Vite, Tailwind CSS and Supabase.

## Running locally

```bash
npm ci
cp .env.example .env    # add your Supabase URL and anon key
npm run dev             # http://localhost:5173
```

Nexali runs on the web and as iOS and Android apps from the same codebase.

For full setup, testing, database and deployment instructions, see the [development guide](docs/DEVELOPMENT.md); for the phone apps, see [MOBILE.md](docs/MOBILE.md).
