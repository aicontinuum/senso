-- Readings policy: one lookup per query, not one per row.
--
-- The customer's readings policy was `customer_can_view_sensor(sensor_id)`,
-- a function called for every reading the query touched. The dashboard's
-- "latest reading per sensor" query sorted a customer's whole history to take
-- the newest 35, so after two months of Kamachi it called the function 31,000
-- times, took nine seconds, and was cancelled by the eight-second statement
-- timeout. The page swallowed the error and showed every sensor offline with
-- no temperature, while the sensor page (one sensor, ten rows) was fine.
--
-- The same rule written as a set membership lets Postgres compute the set of
-- visible sensors once and hash it: 198 ms for the same query, measured as the
-- customer. The meaning is unchanged: a reading is visible iff its sensor's
-- gateway belongs to a customer the login can view (its own account, or a
-- member of its group), which is exactly what the function checked.
--
-- The dashboard also stops asking that question of `readings` at all and
-- reads the per-sensor snapshot instead (apps/customer/lib/dashboard/load.ts);
-- this policy is for every other place a customer reads readings, reports
-- most of all, so none of them hits the same wall as the table grows.

-- ── Block 1 ── the policy ───────────────────────────────────────────────────

drop policy if exists readings_select_own on readings;
create policy readings_select_own on readings
  for select to authenticated
  using (
    sensor_id in (
      select s.id
        from sensors s
        join gateways g on g.id = s.gateway_id
       where customer_can_view(g.customer_id)
    )
  );

-- Verify: expect one row, cmd SELECT, roles {authenticated}, qual mentioning
-- customer_can_view(g.customer_id).
select policyname, cmd, roles, qual from pg_policies where tablename = 'readings';
