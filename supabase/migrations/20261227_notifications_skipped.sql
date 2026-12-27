-- The sender used to count an alert as sent when the customer had no
-- recipients, and wrote nothing down. It now records the skip in the
-- ledger, so a customer nobody is emailing about a breach can be found.
-- Applied live 2026-12-27.

alter table alert_notifications
  drop constraint if exists alert_notifications_status_check,
  add constraint alert_notifications_status_check
    check (status in ('sent', 'failed', 'skipped'));
