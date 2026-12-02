-- =============================================================================
-- WatchMAN 0016 — contract v1.1 (R3 / R6) enum extensions.
-- Kept in its own migration: a value added by ALTER TYPE ... ADD VALUE cannot
-- be used in the same transaction, and every migration runs in one transaction.
-- Forward-only, idempotent (IF NOT EXISTS).
-- =============================================================================

-- R3 / R6: alert.delivery.status adds suppressed (quiet hours, mute, maintenance,
-- storm collapse) and opted_out (recipient opted out of the channel, e.g. WhatsApp STOP).
alter type public.delivery_status add value if not exists 'suppressed';
alter type public.delivery_status add value if not exists 'opted_out';

-- R3 / R6: alert.ack.action adds resolve. Auto-resolve (e.g. site back online)
-- is recorded as action = 'resolve' with via = 'system' and user_id null.
alter type public.ack_action add value if not exists 'resolve';
alter type public.ack_via    add value if not exists 'system';
