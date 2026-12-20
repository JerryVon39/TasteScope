import pytest
import responses
from datiaocha import create_app
from datiaocha.settings import Settings

ROOT = "https://api.bgm.tv/v0/"
API = "/api/v3/bangumi/"
COVER = "1e/41/294135_OGgCz.jpg"
COVER_URL = "https://lain.bgm.tv/pic/cover/c/" + COVER


@pytest.fixture
def client():
    return create_app(Settings()).test_client()


@responses.activate
def test_cover_only_fetches_public_common_image(client):
    responses.add(responses.GET, COVER_URL, body=b"jpeg", content_type="image/jpeg")
    response = client.post(API + "cover", json={"q": COVER})
    assert response.status_code == 200 and response.data == b"jpeg"
    assert response.mimetype == "image/jpeg"
    assert "Cookie" not in responses.calls[0].request.headers
    for key in (COVER_URL, COVER + "?x=1", "1e/41/2.svg", "1e/41/2%2F3.jpg"):
        assert client.post(API + "cover", json={"q": key}).status_code == 400
    assert len(responses.calls) == 1


@responses.activate
@pytest.mark.parametrize(
    ("code", "mime", "size", "expected"),
    [
        (302, "image/jpeg", 1, 502),
        (200, "text/html", 2, 502),
        (200, "image/jpeg", 1048577, 502),
        (429, "text/plain", 1, 429),
    ],
)
def test_cover_rejects_invalid_responses(client, code, mime, size, expected):
    responses.add(
        responses.GET,
        COVER_URL,
        body=b"x" * size,
        status=code,
        content_type=mime,
        headers={"Location": "https://example.org/"},
    )
    assert client.post(API + "cover", json={"q": COVER}).status_code == expected
    assert len(responses.calls) == 1


@responses.activate
def test_bangumi(client):
    responses.add(
        responses.GET,
        ROOT + "users/sample",
        json={"id": 11, "nickname": "示例", "username": "sample"},
    )
    responses.add(
        responses.GET,
        ROOT + "users/sample/collections",
        json={
            "data": [
                {
                    "subject_id": 123,
                    "type": 2,
                    "rate": 9,
                    "subject": {
                        "name": "title",
                        "score": 7.4,
                        "date": "2020-02-01",
                        "tags": [{"name": "日常"}],
                    },
                },
                {"subject_id": 456, "type": 1},
            ],
            "total": 2,
        },
    )
    u = client.post(API + "profile", json={"q": "https://bgm.tv/user/sample"}).json
    d = client.post(API + "collections", json={"q": u["username"]}).json
    assert d["total"] == 2
    assert d["items"][0] == dict(
        id="123",
        type=2,
        rate=9,
        comment="",
        cover=None,
        title="title",
        score=7.4,
        year="2020",
        tags=["日常"],
    )
    assert not d["items"][1]["tags"]
    assert len(responses.calls) == 2
    assert "limit=50" in responses.calls[1].request.url


@responses.activate
@pytest.mark.parametrize(
    "offset, size, total, status, count",
    [
        (49999, 2, 50001, 200, 1),
        (49950, 50, 50000, 200, 50),
        (0, 51, 51, 502, 0),
    ],
)
def test_collection_limit_after_short_page(client, offset, size, total, status, count):
    rows = [{"subject_id": offset + i + 1, "type": 2} for i in range(size)]
    responses.add(
        responses.GET, ROOT + "users/sample/collections", json={"total": total, "data": rows}
    )
    result = client.post(API + "collections", json={"q": "sample", "offset": offset})
    assert result.status_code == status
    if status == 200:
        assert result.json["total"] == total and len(result.json["items"]) == count
        assert result.json["items"][-1]["id"] == "50000"


@responses.activate
@pytest.mark.parametrize("code", [404, 429, 503])
def test_bangumi_status(client, code):
    responses.add(responses.GET, ROOT + "users/sample/collections", status=code)
    res = client.post(API + "collections", json={"q": "sample"})
    assert res.status_code == (502 if code == 503 else code)
    assert not res.json["ok"] and "items" not in res.json


@pytest.mark.parametrize(
    "payload",
    [
        {"q": "https://example.org/"},
        {"q": "sample", "offset": -1},
        {"q": "sample", "offset": "20"},
        {"q": "sample", "offset": 50000},
    ],
)
def test_bad_page(client, payload):
    assert client.post(API + "collections", json=payload).status_code == 400


def test_bangumi_uses_its_own_proxy(monkeypatch, tmp_path):
    from datiaocha.settings import load_settings

    monkeypatch.setenv("STEAM_PROXY", "http://127.0.0.1:8080")
    monkeypatch.setenv("BANGUMI_PROXY", "http://127.0.0.1:8081")
    config = load_settings(tmp_path / ".env")
    requests_seen = []

    def get(self, url, **kwargs):
        from requests import Response

        requests_seen.append((url, kwargs["proxies"]))
        result = Response()
        result.status_code = 200
        result._content = b'{"id": 42, "username": "demo"}'
        return result

    monkeypatch.setattr("requests.Session.get", get)
    assert (
        create_app(config).test_client().post(API + "profile", json={"q": "demo"}).status_code
        == 200
    )
    assert requests_seen == [(ROOT + "users/demo", {"https": "http://127.0.0.1:8081"})]


@responses.activate
def test_mirror():
    c = create_app(Settings(bangumi_mirror=True)).test_client()
    responses.add(
        responses.GET,
        "https://api.bangumi.lol/v0/subjects/11",
        json={"rating": {"score": 7.3}, "tags": [{"name": "音乐"}]},
    )
    assert c.post(API + "subject", json={"q": "11"}).json["score"] == 7.3


@responses.activate
@pytest.mark.parametrize(
    "fields",
    [
        {"subject": 42},
        {"subject": {"date": 99}},
        {"rate": "10"},
        {"rate": 11},
        {"type": True},
        {"subject": {"score": "9"}},
        {"subject": {"name_cn": ["a"]}},
        {"subject": {"tags": 5}},
        {"subject": {"tags": [{"name": 123}]}},
    ],
)
def test_malformed_subject(client, fields):
    row = {"subject_id": 101, "type": 2, **fields}
    responses.add(responses.GET, ROOT + "users/test/collections", json={"total": 1, "data": [row]})
    assert client.post(API + "collections", json={"q": "test"}).status_code == 502


@responses.activate
def test_bangumi_link_with_query(client):
    responses.add(responses.GET, ROOT + "users/demo", json={"id": 12, "username": "demo"})
    res = client.post(API + "profile", json={"q": "https://bgm.tv/user/demo/?ref=profile#info"})
    assert res.status_code == 200 and res.json["username"] == "demo"


@responses.activate
def test_throttle_hint(client):
    responses.add(responses.GET, ROOT + "users/test", status=429, headers={"Retry-After": "125"})
    res = client.post(API + "profile", json={"q": "test"})
    assert res.status_code == 429 and res.headers["Retry-After"] == "125"
