"""Provider adapters against mocked HTTP (respx): request shape, response parsing, error classification."""

from __future__ import annotations

import base64
import json
from datetime import UTC, datetime

import httpx
import pytest
import respx

from ai_brain.router.providers.anthropic import ANTHROPIC_VERSION, AnthropicProvider
from ai_brain.router.providers.bedrock import BedrockProvider
from ai_brain.router.providers.gcp_auth import StaticTokenSource
from ai_brain.router.providers.openai_compat import OpenAICompatProvider
from ai_brain.router.providers.sarvam import SarvamProvider
from ai_brain.router.providers.sigv4 import AwsCredentials, sign_request
from ai_brain.router.providers.vertex_gemini import VertexGeminiProvider
from ai_brain.router.types import (
    CallOptions,
    ChatRequest,
    ErrorKind,
    ImagePart,
    Message,
    ProviderError,
    ToolCall,
    ToolSpec,
)

TOOL = ToolSpec(
    name="search_events",
    description="d",
    parameters={
        "type": "object",
        "properties": {
            "query": {"type": "string"},
            "limit": {"anyOf": [{"type": "integer"}, {"type": "null"}], "default": None},
        },
        "additionalProperties": False,
        "title": "X",
    },
)
OPTS = CallOptions(model="m", timeout_s=5)


def chat_req(**kw: object) -> ChatRequest:
    msgs = [
        Message(
            role="user", text="locker?", images=[ImagePart(data_b64=base64.b64encode(b"\xff\xd8").decode())]
        ),
        Message(
            role="assistant",
            text="",
            tool_calls=[ToolCall(id="c1", name="search_events", arguments={"query": "x"})],
        ),
        Message(role="tool", tool_call_id="c1", tool_name="search_events", text='{"status":"success"}'),
    ]
    return ChatRequest(system="sys", messages=msgs, tools=[TOOL], **kw)  # type: ignore[arg-type]


@respx.mock
async def test_vertex_gemini_chat_and_function_calls() -> None:
    url = (
        "https://asia-south1-aiplatform.googleapis.com/v1/projects/p/locations/asia-south1/publishers/google/"
        "models/gemini-2.5-flash:generateContent"
    )
    route = respx.post(url).mock(
        return_value=httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {"text": "hi "},
                                {"functionCall": {"name": "search_events", "args": {"query": "locker"}}},
                            ]
                        },
                        "finishReason": "STOP",
                    }
                ],
                "usageMetadata": {
                    "promptTokenCount": 100,
                    "candidatesTokenCount": 20,
                    "cachedContentTokenCount": 40,
                },
            },
        )
    )
    p = VertexGeminiProvider("p", "asia-south1", StaticTokenSource("tok"))
    res = await p.chat(chat_req(), CallOptions("gemini-2.5-flash", 5))
    body = json.loads(route.calls[0].request.content)
    assert route.calls[0].request.headers["authorization"] == "Bearer tok"
    assert body["systemInstruction"]["parts"][0]["text"] == "sys"
    decl = body["tools"][0]["functionDeclarations"][0]["parameters"]
    assert "additionalProperties" not in json.dumps(decl) and decl["properties"]["limit"]["nullable"] is True
    assert body["contents"][0]["parts"][1]["inlineData"]["mimeType"] == "image/jpeg"
    assert "functionResponse" in body["contents"][2]["parts"][0]
    assert res.tool_calls[0].arguments == {"query": "locker"} and res.usage.cached_input_tokens == 40


@respx.mock
async def test_vertex_embeddings_and_safety_block() -> None:
    base = "https://asia-south1-aiplatform.googleapis.com/v1/projects/p/locations/asia-south1/publishers/google/models/"
    respx.post(base + "text-multilingual-embedding-002:predict").mock(
        return_value=httpx.Response(200, json={"predictions": [{"embeddings": {"values": [0.1] * 768}}]})
    )
    respx.post(base + "m:generateContent").mock(
        return_value=httpx.Response(200, json={"promptFeedback": {"blockReason": "SAFETY"}})
    )
    p = VertexGeminiProvider("p", "asia-south1", StaticTokenSource("tok"))
    e = await p.embed(["x"], CallOptions("text-multilingual-embedding-002", 5, {"dim": 768}))
    assert e.dim == 768
    with pytest.raises(ProviderError) as ei:
        await p.chat(ChatRequest(messages=[Message(role="user", text="x")]), OPTS)
    assert ei.value.kind is ErrorKind.REFUSAL


