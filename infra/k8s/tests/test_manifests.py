#!/usr/bin/env python3
"""Policy tests for the rendered k8s overlays (stdlib + PyYAML; needs `kustomize` on PATH).

Run: python3 -m unittest discover -s infra/k8s/tests -v
Checks what kubeconform cannot: our own rules (restricted pods, limits, probes, default-deny,
no public Service types) and that index-based overlay patches hit the intended env vars.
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


def env_of(obj: dict, container: str) -> dict:
    for c in pod_spec(obj)["containers"]:
        if c["name"] == container:
            return {e["name"]: e.get("value") for e in c.get("env", [])}
    raise KeyError(container)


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
                env = env_of(sts, name)
                self.assertEqual(int(env["WM_WORKER_COUNT"]), sts["spec"]["replicas"], f"{overlay} {name}")

    def test_overlay_patches_hit_intended_env(self):
        staging, prod = self.rendered["overlays/staging"], self.rendered["overlays/prod"]
        self.assertEqual(env_of(find(staging, "StatefulSet", "vision-worker"), "vision-worker")["WM_DEVICE"], "cpu")
        self.assertEqual(env_of(find(prod, "StatefulSet", "vision-worker"), "vision-worker")["WM_DEVICE"], "cuda")
        self.assertEqual(env_of(find(staging, "Job", "nats-bootstrap"), "bootstrap")["WM_NATS_REPLICAS"], "1")
        self.assertEqual(env_of(find(prod, "Job", "nats-bootstrap"), "bootstrap")["WM_NATS_REPLICAS"], "3")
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
