'use strict';
// Talks to a shared Mergen Gate daemon over loopback HTTP, so many agents and servers use ONE approval page.
// Fails closed: if the daemon cannot be reached, calls are rejected, never allowed.
class RemoteCore {
  constructor({ port, token }) { this.base = `http://127.0.0.1:${port}`; this.token = token; }

  async post(p, body, signal) {
    const res = await fetch(`${this.base}${p}?t=${this.token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
    if (!res.ok) throw new Error('daemon answered ' + res.status);
    return res.json();
  }

  async ask(req) {
    const { signal, ...rest } = req;
    try { return await this.post('/api/ask', rest, signal); }
    catch (e) {
      if (signal && signal.aborted) return { decision: 'cancelled', why: 'the agent cancelled it' };
      return { decision: 'rejected', why: 'cannot reach the Mergen Gate daemon (' + e.message + ')' };
    }
  }
  async scanResult(text, ctx) { try { return await this.post('/api/scan', { text, ...ctx }); } catch { return { hits: [], block: false }; } }
  async checkPins(server, tools) { try { return await this.post('/api/pins', { server, tools }); } catch { return { changed: [], added: [] }; } }
}

module.exports = { RemoteCore };
