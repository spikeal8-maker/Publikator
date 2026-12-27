"""Only synthetic sessions and local media. No pymax dependency or network."""
import asyncio
import json
import sys
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest.mock import AsyncMock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from integrations.max_story.adapter import Login, RecoveryRequired, deliver


class SDK:
    class Photo(Obj):
        pass

    class Video(Obj):
        pass


async def check():
    plan = json.loads(sys.stdin.readline())
    data = Path(sys.argv[1]).read_bytes()
    now = [0]
    login = Login(clock=lambda: now[0])
    challenge = "https://example.invalid/mock-qr"
    await login.show_qr(challenge)
    previous = login.image()
    assert b"<svg" in previous and challenge.encode() not in previous
    await login.show_qr(challenge + "-renew")
    assert previous != login.image()
    now[0] = 121
    assert login.image() is None and login.state == "EXPIRED"

    story = Obj(id=998)
    client = Obj(me=Obj(contact=Obj(id=77)), send_story=AsyncMock(return_value=story),
                 get_stories_by_id=AsyncMock(return_value=[story]))
    for closed in [login, Login()]:
        if closed.state == "WAITING":
            await closed.show_qr(challenge)
            closed.close()
        try:
            await closed.on_start(client)
            raise AssertionError("late confirmation")
        except ValueError:
            assert closed.image() is None

    login = Login()
    await login.show_qr(challenge)
    assert await login.on_start(client) == 77
    assert login.image() is None
    invalid = [dict(owner=12), dict(destination="CHANNEL"), dict(destination="GROUP"),
               dict(width=1920), dict(kind="FEED"), dict(sha256="bad"), dict(mime="audio/mp3")]
    video = plan["mime"] == "video/mp4"
    if video:
        invalid.append(dict(durationMs=0))
    for override in invalid:
        try:
            await deliver(login, SDK, plan | override, data)
            raise AssertionError(override)
        except ValueError:
            client.send_story.assert_not_called()

    receipt = await deliver(login, SDK, plan, data)
    assert receipt == "998"
    client.get_stories_by_id.assert_awaited_once_with(owner_id=77, owner_type=0, story_ids=[998])
    args, kwargs = client.send_story.await_args
    assert isinstance(args[0], SDK.Video if video else SDK.Photo)
    assert args[0].raw == data
    assert kwargs == ({"duration": plan["durationMs"]} if video else {})
    client.get_stories_by_id.return_value = []
    for failure, expected in [(None, 998), (TimeoutError("secret"), None)]:
        client.send_story.reset_mock()
        client.send_story.side_effect = failure
        try:
            await deliver(login, SDK, plan, data)
            raise AssertionError("no receipt confirmation")
        except RecoveryRequired as error:
            assert error.external_id == expected and "secret" not in str(error)
            client.send_story.assert_awaited_once()
    login.close()
    try:
        login.profile(77)
        raise AssertionError("session survived disconnect")
    except ValueError:
        pass
    print("verified", plan["mime"])


asyncio.run(check())
