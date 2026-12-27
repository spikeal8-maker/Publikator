"""MAX-STORY-DIRECT-001. Offline contract, not registered as a live publisher.

The host owns the session and PublicationUnit claim. No network client,
session file, web route or automatic fallback to the bot is created here.
"""
import asyncio
from hashlib import sha256
from io import BytesIO
from time import monotonic

import qrcode
from qrcode.image.svg import SvgPathImage


class Login:
    """One owner-bound attempt. Pass as qr_provider to a WebClient-compatible driver."""

    def __init__(self, *, clock=monotonic):
        self._clock = clock
        self._deadline = clock() + 120  # local upper bound, not a MAX guarantee
        self._svg = None
        self._owner = None
        self._client = None
        self._state = "WAITING"

    @property
    def state(self):
        if self._state in ("WAITING", "QR") and self._clock() >= self._deadline:
            self.close("EXPIRED")
        return self._state

    async def show_qr(self, qr_url):
        if self.state not in ("WAITING", "QR"):
            raise ValueError("QR request is closed")
        self._svg = None
        if not isinstance(qr_url, str) or not 1 <= len(qr_url.encode()) <= 1024:
            raise ValueError("Invalid QR challenge")
        buf = BytesIO()
        qrcode.make(qr_url, image_factory=SvgPathImage).save(buf)
        self._svg = buf.getvalue()
        self._state = "QR"

    def image(self):
        return self._svg if self.state == "QR" else None

    async def on_start(self, client):
        if self.state not in ("WAITING", "QR"):
            raise ValueError("Login expired or cancelled")
        owner = getattr(getattr(getattr(client, "me", None), "contact", None), "id", None)
        if type(owner) is not int or owner <= 0:
            self.close()
            raise ValueError("Personal profile missing")
        self._svg = None
        self._state = "CONNECTED"
        self._client, self._owner = client, owner
        return owner

    def close(self, reason="DISCONNECTED"):
        self._svg = self._client = self._owner = None
        self._state = reason

    def profile(self, expected):
        if (self.state != "CONNECTED" or type(expected) is not int or expected != self._owner
                or self._client.me.contact.id != expected):
            raise ValueError("Wrong or disconnected MAX profile")
        return self._client


class RecoveryRequired(Exception):
    """The write may have succeeded. Never resubmit automatically."""

    def __init__(self, external_id=None):
        super().__init__("Check MAX story before retry")
        self.external_id = external_id


async def deliver(login, sdk, plan, data):
    """One immutable frame, invoked only after the caller has claimed it."""
    if plan["destination"] != "PERSONAL" or plan["kind"] != "STORY":
        raise ValueError("Personal stories only")
    client = login.profile(plan["owner"])
    if not data or sha256(data).hexdigest() != plan["sha256"]:
        raise ValueError("Revision mismatch")
    if (plan["width"], plan["height"]) != (1080, 1920):
        raise ValueError("Expected vertical 1080 x 1920")
    kwargs = {}
    if plan["mime"] == "image/jpeg":
        media = sdk.Photo(raw=data, name="story.jpg")
    elif plan["mime"] == "video/mp4":
        ms = plan["durationMs"]
        if type(ms) is not int or ms <= 0:
            raise ValueError("Invalid video duration")
        kwargs["duration"] = ms
        media = sdk.Video(raw=data, name="story.mp4")
    else:
        raise ValueError("Unsupported story media")

    receipt = None
    try:
        sent = await asyncio.wait_for(client.send_story(media, **kwargs), timeout=120)
        if type(sent.id) is not int or sent.id == 0:
            raise ValueError()
        receipt = sent.id
        stories = await asyncio.wait_for(
            login.profile(plan["owner"]).get_stories_by_id(
                owner_id=plan["owner"], owner_type=0, story_ids=[receipt]), timeout=15)
        if not any(item.id == receipt for item in stories):
            raise ValueError()
    except Exception:
        raise RecoveryRequired(receipt) from None
    return str(receipt)
