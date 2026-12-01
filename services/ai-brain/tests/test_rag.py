"""Event captioning (wm.event.detected.*) -> embeddings; hybrid retrieval."""

from __future__ import annotations

from datetime import timedelta

from ai_brain.app import Services
from ai_brain.bus.bus import InMemoryBus
from ai_brain.contracts import EventDetected
from ai_brain.evals import fixtures as fx
from ai_brain.evals.run import event_to_payload
from ai_brain.rag.captioner import build_captions
from ai_brain.rag.retrieval import query_terms, rrf
from ai_brain.repo.memory import InMemoryStore
from ai_brain.repo.models import EventQuery
from ai_brain.router.providers.fake import FakeProvider
from ai_brain.router.types import ErrorKind, ProviderError


def _locker_payload(store: InMemoryStore) -> dict[str, object]:
    e = next(e for e in store.events if e.id == fx.uid("e-locker"))
    return event_to_payload(e)


def test_bilingual_caption_content(store: InMemoryStore) -> None:
    ev = EventDetected.model_validate(
        {**_locker_payload(store), "verification": {"status": "verified", "reason": "door open"}}
    )
    en, ta = build_captions(ev, "Locker Room", "T.Nagar Showroom", "Asia/Kolkata")
    assert "01 Dec 2026 07:05" in en and "Safe / locker opening" in en and "Locker Room" in en
    assert "பெட்டகம்" in ta and "1 நபர்கள்" in ta and "AI சரிபார்ப்பு: உறுதி" in ta
    assert "AI check: verified – door open" in en


async def test_caption_consumer_writes_embedding_idempotently(
    svc: Services, bus: InMemoryBus, store: InMemoryStore, fake: FakeProvider
) -> None:
    await bus.subscribe("wm.event.detected.*", "cap", svc.captioner.handle)
    p = _locker_payload(store)
    await bus.publish(f"wm.event.detected.{fx.TENANT_A}", p)
    await bus.publish(f"wm.event.detected.{fx.TENANT_A}", p)  # redelivery
    recs = [r for r in store.embeddings.values() if r.event_id == fx.uid("e-locker")]
    assert len(recs) == 1 and recs[0].model == "fake/fake-embed-768" and len(recs[0].embedding) == 768
    assert "Locker Room" in recs[0].caption and "லாக்கர்" in recs[0].caption
    assert svc.metrics.captions.labels("duplicate")._value.get() == 1


async def test_caption_rejects_cross_tenant_subject(
    svc: Services, bus: InMemoryBus, store: InMemoryStore
) -> None:
    await bus.subscribe("wm.event.detected.*", "cap", svc.captioner.handle)
    await bus.publish(f"wm.event.detected.{fx.TENANT_B}", _locker_payload(store))
    assert bus.on("wm.dlq.wm.event.detected.") and not store.embeddings


async def test_caption_retries_until_event_persisted_then_dlq(
    svc: Services, bus: InMemoryBus, store: InMemoryStore
) -> None:
    await bus.subscribe("wm.event.detected.*", "cap", svc.captioner.handle)
    p = dict(_locker_payload(store))
    p["event_id"] = fx.uid("not-yet-persisted")
    await bus.publish(f"wm.event.detected.{fx.TENANT_A}", p)
    dlq = bus.on("wm.dlq.wm.event.detected.")
    assert dlq and dlq[0]["attempts"] == 8  # max_deliver honoured


async def test_caption_embedding_outage_is_retried(
    svc: Services, bus: InMemoryBus, store: InMemoryStore, fake: FakeProvider
) -> None:
    calls = {"n": 0}
    orig = fake.embed

    async def flaky(texts, opts):  # type: ignore[no-untyped-def]
        calls["n"] += 1
        if calls["n"] < 3:
            raise ProviderError("fake", ErrorKind.BAD_REQUEST, "transient")
        return await orig(texts, opts)

    fake.embed = flaky  # type: ignore[method-assign]
    await bus.subscribe("wm.event.detected.*", "cap", svc.captioner.handle)
    await bus.publish(f"wm.event.detected.{fx.TENANT_A}", _locker_payload(store))
    assert any(r.event_id == fx.uid("e-locker") for r in store.embeddings.values())


async def test_hybrid_retrieval_tamil_query_finds_locker(
    svc: Services, store: InMemoryStore, captioned: None, now
) -> None:  # type: ignore[no-untyped-def]
    start, end = now - timedelta(days=3), now
    cands = await store.search_events(fx.TENANT_A, EventQuery(start=start, end=end, limit=500))
    ranked = await svc.retriever.rank(fx.TENANT_A, None, start, end, "லாக்கர் யார் திறந்தார்", cands, limit=3)
    assert ranked and all(e.rule_id == "jewellery.security.safe_opening" for e in ranked)
    assert all(e.tenant_id == fx.TENANT_A for e in ranked)


async def test_vector_search_is_tenant_and_model_scoped(
    store: InMemoryStore, svc: Services, captioned: None, now
) -> None:  # type: ignore[no-untyped-def]
    emb = await svc.router.embed(fx.TENANT_A, ["locker opening"])
    hits = await store.vector_search(
        fx.TENANT_A, None, now - timedelta(days=5), now, emb.vectors[0], "fake/fake-embed-768", 50
    )
    ids = {h[0] for h in hits}
    assert fx.uid("e-c-locker") not in ids and fx.uid("e-locker") in ids
    assert not await store.vector_search(
        fx.TENANT_A, None, now - timedelta(days=5), now, emb.vectors[0], "other/model", 50
    )


def test_query_terms_and_rrf() -> None:
    t = query_terms("who opened the locker this morning?")
    assert "locker" in t and "லாக்கர்" in t and "the" not in t
    scores = rrf([["a", "b", "c"], ["b", "a"], ["b"]])
    assert max(scores, key=lambda k: scores[k]) == "b"
