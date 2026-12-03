"""WhatsApp controls (BL-04): alert buttons and chat commands for arm/disarm, late closing, holiday
mode, snooze, mute and talk-down. Intent parsing is deterministic (en / ta / Tanglish); the actions
themselves are executed by the gateway (``POST /internal/v1/actions``), which re-checks permissions,
writes the audit row and publishes config/emergency changes."""
