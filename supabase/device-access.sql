-- Run once in the Supabase SQL editor before deploying the updated function.
alter table public.push_subscriptions
add column read_token uuid not null default gen_random_uuid();
