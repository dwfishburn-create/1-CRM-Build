-- CRM - Dan Fishburn — migration 051
-- CBRE voucher tracking on commission payments (12/14/2026). Part 1 of the
-- voucher build designed 12/9/2026 (Decisions Log, "CBRE Voucher & Invoice
-- process"; SOP /1-SOPs & Templates/CBRE_Voucher_and_Invoice_-_SOP.md).
--
-- Until now voucher state lived in commission_payments.notes as a
-- "VOUCHER: status …; submitted …; FinOps received …; Deal IQ …; Pursuit …"
-- line. These columns make it queryable so the Pipeline, the deal page and
-- (Part 3) the morning sweep can read and advance it.
--
-- voucher_status — null means no voucher yet. Order:
--   submitted            voucher submitted in Deal IQ
--   finops_confirmed     FinOps has it (finops_received_at starts the
--                        48-business-hour invoice clock)
--   deal_report_approved lead producer approved the deal report
--   invoiced             CBRE invoice issued (invoiced_date holds the date)
--   paid                 commission received (received_date holds the date)
-- Each installment is its own commission_payments row and its own voucher.
--
-- Also backfills the first real case, RCA Telecom (CL-3606 S 61st Ave Cir,
-- Payment 1), from its notes. Notes are left as they are (history).
--
-- No PL/pgSQL. Run, then: notify pgrst, 'reload schema';

begin;

alter table commission_payments
  add column if not exists voucher_status text,
  add column if not exists voucher_submitted_at timestamptz,
  add column if not exists finops_received_at timestamptz,
  add column if not exists deal_iq_id text,
  add column if not exists pursuit_id text;

alter table commission_payments drop constraint if exists commission_payments_voucher_status_check;
alter table commission_payments add constraint commission_payments_voucher_status_check
  check (voucher_status is null or voucher_status in
    ('submitted', 'finops_confirmed', 'deal_report_approved', 'invoiced', 'paid'));

-- Open vouchers (anything short of paid) — what the Part 3 sweep scans.
create index if not exists idx_commission_payments_voucher_open
  on commission_payments(finops_received_at)
  where voucher_status is not null and voucher_status <> 'paid';

-- RCA Telecom / DWBH LLC — submitted 12/2/2026, FinOps confirmed 12/9/2026
-- 9:41 AM CT (Sandy Emery), invoiced 12/10/2026 (invoiced_date already set).
update commission_payments set
  voucher_status       = coalesce(voucher_status, 'invoiced'),
  voucher_submitted_at = coalesce(voucher_submitted_at, '2026-12-02 12:00:00-06'),
  finops_received_at   = coalesce(finops_received_at, '2026-12-09 09:41:00-06'),
  deal_iq_id           = coalesce(deal_iq_id, '3GB6TZD2QEF5DOB'),
  pursuit_id           = coalesce(pursuit_id, 'SF-0002473072'),
  updated_at           = now()
where id = 'c0b9ab61-65b3-42bf-9f81-b2d8ac08c89b';

commit;
