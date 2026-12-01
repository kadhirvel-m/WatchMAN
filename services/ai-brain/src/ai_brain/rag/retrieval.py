"""Hybrid retrieval over events: SQL time/site filter + pgvector similarity + keyword, fused with RRF."""

from __future__ import annotations

import re
from datetime import datetime

from ai_brain.catalog_data import RULES
from ai_brain.observability import get_logger
from ai_brain.repo.models import Event, Store
from ai_brain.router.router import AIRouter
from ai_brain.router.types import AllProvidersFailed, BudgetExceeded, Task

log = get_logger(__name__)
RRF_K = 60

# Bilingual synonym groups: any member in the query expands to all members for keyword search.
SYNONYMS: list[set[str]] = [
    {"locker", "safe", "vault", "லாக்கர்", "பெட்டகம்", "பெட்டகத்தை"},
    {"counter", "கவுண்டர்", "கவுண்டரில்"},
    {"tray", "trays", "தட்டு", "நகைத் தட்டு"},
    {"truck", "trucks", "lorry", "lorries", "vehicle", "vehicles", "லாரி", "வாகனம்", "vandi", "laari"},
    {"fire", "smoke", "தீ", "புகை"},
    {"mask", "helmet", "covered", "முகமூடி", "ஹெல்மெட்"},
    {"intrusion", "intruder", "thief", "ஊடுருவல்", "திருடன்"},
    {"phone", "mobile", "கைபேசி"},
    {"dock", "loading", "டாக்"},
    {"alone", "unattended", "தனியாக", "thaniya", "இல்லை"},
    {"tamper", "covered", "blocked", "சேதப்படுத்தல்", "மறைப்பு"},
    {"gate", "வாயில்"},
]
_STOP = {
    "the",
    "a",
    "an",
    "is",
    "was",
    "were",
    "any",
    "show",
    "me",
    "what",
    "who",
    "when",
    "did",
    "do",
    "in",
    "at",
    "on",
    "of",
    "to",
    "for",
    "and",
    "or",
    "my",
    "today",
    "yesterday",
    "this",
    "morning",
    "evening",
    "night",
    "happened",
    "there",
    "please",
    "pm",
    "am",
    "from",
    "between",
    "with",
    "it",
    "left",
    "last",
}
_WORD = re.compile(r"[\w஀-௿]+")


def query_terms(query: str) -> list[str]:
    words = [
        w.lower() for w in _WORD.findall(query) if len(w) > 2 and w.lower() not in _STOP and not w.isdigit()
    ]
    out: list[str] = []
    for w in words:
        out.append(w)
        for grp in SYNONYMS:
            if w in grp:
                out.extend(sorted(grp))
    seen: set[str] = set()
    return [t for t in out if not (t in seen or seen.add(t))][:12]  # type: ignore[func-returns-value]


def rrf(rankings: list[list[str]], k: int = RRF_K) -> dict[str, float]:
    scores: dict[str, float] = {}
    for ranking in rankings:
        for i, doc in enumerate(ranking):
            scores[doc] = scores.get(doc, 0.0) + 1.0 / (k + i + 1)
    return scores


class HybridRetriever:
    def __init__(self, router: AIRouter, store: Store) -> None:
        self._router = router
        self._store = store

    async def embedding_model_key(self, tenant_id: str | None) -> str | None:
        pol = await self._router.policies.get(tenant_id)
        chain = pol.tasks.get(Task.EMBED)
        if chain is None or not chain.chain:
            return None
        head = chain.chain[0]
        return f"{head.provider}/{head.model}"

    async def rank(
        self,
        tenant_id: str,
        site_ids: frozenset[str] | None,
        start: datetime,
        end: datetime,
        query: str,
        candidates: list[Event],
        limit: int = 20,
    ) -> list[Event]:
        terms = query_terms(query)
        rankings: list[list[str]] = []

        # 1. structured candidates, ranked by rule-name match then recency
        def rule_score(e: Event) -> int:
            en, ta, _ = RULES.get(e.rule_id, (e.rule_id, "", ""))
            hay = f"{e.rule_id} {en} {ta} {e.caption or ''}".lower()
            return sum(1 for t in terms if t in hay)

        struct = sorted(candidates, key=lambda e: (-rule_score(e), -e.started_at.timestamp()))
        matched = [e for e in struct if rule_score(e) > 0]
        rankings.append([e.id for e in (matched or struct)][:100])
        # 2. vector similarity (same embedding model only)
        try:
            res = await self._router.embed(tenant_id, [query])
            key = f"{res.provider}/{res.model}"
            vec_hits = await self._store.vector_search(
                tenant_id, site_ids, start, end, res.vectors[0], key, 50
            )
            rankings.append([eid for eid, sim in vec_hits if sim >= 0.2])
        except (AllProvidersFailed, BudgetExceeded) as exc:
            log.info("retrieval_vector_unavailable", tenant_id=tenant_id, error=type(exc).__name__)
        except Exception as exc:
            log.warning("retrieval_vector_failed", tenant_id=tenant_id, error=type(exc).__name__)
        # 3. keyword
        try:
            kw = await self._store.keyword_search(tenant_id, site_ids, start, end, terms, 50)
            rankings.append([eid for eid, _ in kw])
        except Exception as exc:
            log.warning("retrieval_keyword_failed", tenant_id=tenant_id, error=type(exc).__name__)
        fused = rrf(rankings)
        by_id = {e.id: e for e in candidates}
        missing = [eid for eid in fused if eid not in by_id]
        if missing:
            for e in await self._store.get_events(tenant_id, missing[:50]):
                if start <= e.started_at < end and (site_ids is None or e.site_id in site_ids):
                    by_id[e.id] = e
        # keep only docs that matched something beyond pure recency when we have term matches
        relevant = set(rankings[0]) if matched else set(by_id)
        for r in rankings[1:]:
            relevant |= set(r)
        ordered = sorted((d for d in fused if d in by_id and d in relevant), key=lambda d: -fused[d])[:limit]
        out = [by_id[d] for d in ordered]
        out.sort(key=lambda e: e.started_at)
        return out
