#!/usr/bin/env python3
"""Policy tests for the rendered k8s overlays (stdlib + PyYAML; needs `kustomize` on PATH).

Run: python3 -m unittest discover -s infra/k8s/tests -v
Checks what kubeconform cannot: our own rules (restricted pods, limits, probes, default-deny,
no public Service types), that overlay patches hit the intended env vars, that the R9 shard
count is consistent everywhere, and that every service gets the env vars its README requires
(rendered env + ConfigMap wm-common + infra/k8s/secrets/template.yaml).
"""
import os
import shutil
import subprocess
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
KUSTOMIZE = os.environ.get("KUSTOMIZE", shutil.which("kustomize") or "kustomize")
WORKLOAD_KINDS = {"Deployment", "StatefulSet", "Rollout", "Job", "CronJob"}


def build(overlay: str) -> list[dict]:
    out = subprocess.run([KUSTOMIZE, "build", str(ROOT / overlay)], check=True, capture_output=True, text=True).stdout
    return [d for d in yaml.safe_load_all(out) if d]


def pod_spec(obj: dict) -> dict:
    if obj["kind"] == "CronJob":
        return obj["spec"]["jobTemplate"]["spec"]["template"]["spec"]
    return obj["spec"]["template"]["spec"]


def env_of(obj: dict, container: str, docs: list[dict] | None = None) -> dict:
    """Container env; configMapKeyRef values are resolved against `docs` when given."""
    for c in pod_spec(obj)["containers"]:
        if c["name"] == container:
            out = {}
            for e in c.get("env", []):
                ref = e.get("valueFrom", {}).get("configMapKeyRef")
                if ref and docs is not None:
                    out[e["name"]] = find(docs, "ConfigMap", ref["name"])["data"][ref["key"]]
                else:
                    out[e["name"]] = e.get("value")
            return out
    raise KeyError(container)


def full_env(docs: list[dict], obj: dict, container: str) -> set[str]:
    """Names visible to the container: env + envFrom ConfigMaps (rendered) + envFrom Secrets (template)."""
    names = set(env_of(obj, container))
    template = yaml.safe_load((ROOT / "secrets" / "template.yaml").read_text())
    for c in pod_spec(obj)["containers"]:
        if c["name"] != container:
            continue
        for src in c.get("envFrom", []):
            if "configMapRef" in src:
                names |= set(find(docs, "ConfigMap", src["configMapRef"]["name"])["data"])
            if "secretRef" in src:
                names |= set(template[src["secretRef"]["name"]]["data"])
    return names


