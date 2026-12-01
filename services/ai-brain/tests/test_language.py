"""A09: language detection incl. Tamil script, Tanglish and unknown languages; reply locale."""

from __future__ import annotations

import pytest

from ai_brain.agent.agent import Agent
from ai_brain.app import Services
from ai_brain.evals import fixtures as fx
from ai_brain.nlp.language import detect_language


@pytest.mark.parametrize(
    ("text", "lang", "locale"),
    [
        ("what happened yesterday 11 pm to 12?", "en", "en"),
        ("show me the gate trucks today", "en", "en"),
        ("இன்று காலை யார் லாக்கர் திறந்தார்?", "ta", "ta"),
        ("நேற்று இரவு என்ன நடந்தது", "ta", "ta"),
        ("counter 2 la yaarum illaya?", "tanglish", "en"),
        ("nethu night enna nadanthuchu", "tanglish", "en"),
        ("inniki kadaila evlo customers vandhaanga", "tanglish", "en"),
        ("locker yaar thiranthaanga", "tanglish", "en"),
        ("Counter 2 கேமரா offline-ஆ?", "ta", "ta"),
        ("कल रात क्या हुआ", "unknown", "en"),
        ("ನಿನ್ನೆ ಏನಾಯಿತು", "unknown", "en"),
        ("Tamil Nadu shop status please", "en", "en"),
    ],
)
def test_A09_detect_language(text: str, lang: str, locale: str) -> None:
    r = detect_language(text)
    assert (r.lang, r.reply_locale) == (lang, locale)


def test_A09_empty_text_uses_hint() -> None:
    assert detect_language("", "ta").reply_locale == "ta"
    assert detect_language("12345 ???", None).lang == "unknown"


async def test_A09_agent_replies_in_tamil_for_tamil_question(svc: Services, store, now, captioned) -> None:  # type: ignore[no-untyped-def]
    ans = await svc.agent.answer(fx.owner_a(store), "இன்று காலை யார் லாக்கர் திறந்தார்?", now=now)
    assert ans.locale == "ta" and ans.language == "ta"
    assert "லாக்கர்" in ans.text and f"#{fx.ref('e-locker')}" in ans.text


async def test_A09_agent_replies_english_to_english_even_if_profile_is_tamil(
    svc: Services, store, now
) -> None:  # type: ignore[no-untyped-def]
    ans = await svc.agent.answer(fx.owner_a(store), "who opened the locker this morning?", now=now)
    assert ans.locale == "en" and "Locker" in ans.text


async def test_A09_unknown_language_gets_english_answer(svc: Services, store, now) -> None:  # type: ignore[no-untyped-def]
    ans = await svc.agent.answer(fx.owner_a(store), "कल रात क्या हुआ", now=now)
    assert ans.locale == "en"
    assert isinstance(svc.agent, Agent)
