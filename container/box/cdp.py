# The browser tools' DevTools client (#169): one request as JSON in argv[1], one JSON result on stdout. It talks to
# Chromium's DevTools on this sandbox's loopback, with nothing but the Python standard library.
import base64
import json
import os
import socket
import struct
import sys
import time
import urllib.parse
import urllib.request

ENDPOINT = os.environ.get("SMARTY_CDP", "http://127.0.0.1:9222")
KEYS = {
    "Enter": ("Enter", 13, "\r"),
    "Tab": ("Tab", 9, ""),
    "Escape": ("Escape", 27, ""),
    "Backspace": ("Backspace", 8, ""),
    "ArrowUp": ("ArrowUp", 38, ""),
    "ArrowDown": ("ArrowDown", 40, ""),
    "ArrowLeft": ("ArrowLeft", 37, ""),
    "ArrowRight": ("ArrowRight", 39, ""),
}

SNAPSHOT_JS = r"""
(() => {
  const sel = 'a[href],button,input,select,textarea,[role],[contenteditable="true"]';
  const els = [];
  let n = 0;
  for (const el of document.querySelectorAll('[data-smarty-ref]')) el.removeAttribute('data-smarty-ref');
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (r.width === 0 || r.height === 0 || st.visibility === 'hidden' || st.display === 'none') continue;
    if (els.length >= 200) break;
    el.setAttribute('data-smarty-ref', String(++n));
    const role = el.getAttribute('role') || (el.tagName === 'A' ? 'link' : el.tagName.toLowerCase());
    const name = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.getAttribute('name') || el.value || '').trim().slice(0, 100);
    const item = { ref: n, role, name };
    if ('value' in el && el.tagName !== 'BUTTON') item.value = String(el.value).slice(0, 100);
    els.push(item);
  }
  const text = (document.body ? document.body.innerText : '').replace(/\n{3,}/g, '\n\n').slice(0, 8000);
  return { url: location.href, title: document.title, text, elements: els };
})()
"""

ACT_JS = r"""
((ref, action, text) => {
  const el = document.querySelector('[data-smarty-ref="' + ref + '"]');
  if (!el) return { error: 'no_ref' };
  el.scrollIntoView({ block: 'center' });
  if (action === 'click') { el.click(); return { ok: true }; }
  if (action === 'select') {
    el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  }
  el.focus();
  return { ok: true };
})
"""


class Socket:
    """A WebSocket client: the handshake, masked frames out, frames in."""

    def __init__(self, url):
        u = urllib.parse.urlparse(url)
        self.sock = socket.create_connection((u.hostname, u.port or 80), timeout=30)
        key = base64.b64encode(os.urandom(16)).decode()
        path = u.path + ("?" + u.query if u.query else "")
        self.sock.sendall(
            (
                f"GET {path} HTTP/1.1\r\nHost: {u.hostname}:{u.port}\r\nUpgrade: websocket\r\n"
                f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
            ).encode()
        )
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = self.sock.recv(1)
            if not chunk:
                raise RuntimeError("DevTools closed the connection")
            head += chunk
        if b" 101 " not in head.split(b"\r\n")[0]:
            raise RuntimeError("DevTools refused the connection")
        self.ids = 0

    def _read(self, n):
        out = b""
        while len(out) < n:
            chunk = self.sock.recv(n - len(out))
            if not chunk:
                raise RuntimeError("DevTools closed the connection")
            out += chunk
        return out

    def send(self, obj):
        data = json.dumps(obj).encode()
        mask = os.urandom(4)
        n = len(data)
        if n < 126:
            head = struct.pack("!BB", 0x81, 0x80 | n)
        elif n < 65536:
            head = struct.pack("!BBH", 0x81, 0xFE, n)
        else:
            head = struct.pack("!BBQ", 0x81, 0xFF, n)
        self.sock.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def recv(self):
        parts = b""
        while True:
            b0, b1 = self._read(2)
            n = b1 & 0x7F
            if n == 126:
                (n,) = struct.unpack("!H", self._read(2))
            elif n == 127:
                (n,) = struct.unpack("!Q", self._read(8))
            payload = self._read(n)
            if b0 & 0x0F == 0x8:
                raise RuntimeError("DevTools closed the connection")
            if b0 & 0x0F in (0x9, 0xA):
                continue
            parts += payload
            if b0 & 0x80:
                return json.loads(parts.decode())

    def call(self, method, params=None):
        self.ids += 1
        my = self.ids
        self.send({"id": my, "method": method, "params": params or {}})
        while True:
            msg = self.recv()
            if msg.get("id") == my:
                if "error" in msg:
                    raise RuntimeError(msg["error"].get("message", "DevTools error"))
                return msg.get("result", {})


def page():
    with urllib.request.urlopen(ENDPOINT + "/json", timeout=10) as r:
        targets = json.loads(r.read())
    pages = [t for t in targets if t.get("type") == "page" and t.get("webSocketDebuggerUrl")]
    if not pages:
        req = urllib.request.Request(ENDPOINT + "/json/new?about:blank", method="PUT")
        with urllib.request.urlopen(req, timeout=10) as r:
            pages = [json.loads(r.read())]
    return Socket(pages[0]["webSocketDebuggerUrl"])


def evaluate(ws, expression):
    res = ws.call("Runtime.evaluate", {"expression": expression, "returnByValue": True, "awaitPromise": True})
    if "exceptionDetails" in res:
        raise RuntimeError(res["exceptionDetails"].get("text", "the page script failed"))
    return res.get("result", {}).get("value")


def where(ws):
    return evaluate(ws, "({ url: location.href, title: document.title })")


def settle(ws, limit=20.0):
    end = time.time() + limit
    while time.time() < end:
        if evaluate(ws, "document.readyState") == "complete":
            return
        time.sleep(0.2)


def main():
    req = json.loads(sys.argv[1])
    ws = page()
    op = req.get("op")
    if op == "navigate":
        ws.call("Page.navigate", {"url": req["url"]})
        time.sleep(0.2)
        settle(ws)
        return where(ws)
    if op == "snapshot":
        return evaluate(ws, SNAPSHOT_JS)
    if op == "act":
        action = req["action"]
        text = req.get("text", "")
        res = evaluate(ws, f"{ACT_JS}({json.dumps(req['ref'])}, {json.dumps(action)}, {json.dumps(text)})")
        if res and res.get("error"):
            return res
        if action == "type":
            ws.call("Input.insertText", {"text": text})
        elif action == "press":
            key = KEYS.get(text)
            if not key:
                return {"error": "unknown_key"}
            name, code, char = key
            base = {"key": name, "code": name, "windowsVirtualKeyCode": code}
            ws.call("Input.dispatchKeyEvent", {"type": "keyDown", **base, **({"text": char} if char else {})})
            ws.call("Input.dispatchKeyEvent", {"type": "keyUp", **base})
        time.sleep(0.3)
        settle(ws, 10.0)
        return where(ws)
    return {"error": "unknown_op"}


if __name__ == "__main__":
    try:
        out = main()
    except Exception as e:  # one JSON answer whatever happens
        out = {"error": "failed", "message": str(e)[:500]}
    sys.stdout.write(json.dumps(out))
