# Pending contract changes (apply at integration)

## From database
- Gateway upserts events ON CONFLICT (id, started_at); clamp started_at to [received_at-30d, +5min] (no default partition).
- alerts.dedupe_key unique per tenant; include cooldown bucket.
- stream-gateway reads credentials only via wm.get_camera_credentials().
- Gateway drains storage_purge_queue via Storage API.
- Clients select explicit columns on tables with hidden columns.
- verification_status adds value `unverified` (A01).

## From stream-gateway
1. Move wm.cmd.config.changed and wm.cmd.emergency to a fan-out stream WM_CTRL (WM_CMD is work-queue).
2. Clip request subject becomes wm.cmd.clip.request.<tenant_id>.<camera_id> (sharding).
3. Extra fields: clip.ready {quality_served, coverage_ratio, requested_from, requested_to, created_at}; health.camera {pts_drift_ms, degrade_level}.
4. Gateway persists pts_drift_ms → recorders.clock_offset_ms (V07).
5. Reload kinds: camera, subscription, flags; site/recorder edits published as kind=camera.
