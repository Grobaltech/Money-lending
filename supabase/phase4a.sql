-- Run this FIRST, on its own (new enum values must be committed before use).
alter type app_role add value if not exists 'director';
alter type app_role add value if not exists 'manager';
alter type app_role add value if not exists 'loans_officer';
alter type app_role add value if not exists 'cashier';
alter type app_role add value if not exists 'secretary';
alter type loan_status add value if not exists 'inspecting';
alter type loan_status add value if not exists 'inspected';
