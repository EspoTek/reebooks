# /// script
# requires-python = ">=3.11"
# dependencies = ["openpyxl"]
# ///
"""Writes xero-ledger-sample.xlsx: an invented ledger in the layout of Xero's "Account Transactions" report.

The layout (title rows, header, a section per account with opening, closing and total rows, the cell types) is copied
from the accountant's real 2025-26 report; the organisation, people and amounts are made up. It goes with
xero-chart-sample.csv. Run it again with `uv run server/test/fixtures/make-ledger-fixture.py` after changing it.
"""
from datetime import datetime
from pathlib import Path

import openpyxl

D = lambda day: datetime(2026, 7, day)

# One bank transaction: (day, source, contact, detail, reference, bank, signed amount, account, gst)
TRANSACTIONS = [
    (1, "Receive Money", "Square", "Card sales", "MIS", "Cash at Bank", 246.00, "Sales", 22.36),
    (1, "Spend Money", "Sam Example", "Used consoles", "NPP", "Cash at Bank", -370.00, "Purchases", 33.64),
    (2, "Spend Money", "Sam Example", "", "Pay", "Cash at Bank", -2204.00, "Salaries & Wages", 0),
    (2, "Spend Money", "Couriers", "Parcels", "", "Cash at Bank", -651.89, "Postage", 59.26),
    (3, "Receive Money", "Couriers", "Refund", "", "Cash at Bank", 9.81, "Postage", 0.89),
    # Two lines that look the same from the bank's side and were coded to different accounts.
    (4, "Spend Money", "Sam Example", "Used consoles", "", "Cash at Bank", -150.00, "Purchases", 13.64),
    (4, "Spend Money", "Sam Example", "", "", "Cash at Bank", -150.00, "Salaries & Wages", 0),
    (5, "Spend Money", "Alex Example", "", "Private Drawings", "Cash at Bank", -2500.00, "Drawings - Alex Example", 0),
    (6, "Receive Money", "One-off Customer", "Console sale", "5AB12345CD678901E", "Paypal", 110.00, "Sales", 10.00),
    (6, "Spend Money", "Paypal", "Fees", "", "Paypal", -3.16, "Bank Charges", 0),
]
# (day, from bank, to bank, reference, amount)
TRANSFERS = [(7, "Paypal", "Cash at Bank", "5AB99999CD000001E", 100.00)]
# (day, description, account, debit, credit): not a bank transaction, so reebooks leaves it out
JOURNALS = [(1, "To rollover partners balances of prior year.", "Drawings - Alex Example", 0, 500.00)]
OPENING = {"Cash at Bank": 6162.92, "Paypal": 20.00}

sections: dict[str, list[tuple]] = {}
def add(account, day, source, description, reference, debit, credit, gross, gst):
    sections.setdefault(account, []).append((D(day), source, description, reference or None, debit, credit, 0, gross, gst))

for day, source, contact, detail, ref, bank, amount, account, gst in TRANSACTIONS:
    net = round(abs(amount) - gst, 2)
    add(bank, day, source, contact, ref, max(amount, 0), max(-amount, 0), amount, 0)
    coded = f"{contact} - {detail}" if detail else contact
    # Money out is a debit to the account it was spent on; money in is a credit.
    add(account, day, source, coded, ref, net if amount < 0 else 0, net if amount > 0 else 0, abs(amount), gst)
    if gst:
        add("Provision for GST", day, source, contact, ref, gst if amount < 0 else 0, gst if amount > 0 else 0, gst if amount > 0 else -gst, 0)
for day, src, dst, ref, amount in TRANSFERS:
    text = f"Bank Transfer from {src} to {dst}"
    add(src, day, "Bank Transfer", text, ref, 0, amount, -amount, 0)
    add(dst, day, "Bank Transfer", text, ref, amount, 0, amount, 0)
for day, text, account, debit, credit in JOURNALS:
    add(account, day, "Manual Journal", text, None, debit, credit, credit - debit, 0)

wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Account Transactions"
blank = [None] * 9
ws.append(["Account Transactions"] + [None] * 8)
ws.append(["Example Trading Partnership"] + [None] * 8)
ws.append(["For the period 1 July 2026 to 31 July 2026"] + [None] * 8)
ws.append(blank)
ws.append(["Date", "Source", "Description", "Reference", "Debit", "Credit", "Running Balance", "Gross", "GST"])
ws.append(blank)
for name in sorted(sections):
    lines = sorted(sections[name], key=lambda r: r[0])
    ws.append([name] + [None] * 8)
    if name in OPENING:
        moved = round(sum(r[4] - r[5] for r in lines), 2)
        ws.append(["Opening Balance", None, None, None, OPENING[name], 0, 0, 0, 0])
    for r in lines:
        ws.append(list(r))
    if name in OPENING:
        closing = round(OPENING[name] + moved, 2)
        ws.append(["Closing Balance", None, None, None, max(closing, 0), max(-closing, 0), 0, 0, 0])
    ws.append([f"Total {name}", None, None, None, 0, 0, 0, 0, 0])
    ws.append(blank)
ws.append(["Total", None, None, None, 0, 0, 0, 0, 0])

out = Path(__file__).with_name("xero-ledger-sample.xlsx")
wb.save(out)
print(f"wrote {out.name}: {ws.max_row} rows, {len(sections)} accounts")
