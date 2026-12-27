// Servidor das salas do Mushroom Rhythm (até 10 jogadores por sala)
import { DurableObject } from 'cloudflare:workers';

export default {
  fetch(req, env) {
    const d = new URL(req.url).pathname.match(/^\/damas\/([A-Z0-9]{4,8})$/);
    if (d && req.headers.get('Upgrade') === 'websocket') return env.DAMAS.get(env.DAMAS.idFromName(d[1])).fetch(req);
    const m = new URL(req.url).pathname.match(/^\/sala\/([A-Z0-9]{4,8})$/);
    if (!m || req.headers.get('Upgrade') !== 'websocket') return new Response('Salas do Mushroom Rhythm no ar.');
    return env.SALA.get(env.SALA.idFromName(m[1])).fetch(req);
  }
};

export class Sala extends DurableObject {
  async fetch() {
    const musica = await this.ctx.storage.get('musica');
    const [cliente, ws] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(ws);
    if (this.abertos().length >= 10) {
      ws.send(JSON.stringify({ t: 'cheia' }));
      ws.close(1000, 'cheia');
    } else {
      const id = crypto.randomUUID().slice(0, 8);
      ws.serializeAttachment({ id, nome: 'Jogador', pronto: false, musica: '', p: 0, fim: false, jogando: false });
      ws.send(JSON.stringify({ t: 'oi', id }));
      if (musica && this.abertos().length > 1) ws.send(JSON.stringify({ t: 'musica', m: musica }));
      this.avisar();
      await this.relogio(true);
    }
    return new Response(null, { status: 101, webSocket: cliente });
  }

  abertos() {
    return this.ctx.getWebSockets().filter(w => w.readyState === 1 && w.deserializeAttachment());
  }

  async webSocketMessage(ws, texto) {
    let m;
    try { m = JSON.parse(texto); } catch { return; }
    const j = ws.deserializeAttachment();
    if (!j) return;
    if (m.t === 'musica' && m.m) {
      await this.ctx.storage.put('musica', m.m);
      this.abertos().filter(w => w !== ws).forEach(w => w.send(JSON.stringify({ t: 'musica', m: m.m })));
      await this.relogio(false);
      return;
    }
    if (m.t === 'nome') j.nome = String(m.nome).slice(0, 12) || 'Jogador';
    else if (m.t === 'pronto') { j.pronto = !!m.v; j.musica = String(m.musica || '').slice(0, 120); if (j.pronto) j.jogando = false; }
    else if (m.t === 'pts' || m.t === 'fim') { j.p = Number(m.p) || 0; if (m.t === 'fim') { j.fim = true; j.jogando = false; } }
    else return;
    ws.serializeAttachment(j);
    this.avisar();
    await this.largar();
    if (m.t === 'pronto' && m.v) await this.relogio(false);
  }

  webSocketClose(ws) { return this.saiu(ws); }
  webSocketError(ws) { return this.saiu(ws); }

  async saiu(ws) {
    ws.serializeAttachment(null);
    try { ws.close(1000); } catch {}
    this.avisar();
    await this.largar();
    if (this.abertos().length < 2) await this.parar();
  }

  // Com 2 ou mais na sala, conta 1 minuto. Jogador novo reinicia o tempo.
  async relogio(reiniciar) {
    const d = this.abertos().map(w => w.deserializeAttachment());
    if (d.length < 2 || d.some(j => j.jogando)) return;
    if (!(await this.ctx.storage.get('musica')) && !d.some(j => j.pronto)) return;
    let fim = await this.ctx.storage.getAlarm();
    if (!fim || reiniciar) {
      fim = Date.now() + 60000;
      await this.ctx.storage.setAlarm(fim);
    }
    this.contagem(Math.ceil((fim - Date.now()) / 1000));
  }

  contagem(s) {
    this.abertos().forEach(w => w.send(JSON.stringify({ t: 'relogio', s })));
  }

  async parar() {
    await this.ctx.storage.deleteAlarm();
    this.contagem(0);
  }

  async alarm() {
    if (this.abertos().length >= 2) await this.comecar();
  }

  // Todos prontos com a mesma música: começa sem esperar o minuto
  async largar() {
    const todos = this.abertos(), d = todos.map(w => w.deserializeAttachment());
    if (d.length < 2 || !d.every(j => j.pronto && j.musica === d[0].musica)) return;
    await this.comecar();
  }

  async comecar() {
    await this.parar();
    const todos = this.abertos(), d = todos.map(w => w.deserializeAttachment());
    todos.forEach((w, i) => {
      w.serializeAttachment({ ...d[i], pronto: false, p: 0, fim: false, jogando: true });
      w.send(JSON.stringify({ t: 'vai' }));
    });
    this.avisar();
  }

  avisar() {
    const todos = this.abertos();
    const msg = JSON.stringify({ t: 'lista', j: todos.map(w => w.deserializeAttachment()) });
    todos.forEach(w => w.send(msg));
  }
}

// Sala de damas: 2 jogadores, guarda os lances da partida
export class Damas extends DurableObject {
  async fetch() {
    const [cliente, ws] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(ws);
    const lados = this.abertos().map(w => w.deserializeAttachment().lado);
    if (lados.length >= 2) {
      ws.send(JSON.stringify({ t: 'cheia' }));
      ws.close(1000);
    } else {
      const lado = lados.includes(1) ? -1 : 1;
      ws.serializeAttachment({ lado });
      ws.send(JSON.stringify({ t: 'oi', lado, lances: (await this.ctx.storage.get('lances')) || [] }));
      this.gente();
      if (this.abertos().length === 2 && !(await this.ctx.storage.get('lances'))) this.sortear();
    }
    return new Response(null, { status: 101, webSocket: cliente });
  }

  abertos() {
    return this.ctx.getWebSockets().filter(w => w.readyState === 1 && w.deserializeAttachment());
  }

  // Sorteia quem fica com as brancas (quem começa)
  sortear() {
    const primeiro = Math.random() < 0.5 ? 0 : 1;
    this.abertos().forEach((w, i) => {
      const lado = i === primeiro ? 1 : -1;
      w.serializeAttachment({ lado });
      w.send(JSON.stringify({ t: 'oi', lado, lances: [], sorteio: true }));
    });
  }

  gente() {
    const todos = this.abertos();
    todos.forEach(w => w.send(JSON.stringify({ t: 'gente', n: todos.length })));
  }

  async webSocketMessage(ws, texto) {
    let m;
    try { m = JSON.parse(texto); } catch { return; }
    const eu = ws.deserializeAttachment();
    if (!eu) return;
    if (m.t === 'novo') {
      await this.ctx.storage.delete('lances');
      this.sortear();
    } else if (m.t === 'lance') {
      const lances = (await this.ctx.storage.get('lances')) || [];
      if (m.n !== lances.length || eu.lado !== (m.n % 2 ? -1 : 1)) return;
      lances.push(m.l);
      await this.ctx.storage.put('lances', lances);
      this.abertos().filter(w => w !== ws).forEach(w => w.send(JSON.stringify({ t: 'lance', l: m.l })));
    }
  }

  async webSocketClose(ws) {
    ws.serializeAttachment(null);
    try { ws.close(1000); } catch {}
    this.gente();
    if (!this.abertos().length) await this.ctx.storage.delete('lances');
  }
}