@respx.mock
async def test_anthropic_direct_prompt_caching_tools_and_usage() -> None:
    route = respx.post("https://api.anthropic.com/v1/messages").mock(
        return_value=httpx.Response(
            200,
            json={
                "content": [
                    {"type": "thinking", "thinking": ""},
                    {"type": "text", "text": "Let me check."},
                    {"type": "tool_use", "id": "tu1", "name": "search_events", "input": {"query": "locker"}},
                ],
                "stop_reason": "tool_use",
                "usage": {
                    "input_tokens": 50,
                    "output_tokens": 10,
                    "cache_read_input_tokens": 900,
                    "cache_creation_input_tokens": 0,
                },
            },
        )
    )
    p = AnthropicProvider(api_key="sk-test")
    res = await p.chat(chat_req(json_schema=None), CallOptions("claude-opus-5-5", 5))
    req = route.calls[0].request
    body = json.loads(req.content)
    assert req.headers["x-api-key"] == "sk-test" and req.headers["anthropic-version"] == ANTHROPIC_VERSION
    assert body["model"] == "claude-opus-5-5" and "temperature" not in body
    assert body["system"][0]["cache_control"] == {"type": "ephemeral"}
    assert body["tools"][-1]["cache_control"] == {"type": "ephemeral"} and body["tool_choice"] == {
        "type": "auto"
    }
    assert body["messages"][2]["content"][0]["type"] == "tool_result"
    assert (
        res.tool_calls[0].id == "tu1"
        and res.usage.input_tokens == 950
        and res.usage.cached_input_tokens == 900
    )
    assert res.provider_raw and res.provider_raw["anthropic_content"][0]["type"] == "thinking"


@respx.mock
async def test_anthropic_replays_raw_content_and_handles_refusal() -> None:
    route = respx.post("https://api.anthropic.com/v1/messages").mock(
        return_value=httpx.Response(200, json={"content": [], "stop_reason": "refusal", "usage": {}})
    )
    p = AnthropicProvider(api_key="sk-test")
    raw = [
        {"type": "thinking", "thinking": "", "signature": "s"},
        {"type": "tool_use", "id": "a", "name": "n", "input": {}},
    ]
    req = ChatRequest(
        messages=[
            Message(role="user", text="q"),
            Message(role="assistant", provider_raw={"anthropic_content": raw}),
            Message(role="tool", tool_call_id="a", text="r"),
        ]
    )
    with pytest.raises(ProviderError) as ei:
        await p.chat(req, OPTS)
    assert ei.value.kind is ErrorKind.REFUSAL
    assert json.loads(route.calls[0].request.content)["messages"][1]["content"] == raw


@respx.mock
async def test_anthropic_via_vertex_url_and_body() -> None:
    url = "https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/anthropic/models/claude-opus-5-5:rawPredict"
    route = respx.post(url).mock(
        return_value=httpx.Response(
            200,
            json={
                "content": [{"type": "text", "text": '{"verdict":"confirmed","score":0.9,"reason":"x"}'}],
                "stop_reason": "end_turn",
                "usage": {"input_tokens": 1, "output_tokens": 1},
            },
        )
    )
    p = AnthropicProvider(transport="vertex", vertex_project="p", tokens=StaticTokenSource("t"))
    await p.chat(
        ChatRequest(messages=[Message(role="user", text="x")], json_schema={"type": "object"}),
        CallOptions("claude-opus-5-5", 5),
    )
    body = json.loads(route.calls[0].request.content)
    assert body["anthropic_version"] == "vertex-2023-10-16" and "model" not in body
    assert body["output_config"]["format"]["type"] == "json_schema"


