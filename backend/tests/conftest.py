import pytest

from rpgpunk import create_app, get_store
from rpgpunk.auth import create_user
from rpgpunk.realtime import socketio


@pytest.fixture
def app(tmp_path):
    app = create_app({"IN_MEMORY_DB": True, "DATA_DIR": str(tmp_path), "TESTING": True})
    yield app


@pytest.fixture
def store(app):
    with app.app_context():
        yield get_store()


def _login(app, token):
    c = app.test_client()
    r = c.post("/api/auth/login", json={"token": token})
    assert r.status_code == 200, r.json
    return c


@pytest.fixture
def dm(app, store):
    _, token = create_user(store, name="DM", is_dm=True)
    return _login(app, token)


@pytest.fixture
def make_player(app, store):
    def make(name="V", color="#ff00aa"):
        _, token = create_user(store, name=name, color=color)
        return _login(app, token)
    return make


@pytest.fixture
def player(make_player):
    return make_player()


@pytest.fixture
def sio(app, player):
    """Socket.IO test client authenticated as ``player``."""
    return socketio.test_client(app, flask_test_client=player)
