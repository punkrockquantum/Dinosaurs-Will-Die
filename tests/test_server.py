import json

import pytest
from fastapi.testclient import TestClient

from playbook.config import Settings
from playbook.server import create_app


@pytest.fixture
def client(tmp_path):
    app = create_app(tmp_path, Settings(provider="none"), 47331, start_worker=False)
    return TestClient(app, base_url="http://127.0.0.1:47331")


def login(client, role):
    assert client.post("/api/login", json={"role": role}).status_code == 200


def record(client):
    response = client.get("/api/files/approved/fabrikam-ai.json")
    return response.content, response.headers["etag"]


def test_data_needs_a_sign_in(client):
    assert client.get("/").status_code == 200
    assert client.get("/api/list/approved").status_code == 401
    assert client.get("/api/files/approved/fabrikam-ai.json").status_code == 401


@pytest.mark.parametrize(("role", "status"), [("viewer", 403), ("contributor", 403), ("superuser", 200)])
def test_only_super_users_change_approved_data(client, role, status):
    login(client, role)
    body, etag = record(client)
    changed = json.dumps(json.loads(body))
    assert (
        client.put("/api/files/approved/fabrikam-ai.json", content=changed, headers={"If-Match": etag}).status_code
        == status
    )


def test_roles_paths_and_formats(client):
    login(client, "viewer")
    job = json.dumps({"account": "fabrikam-ai", "type": "actions"})
    assert client.put("/api/files/requests/r1.json", content=job).status_code == 403
    login(client, "contributor")
    assert client.put("/api/files/requests/r1.json", content=job).status_code == 200
    assert client.put("/api/files/requests/r1.json", content=job).status_code == 409
    assert client.put("/api/files/requests/r2.json", content="{}").status_code == 422
    assert client.put("/api/files/documents/d.docx", content="x").status_code == 403
    assert client.delete("/api/files/requests/r1.json").status_code == 403
    assert client.get("/api/files/authors.json").status_code == 404
    assert client.get("/connected/index.html").status_code == 404


def test_other_websites_are_refused(client):
    login(client, "superuser")
    assert client.post("/api/logout", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert client.get("/api/me", headers={"Host": "evil.example"}).status_code == 403
