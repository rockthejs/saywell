// A small WebSocket server (RFC 6455) with no dependencies. Enough for one job: receiving binary audio
// frames from the browser and sending JSON back.
import { createHash } from "node:crypto";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export function acceptWebSocket(req, socket, head) {
  const key = req.headers["sec-websocket-key"];
  if (!key || String(req.headers.upgrade || "").toLowerCase() !== "websocket") { socket.destroy(); return null; }
  const accept = createHash("sha1").update(key + GUID).digest("base64");
  socket.write([
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
    "", ""
  ].join("\r\n"));
  socket.setNoDelay(true);
  return new Conn(socket, head);
}

class Conn {
  constructor(socket, head) {
    this.socket = socket;
    this.buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    this.frag = null;
    this.open = true;
    this.handlers = { message: [], close: [] };
    socket.on("data", (d) => { this.buf = Buffer.concat([this.buf, d]); this.parse(); });
    socket.on("close", () => this.closed(1006));
    socket.on("error", () => this.closed(1006));
  }
  on(ev, fn) { this.handlers[ev].push(fn); }
  emit(ev, ...a) { for (const fn of this.handlers[ev]) fn(...a); }

  parse() {
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0], b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0, op = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (this.buf.length < 10) return; len = Number(this.buf.readBigUInt64BE(2)); off = 10; }
      if (len > 4 * 1024 * 1024) { this.close(1009); return; }
      const need = off + (masked ? 4 : 0) + len;
      if (this.buf.length < need) return;
      let payload = this.buf.subarray(off + (masked ? 4 : 0), need);
      if (masked) {
        const mask = this.buf.subarray(off, off + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }
      this.buf = this.buf.subarray(need);

      if (op === 0x8) { this.close(payload.length >= 2 ? payload.readUInt16BE(0) : 1000); return; }
      if (op === 0x9) { this.frame(0xa, payload); continue; }
      if (op === 0xa) continue;
      if (op === 0x0) {                                   // continuation
        if (!this.frag) continue;
        this.frag.parts.push(payload);
        if (fin) { const { op: o, parts } = this.frag; this.frag = null; this.deliver(o, Buffer.concat(parts)); }
        continue;
      }
      if (!fin) { this.frag = { op, parts: [payload] }; continue; }
      this.deliver(op, payload);
    }
  }
  deliver(op, payload) {
    if (op === 0x1) this.emit("message", payload.toString("utf8"), false);
    else if (op === 0x2) this.emit("message", payload, true);
  }

  frame(op, data) {
    if (!this.open && op !== 0x8) return;
    const len = data.length;
    let header;
    if (len < 126) header = Buffer.from([0x80 | op, len]);
    else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x80 | op; header[1] = 126; header.writeUInt16BE(len, 2); }
    else { header = Buffer.alloc(10); header[0] = 0x80 | op; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
    try { this.socket.write(Buffer.concat([header, data])); } catch { /* socket gone */ }
  }
  send(text) { this.frame(0x1, Buffer.from(String(text), "utf8")); }
  close(code = 1000) {
    if (!this.open) return;
    const b = Buffer.alloc(2); b.writeUInt16BE(code, 0);
    this.frame(0x8, b);
    this.closed(code);
    setTimeout(() => { try { this.socket.end(); } catch { /* ignore */ } }, 50);
  }
  closed(code) {
    if (!this.open) return;
    this.open = false;
    this.emit("close", code);
  }
}