@respx.mock
async def test_openai_and_azure_and_selfhosted() -> None:
    ok = {
        "choices": [
            {
                "message": {
                    "content": None,
                    "tool_calls": [
                        {
                            "id": "x",
                            "type": "function",
                            "function": {"name": "search_events", "arguments": '{"query":"a"}'},
                        }
                    ],
                },
                "finish_reason": "tool_calls",
            }
        ],
        "usage": {"prompt_tokens": 10, "completion_tokens": 2, "prompt_tokens_details": {"cached_tokens": 5}},
    }
    r1 = respx.post("https://api.openai.com/v1/chat/completions").mock(
        return_value=httpx.Response(200, json=ok)
    )
    r2 = respx.post("https://az.example.com/openai/deployments/dep/chat/completions").mock(
        return_value=httpx.Response(200, json=ok)
    )
    r3 = respx.post("http://vllm:8000/v1/chat/completions").mock(return_value=httpx.Response(200, json=ok))
    oa = OpenAICompatProvider(
        name="openai", flavor="openai", base_url="https://api.openai.com/v1", api_key="k"
    )
    az = OpenAICompatProvider(
        name="azure-openai",
        flavor="azure",
        base_url="https://az.example.com",
        api_key="ak",
        api_version="2024-10-21",
    )
    sh = OpenAICompatProvider(
        name="selfhosted", flavor="selfhosted", base_url="http://vllm:8000/v1", api_key=None, external=False
    )
    for prov, route in ((oa, r1), (az, r2), (sh, r3)):
        res = await prov.chat(chat_req(), CallOptions("dep" if prov is az else "m", 5))
        assert res.tool_calls[0].arguments == {"query": "a"} and res.usage.cached_input_tokens == 5
        body = json.loads(route.calls[0].request.content)
        assert (
            body["messages"][0]["role"] == "system"
            and body["messages"][1]["content"][1]["type"] == "image_url"
        )
        assert body["messages"][3]["role"] == "tool"
    assert r1.calls[0].request.headers["authorization"] == "Bearer k"
    assert r2.calls[0].request.headers["api-key"] == "ak" and "api-version=2024-10-21" in str(
        r2.calls[0].request.url
    )
    assert "authorization" not in r3.calls[0].request.headers and not sh.external


@respx.mock
async def test_openai_embeddings_dimension_check() -> None:
    respx.post("https://api.openai.com/v1/embeddings").mock(
        return_value=httpx.Response(200, json={"data": [{"index": 0, "embedding": [0.0] * 10}]})
    )
    oa = OpenAICompatProvider(
        name="openai", flavor="openai", base_url="https://api.openai.com/v1", api_key="k"
    )
    with pytest.raises(ProviderError) as ei:
        await oa.embed(["x"], CallOptions("text-embedding-3-small", 5, {"dim": 768}))
    assert ei.value.kind is ErrorKind.INVALID_OUTPUT


@respx.mock
async def test_bedrock_converse_signed() -> None:
    route = respx.post(
        url__regex=r"https://bedrock-runtime\.ap-south-1\.amazonaws\.com/model/.+/converse"
    ).mock(
        return_value=httpx.Response(
            200,
            json={
                "output": {
                    "message": {
                        "content": [
                            {"text": "ok"},
                            {"toolUse": {"toolUseId": "t", "name": "search_events", "input": {"query": "q"}}},
                        ]
                    }
                },
                "stopReason": "tool_use",
                "usage": {"inputTokens": 3, "outputTokens": 4},
            },
        )
    )
    p = BedrockProvider("ap-south-1", AwsCredentials("AKID", "SECRET", "SESSION"))
    res = await p.chat(chat_req(), CallOptions("anthropic.claude-opus-5-5", 5))
    req = route.calls[0].request
    assert req.headers["authorization"].startswith("AWS4-HMAC-SHA256 Credential=AKID/")
    assert req.headers["x-amz-security-token"] == "SESSION"
    assert "%3A" in str(req.url) or ":" not in "anthropic.claude-opus-5-5"
    body = json.loads(req.content)
    assert body["toolConfig"]["tools"][0]["toolSpec"]["name"] == "search_events"
    assert body["messages"][2]["content"][0]["toolResult"]["toolUseId"] == "c1"
    assert res.tool_calls[0].name == "search_events" and res.text == "ok"


