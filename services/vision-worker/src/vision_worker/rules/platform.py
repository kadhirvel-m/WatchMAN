"""Platform pack: camera health / tamper (V05). Applies to every site."""

from __future__ import annotations

from typing import Any

from pydantic import Field

from vision_worker.domain import Candidate, FrameObservation, Severity
from vision_worker.rules.base import CameraContext, Rule, register

STORM_RULE_ID = "platform.health.alert_storm"


@register
class CameraTamper(Rule):
    """Fires once per tamper episode once the analyzer has reported tampering for ``persist_s``.

    The episode re-arms after the view has been healthy for ``clear_s`` so a flapping signal
    (e.g. someone waving a cloth) does not produce a series of alerts.
    """

    rule_id = "platform.health.camera_tamper"
    pack = "platform.health"
    default_severity = Severity.HIGH
    default_cooldown_s = 1800.0
    always_verify = False  # a black / blurred frame cannot be meaningfully VLM-verified

    class Params(Rule.Params):
        persist_s: float = Field(10.0, ge=0)
        clear_s: float = Field(30.0, ge=0)

    def __init__(self, cfg: Any, ctx: CameraContext) -> None:
        super().__init__(cfg, ctx)
        self._bad_since: float | None = None
        self._ok_since: float | None = None
        self._fired = False

    def step(self, obs: FrameObservation, ctx: CameraContext) -> list[Candidate]:
        p = self.p(obs)
        tamper = obs.signals.get("tamper")
        if tamper is None:
            return []
        status = str(tamper.get("status", "ok"))
        if status == "ok":
            self._bad_since = None
            if self._ok_since is None:
                self._ok_since = obs.t
            if self._fired and obs.t - self._ok_since >= p.clear_s:
                self._fired = False
            return []
        self._ok_since = None
        if self._bad_since is None:
            self._bad_since = obs.t
        if self._fired or obs.t - self._bad_since < p.persist_s:
            return []
        self._fired = True
        metrics = {k: (round(v, 3) if isinstance(v, float) else v) for k, v in tamper.items()}
        return [
            self.candidate(
                obs,
                started_at=self._bad_since,
                confidence=0.9 if status in ("black", "covered") else 0.75,
                attributes={"tamper_type": status, "metrics": metrics},
                dedupe_key=status,
            )
        ]
