// Cloudflare Worker. Variáveis: GITHUB_TOKEN (secreta), REPO (usuario/repositorio), SITE (https://usuario.github.io)
export default {
 async fetch(req, env) {
  const cors = { 'Access-Control-Allow-Origin': env.SITE };
  const sai = (texto, status = 200) => new Response(texto, { status, headers: cors });
  if (req.method !== 'POST' || req.headers.get('Origin') !== env.SITE) return sai('não permitido', 403);
  const q = new URL(req.url).searchParams;
  const id = q.get('id') || '', tipo = q.get('tipo') || '', nome = (q.get('nome') || id).slice(0, 80);
  if (!/^[a-z0-9-]{1,60}$/.test(id) || !['mp3','m4a','aac','ogg','opus','wav','mp4','json'].includes(tipo)) return sai('arquivo não aceito', 400);
  if (Number(req.headers.get('Content-Length')) > 14e6) return sai('arquivo grande demais', 413);
  const dados = await req.text();
  if (dados.length > 14e6 || dados.includes('"') || dados.includes('\\')) return sai('dados inválidos', 400);

  const gh = (arquivo, corpo) => fetch(`https://api.github.com/repos/${env.REPO}/contents/musicas/${arquivo}`, {
   method: corpo ? 'PUT' : 'GET', body: corpo,
   headers: { Authorization: 'Bearer ' + env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'jogo' }
  });
  // sem "sha", o GitHub recusa substituir um arquivo que já existe
  const r = await gh(`${id}.${tipo}`, '{"message":"Nova música","content":"' + dados + '"}');
  if (!r.ok) return sai('o GitHub recusou (' + r.status + ')', 502);
  if (tipo !== 'json') return sai('ok');

  // o ritmo chega por último: agora a música entra na lista
  const audio = q.get('id');
  const pasta = await fetch(`https://api.github.com/repos/${env.REPO}/contents/musicas`, {
   headers: { Authorization: 'Bearer ' + env.GITHUB_TOKEN, 'User-Agent': 'jogo' } });
  const arquivo = (await pasta.json()).map(f => f.name).find(n => n.startsWith(audio + '.') && !n.endsWith('.json'));
  if (!arquivo) return sai('música não encontrada', 400);
  for (let vez = 0; vez < 3; vez++) {
   const l = await gh('lista.json');
   const velho = l.ok ? await l.json() : null;
   let lista = velho ? JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(velho.content.replace(/\n/g, '')), c => c.charCodeAt(0)))) : [];
   lista = lista.filter(m => m.arquivo !== 'minha-musica.mp3');
   lista.push({ nome, arquivo, ritmo: id + '.json' });
   const bytes = new TextEncoder().encode(JSON.stringify(lista, null, 1));
   let bin = ''; for (const b of bytes) bin += String.fromCharCode(b);
   const g = await gh('lista.json', JSON.stringify({ message: 'Atualiza lista', content: btoa(bin), sha: velho?.sha }));
   if (g.ok) return sai('ok');
  }
  return sai('não consegui atualizar a lista', 502);
 }
};