# Env each service needs in k8s (service READMEs + contracts §1.1 / R4 / R5 / R6 / R8 / R9).
REQUIRED_ENV = {
    ("Rollout", "gateway"): {"WM_ENV", "WM_DATABASE_URL", "WM_NATS_URL", "WM_INTERNAL_API_TOKEN", "WM_MEDIA_FETCH_TOKEN",
                             "WM_API_KEY_PEPPER", "WM_AI_BRAIN_URL", "WM_STREAM_GATEWAY_URL", "WM_STREAM_GATEWAY_REPLICAS", "WM_RATE_LIMIT_BACKEND", "WM_RATE_LIMIT_KV_BUCKET",
                             "WM_SUPABASE_URL", "WM_SUPABASE_SERVICE_ROLE_KEY", "WM_SUPABASE_JWT_SECRET",
                             "WM_EVIDENCE_SIGNING_KEY", "WM_WHATSAPP_APP_SECRET", "WM_WHATSAPP_VERIFY_TOKEN", "WM_WHATSAPP_TOKEN"},
    ("Deployment", "notifier"): {"WM_ENV", "WM_DATABASE_URL", "WM_NATS_URL", "WM_INTERNAL_API_TOKEN", "WM_OPS_ONCALL_PHONES",
                                 "WM_JOB_LEASE_TTL", "WM_APNS_KEY_P8", "WM_APNS_KEY_ID", "WM_APNS_TEAM_ID", "WM_APNS_TOPIC",
                                 "WM_APNS_ENV", "WM_VAPID_PRIVATE_KEY", "WM_VAPID_PUBLIC_KEY", "WM_VAPID_SUBJECT", "WM_WHATSAPP_PHONE_NUMBER_ID", "WM_WHATSAPP_TOKEN", "WM_SUPABASE_URL",
                                 "WM_SUPABASE_SERVICE_ROLE_KEY"},
    ("StatefulSet", "stream-gateway"): {"WM_ENVIRONMENT", "WM_DATABASE_URL", "WM_NATS_URL", "WM_INTERNAL_API_TOKEN",
                                        "WM_WORKER_INDEX", "WM_WORKER_COUNT", "WM_STREAM_GATEWAY_SHARDS", "WM_DATA_DIR",
                                        "WM_SUPABASE_URL", "WM_SUPABASE_SERVICE_ROLE_KEY"},
    ("StatefulSet", "vision-worker"): {"WM_ENV", "WM_NATS_URL", "WM_INTERNAL_API_TOKEN", "WM_FACE_TEMPLATE_KEYS",
                                       "WM_STREAM_GATEWAY_URL", "WM_STREAM_GATEWAY_SHARDS", "WM_STREAM_GATEWAY_HEADLESS",
                                       "WM_AI_BRAIN_URL", "WM_SUPABASE_URL", "WM_SUPABASE_SERVICE_ROLE_KEY", "WM_WORKER_COUNT"},
    ("Rollout", "ai-brain"): {"WM_ENV", "WM_HTTP_PORT", "WM_DATABASE_URL", "WM_NATS_URL", "WM_INTERNAL_API_TOKEN",
                              "WM_ADMIN_API_TOKEN", "WM_JWT_SECRET", "WM_MEDIA_FETCH_TOKEN", "WM_API_KEY_PEPPER",
                              "WM_GATEWAY_URL", "WM_SUPABASE_URL", "WM_SUPABASE_SERVICE_ROLE_KEY",
                              "WM_RATE_LIMIT_BACKEND", "WM_RATE_LIMIT_KV_BUCKET"},
    ("Deployment", "web"): {"WM_GATEWAY_URL", "NEXT_PUBLIC_WM_VAPID_PUBLIC_KEY"},
}
# Names that no service reads (renamed in v1.1); must not come back.
FORBIDDEN_ENV = {"WM_INTERNAL_TOKEN", "WM_WHATSAPP_ACCESS_TOKEN", "WM_CREDENTIALS_KEY", "WM_SEGMENT_DIR", "WM_DEVICE",
                 "WM_MODEL_DIR", "WM_HTTP_ADDR@ai-brain", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"}


def find(docs: list[dict], kind: str, name: str) -> dict:
    for d in docs:
        if d["kind"] == kind and d["metadata"]["name"] == name:
            return d
    raise KeyError(f"{kind}/{name}")


@unittest.skipUnless(shutil.which(KUSTOMIZE) or Path(KUSTOMIZE).exists(), "kustomize not installed")
class ManifestPolicy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rendered = {o: build(o) for o in ("base", "overlays/staging", "overlays/prod")}

    def test_every_workload_is_restricted_and_bounded(self):
        for overlay, docs in self.rendered.items():
            for d in docs:
                if d["kind"] not in WORKLOAD_KINDS:
                    continue
                spec = pod_spec(d)
                name = f'{overlay}:{d["kind"]}/{d["metadata"]["name"]}'
                self.assertTrue(spec.get("securityContext", {}).get("runAsNonRoot"), f"{name} runAsNonRoot")
                self.assertEqual(spec["securityContext"].get("seccompProfile", {}).get("type"), "RuntimeDefault", name)
                self.assertFalse(spec.get("automountServiceAccountToken", True), f"{name} mounts SA token")
                for c in spec.get("initContainers", []) + spec["containers"]:
                    sc = c.get("securityContext", {})
                    self.assertIs(sc.get("allowPrivilegeEscalation"), False, f"{name}/{c['name']} privilege escalation")
                    self.assertEqual(sc.get("capabilities", {}).get("drop"), ["ALL"], f"{name}/{c['name']} caps")
                for c in spec["containers"]:
                    lim = c.get("resources", {}).get("limits", {})
                    self.assertIn("memory", lim, f"{name}/{c['name']} memory limit")

    def test_long_running_workloads_have_probes(self):
        for d in self.rendered["overlays/prod"]:
            if d["kind"] not in {"Deployment", "StatefulSet", "Rollout"}:
                continue
            c = pod_spec(d)["containers"][0]
            self.assertIn("livenessProbe", c, d["metadata"]["name"])
            self.assertIn("readinessProbe", c, d["metadata"]["name"])

    def test_no_public_service_types(self):
        for docs in self.rendered.values():
            for d in docs:
                if d["kind"] == "Service":
                    self.assertNotIn(d["spec"].get("type", "ClusterIP"), ("LoadBalancer", "NodePort"), d["metadata"]["name"])

    def test_default_deny_in_every_watchman_namespace(self):
        docs = self.rendered["overlays/prod"]
        namespaces = {d["metadata"]["name"] for d in docs if d["kind"] == "Namespace"}
        denies = {d["metadata"]["namespace"] for d in docs
                  if d["kind"] == "NetworkPolicy" and d["metadata"]["name"] == "default-deny-all"
                  and d["spec"]["podSelector"] == {} and set(d["spec"]["policyTypes"]) == {"Ingress", "Egress"}}
        self.assertEqual(namespaces, denies)

    def test_namespaces_enforce_restricted_pss(self):
        for d in self.rendered["overlays/prod"]:
            if d["kind"] == "Namespace":
                self.assertEqual(d["metadata"]["labels"]["pod-security.kubernetes.io/enforce"], "restricted")

    def test_shard_count_matches_replicas(self):
        for overlay, docs in self.rendered.items():
            for name in ("vision-worker", "stream-gateway"):
                sts = find(docs, "StatefulSet", name)
                env = env_of(sts, name, docs)
                self.assertEqual(int(env["WM_WORKER_COUNT"]), sts["spec"]["replicas"], f"{overlay} {name}")

    def test_R9_stream_gateway_shards_consistent(self):
        for overlay, docs in self.rendered.items():
            sg = find(docs, "StatefulSet", "stream-gateway")["spec"]["replicas"]
            cm = find(docs, "ConfigMap", "wm-common")["data"]
            self.assertEqual(int(cm["WM_STREAM_GATEWAY_SHARDS"]), sg, overlay)
            self.assertEqual(int(cm["WM_STREAM_GATEWAY_REPLICAS"]), sg, overlay)
            boot = env_of(find(docs, "Job", "nats-bootstrap"), "bootstrap", docs)
            self.assertEqual(int(boot["WM_STREAM_GATEWAY_SHARDS"]), sg, overlay)

    def test_notifier_lease_ttl_matches_kv_bucket(self):
        for overlay, docs in self.rendered.items():
            boot = env_of(find(docs, "Job", "nats-bootstrap"), "bootstrap", docs)
            ttl = env_of(find(docs, "Deployment", "notifier"), "notifier")["WM_JOB_LEASE_TTL"]
            self.assertEqual(f'{boot["WM_NOTIFIER_LEASE_TTL_S"]}s', ttl, overlay)

    def test_every_service_gets_required_env(self):
        for overlay, docs in self.rendered.items():
            for (kind, name), need in REQUIRED_ENV.items():
                have = full_env(docs, find(docs, kind, name), name)
                self.assertFalse(need - have, f"{overlay} {kind}/{name} missing {sorted(need - have)}")
                bad = {f.split("@")[0] for f in FORBIDDEN_ENV if f.split("@")[0] in have and ("@" not in f or f.endswith("@" + name))}
                self.assertFalse(bad, f"{overlay} {kind}/{name} has unused/legacy env {sorted(bad)}")

    def test_internal_token_shared_with_alertmanager(self):
        template = yaml.safe_load((ROOT / "secrets" / "template.yaml").read_text())
        self.assertIn("token", template["alertmanager-wm-internal-token"]["data"])
        self.assertIn("NATS_OPS_PASSWORD", template["nats-users"]["data"])

    def test_overlay_patches_hit_intended_env(self):
        staging, prod = self.rendered["overlays/staging"], self.rendered["overlays/prod"]
        self.assertEqual(env_of(find(staging, "StatefulSet", "vision-worker"), "vision-worker")["WM_ONNX_PROVIDERS"], "CPUExecutionProvider")
        self.assertTrue(env_of(find(prod, "StatefulSet", "vision-worker"), "vision-worker")["WM_ONNX_PROVIDERS"].startswith("Tensorrt"))
        self.assertEqual(env_of(find(prod, "StatefulSet", "vision-worker"), "vision-worker")["WM_WORKER_COUNT"], "2")
        self.assertEqual(env_of(find(staging, "Job", "nats-bootstrap"), "bootstrap")["WM_NATS_REPLICAS"], "1")
        self.assertEqual(env_of(find(prod, "Job", "nats-bootstrap"), "bootstrap")["WM_NATS_REPLICAS"], "3")
        self.assertEqual(env_of(find(staging, "Deployment", "notifier"), "notifier")["WM_APNS_ENV"], "sandbox")
        self.assertEqual(env_of(find(prod, "Deployment", "notifier"), "notifier")["WM_APNS_ENV"], "production")
        self.assertEqual(find(prod, "ConfigMap", "wm-common")["data"]["WM_ENV"], "prod")
        self.assertEqual(find(staging, "ConfigMap", "wm-common")["data"]["WM_ENV"], "staging")

    def test_gpu_only_in_prod_vision_worker(self):
        prod_vw = pod_spec(find(self.rendered["overlays/prod"], "StatefulSet", "vision-worker"))
        self.assertEqual(prod_vw["containers"][0]["resources"]["limits"]["nvidia.com/gpu"], 1)
        stg_vw = pod_spec(find(self.rendered["overlays/staging"], "StatefulSet", "vision-worker"))
        self.assertNotIn("nvidia.com/gpu", stg_vw["containers"][0]["resources"]["limits"])

    def test_canaries_have_analysis(self):
        for name in ("gateway", "ai-brain"):
            r = find(self.rendered["overlays/prod"], "Rollout", name)
            names = {t["templateName"] for t in r["spec"]["strategy"]["canary"]["analysis"]["templates"]}
            self.assertEqual(names, {"wm-error-rate", "wm-latency-p95"})


if __name__ == "__main__":
    unittest.main()
