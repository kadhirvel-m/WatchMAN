# GPU node failure / GPU errors / OOM

**Covers:** A07 (GPU OOM, worker crash), driver/XID failures, thermal issues, capacity saturation.
**Severity:** SEV1 if no inference capacity (no detections → no alerts except offline/tamper), SEV2 degraded.
**Detect:** `GPUNodeMissing`, `GPUXidError`, `GPUMemoryNearlyFull`, `GPUTemperatureHigh`,
`GPUSaturated`, `WatchmanCrashLooping` (vision-worker).

## Stabilise
1. `k -n watchman get pods -l app.kubernetes.io/name=vision-worker -o wide`; `k describe pod` for
   `OOMKilled`, `UnexpectedAdmissionError`, `nvidia.com/gpu` not allocatable.
2. On the node: `nvidia-smi` (XID errors, ECC, temperature, processes). Common XIDs: 13/31 app
   fault (restart pod), 48/63/64 ECC/memory (drain node), 79 fell off the bus (reboot node).
3. Worker OOM: the supervisor restarts it; repeated OOM → lower `WM_MAX_BATCH_SIZE` via config
   change, or reduce cameras per shard (scale shards if a second GPU/time-slice is available).

## Recover
- **Pod-level**: `k -n watchman delete pod vision-worker-<n>` (StatefulSet recreates; shard keeps its index).
- **Driver hang / XID 79**: cordon + reboot: `k cordon <node>; k drain <node> --ignore-daemonsets --delete-emptydir-data`;
  reboot; verify `nvidia-smi`; uncordon.
- **Hardware dead / long repair**: enable cloud overflow:
  1. `terraform -chdir=infra/terraform/gcp apply -var 'gpu_overflow={enabled=true,size=1,...}'`
  2. Set instance metadata (`wg-private-key`, `wg-address`, `wg-hub-public-key`, `k3s-token`) for the new VM;
     it joins k3s with taint `watchman.io/cloud=true:NoSchedule`.
  3. Patch vision-worker to tolerate the taint (prod overlay patch `cloud-overflow` toleration) and keep replicas = shards.
  4. Bandwidth: cloud workers pull frames from stream-gateway over WireGuard (~0.6 Mbps per camera); check office upload headroom.
- **Thermal**: check room AC; reduce load (pause analysis for low-priority tenants) until fixed.

## Verify
Frames processed per shard back to baseline (GPU dashboard), events flowing, no unassigned cameras
(`wm_vw_cameras_assigned` summed over shards equals `wm:analysed_cameras:count`).

## Follow up
Capacity plan ([operations.md](../enterprise/operations.md) §capacity): if GPU > 70% average, order hardware.