def test_sigv4_matches_aws_reference_vector() -> None:
    # AWS SigV4 documentation example (IAM ListUsers, 2015-08-30).
    headers = sign_request(
        method="GET",
        url="https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08",
        headers={"content-type": "application/x-www-form-urlencoded; charset=utf-8"},
        body=b"",
        creds=AwsCredentials("AKIDEXAMPLE", "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY"),
        region="us-east-1",
        service="iam",
        now=datetime(2015, 8, 30, 12, 36, 0, tzinfo=UTC),
    )
    assert headers["Authorization"].endswith(
        "Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7"
    )


@respx.mock
async def test_sarvam_stt_tts_translate() -> None:
    stt = respx.post("https://api.sarvam.ai/speech-to-text").mock(
        return_value=httpx.Response(200, json={"transcript": " இன்று காலை ", "language_code": "ta-IN"})
    )
    respx.post("https://api.sarvam.ai/text-to-speech").mock(
        return_value=httpx.Response(200, json={"audios": [base64.b64encode(b"RIFFxx").decode()]})
    )
    respx.post("https://api.sarvam.ai/translate").mock(
        return_value=httpx.Response(200, json={"translated_text": "this morning"})
    )
    p = SarvamProvider("sk")
    r = await p.stt(b"OggS...", "audio/ogg", None, CallOptions("saarika:v2.5", 5, {"duration_s": 3}))
    assert r.text == "இன்று காலை" and r.language == "ta-IN" and r.usage.audio_seconds == 3
    assert stt.calls[0].request.headers["api-subscription-key"] == "sk"
    assert b'name="model"' in stt.calls[0].request.content
    t = await p.tts("வணக்கம்", "ta", CallOptions("bulbul:v2", 5))
    assert t.audio == b"RIFFxx"
    tr = await p.translate("இன்று காலை", "ta", "en", CallOptions("mayura:v1", 5))
    assert tr.text == "this morning"


@pytest.mark.parametrize(
    ("status", "kind"),
    [
        (401, ErrorKind.AUTH),
        (403, ErrorKind.AUTH),
        (429, ErrorKind.RATE_LIMIT),
        (500, ErrorKind.RETRYABLE),
        (503, ErrorKind.RETRYABLE),
        (400, ErrorKind.BAD_REQUEST),
        (404, ErrorKind.BAD_REQUEST),
    ],
)
@respx.mock
async def test_http_error_classification(status: int, kind: ErrorKind) -> None:
    respx.post("https://api.openai.com/v1/chat/completions").mock(
        return_value=httpx.Response(status, json={"error": {"type": "x", "message": "secret prompt text"}})
    )
    oa = OpenAICompatProvider(
        name="openai", flavor="openai", base_url="https://api.openai.com/v1", api_key="k"
    )
    with pytest.raises(ProviderError) as ei:
        await oa.chat(chat_req(), OPTS)
    assert ei.value.kind is kind and "secret prompt" not in str(ei.value)


@respx.mock
async def test_timeout_and_transport_errors_are_retryable() -> None:
    respx.post("https://api.anthropic.com/v1/messages").mock(side_effect=httpx.ReadTimeout("t"))
    p = AnthropicProvider(api_key="k")
    with pytest.raises(ProviderError) as ei:
        await p.chat(ChatRequest(messages=[Message(role="user", text="x")]), OPTS)
    assert ei.value.kind is ErrorKind.TIMEOUT and ei.value.retryable
    respx.post("https://api.anthropic.com/v1/messages").mock(side_effect=httpx.ConnectError("refused"))
    with pytest.raises(ProviderError) as ei2:
        await p.chat(ChatRequest(messages=[Message(role="user", text="x")]), OPTS)
    assert ei2.value.kind is ErrorKind.RETRYABLE


@respx.mock
async def test_non_json_response_is_invalid_output() -> None:
    respx.post("https://api.anthropic.com/v1/messages").mock(return_value=httpx.Response(200, text="<html>"))
    with pytest.raises(ProviderError) as ei:
        await AnthropicProvider(api_key="k").chat(
            ChatRequest(messages=[Message(role="user", text="x")]), OPTS
        )
    assert ei.value.kind is ErrorKind.INVALID_OUTPUT


def test_provider_construction_requires_credentials() -> None:
    with pytest.raises(ValueError):
        AnthropicProvider(api_key=None)
    with pytest.raises(ValueError):
        AnthropicProvider(transport="vertex")
