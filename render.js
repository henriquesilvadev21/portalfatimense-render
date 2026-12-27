// Gera, no GitHub Actions, as artes (post 4:5 e story 9:16) e o story animado de 20 s das notícias que estão na fila.
// Abre a mesma página de arte que o painel usa, então o resultado é idêntico. Nenhuma chave fica neste código:
// a RENDER_KEY vem do cofre do GitHub (Secrets).
import puppeteer from 'puppeteer-core';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SITE = (process.env.SITE_URL || '').replace(/\/$/, '');
const KEY = process.env.RENDER_KEY || '';
if (!SITE || !KEY) { console.error('Faltam SITE_URL ou RENDER_KEY.'); process.exit(1); }

const chamar = async (rota, corpo) => {
  const r = await fetch(`${SITE}/agente/api/${rota}`, { method: 'POST', body: corpo, headers: { authorization: `Bearer ${KEY}` } });
  if (!r.ok) throw new Error(`${rota}: o site respondeu ${r.status}`);
  return r;
};
const dados = (a) => ({ video_id: a.video_id, image: a.video_id ? '' : a.image_url, title: a.title, summary: a.summary, editoria: a.editoriaNome, plantao: !!a.is_plantao });

const chrome = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'].find((p) => p && fs.existsSync(p));
if (!chrome) { console.error('Chrome não encontrado.'); process.exit(1); }
const navegador = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--disable-dev-shm-usage'] });
const pagina = await navegador.newPage();
await pagina.goto(`${SITE}/arte`, { waitUntil: 'networkidle0', timeout: 60000 });

// Desenha cada quadro do vídeo do patrocinador e o ffmpeg junta com a locução e a trilha
async function comercial(v, site) {
  if (!(await pagina.evaluate(() => !!window.Comercial))) await pagina.addScriptTag({ url: `${SITE}/js/comercial.js?t=${Date.now()}` });
  const job = { ...v.job, assinatura: `Anunciante do Portal Fatimense` };
  const total = await pagina.evaluate(async (j) => {
    window._p = await window.Comercial.preparar(j);
    window._c = Object.assign(document.createElement('canvas'), { width: 1080, height: 1920 });
    return window._p.total;
  }, job);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'com-'));
  const saida = path.join(dir, 'video.mp4'), capa = path.join(dir, 'capa.jpg');
  const baixar = async (url, nome) => { const r = await fetch(url); if (!r.ok) throw new Error(`não baixou ${nome}`); const f = path.join(dir, nome); fs.writeFileSync(f, Buffer.from(await r.arrayBuffer())); return f; };
  const voz = v.audio ? await baixar(`${SITE}${v.audio}`, 'voz.wav') : null;

  const FPS = 30, quadros = Math.round(total * FPS);
  const args = ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-i', '-'];
  // trilha criada pelo próprio comercial.js (nada de música de terceiros), baixa por baixo da voz
  let musica = null;
  if (job.musica && job.musica !== 'nenhuma') {
    const b64 = await pagina.evaluate(async (id, seg) => new Promise((ok) => { const f = new FileReader(); f.onload = () => ok(f.result.split(',')[1]); f.readAsDataURL(window.Comercial.trilhaWav(id, seg)); }), job.musica, total);
    musica = path.join(dir, 'trilha.wav'); fs.writeFileSync(musica, Buffer.from(b64, 'base64'));
  }
  if (voz) args.push('-i', voz);
  if (musica) args.push('-i', musica);
  if (!voz && !musica) args.push('-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo');
  const tempo = Math.min(1.5, Math.max(1, +job.tempo || 1));
  const fala = `[1:a]aresample=44100,atempo=${tempo},adelay=500:all=1,volume=1.3,alimiter=limit=0.95,apad`;
  const som = voz && musica ? `${fala},asplit[v1][v2];[2:a]aresample=44100,volume=0.55,atrim=0:${total}[m];[m][v2]sidechaincompress=threshold=0.03:ratio=10:attack=15:release=400[baixa];[v1][baixa]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.95[a]`
    : voz ? `${fala}[a]` : '[1:a]aresample=44100[a]';
  args.push('-filter_complex', som, '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-maxrate', '6M', '-bufsize', '12M', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2', '-movflags', '+faststart', '-t', String(total), saida);

  const ff = spawn('ffmpeg', args, { stdio: ['pipe', 'inherit', 'inherit'] });
  const acabou = new Promise((ok, no) => { ff.on('error', no); ff.on('close', (c) => (c === 0 ? ok() : no(new Error(`ffmpeg saiu com ${c}`)))); });
  ff.stdin.on('error', () => { /* o motivo aparece em "acabou" */ });
  for (let i = 0; i < quadros; i++) {
    const b64 = await pagina.evaluate((t) => { window.Comercial.quadro(window._c.getContext('2d'), window._p, t); return window._c.toDataURL('image/jpeg', 0.9).slice(23); }, i / FPS);
    if (!ff.stdin.write(Buffer.from(b64, 'base64'))) await new Promise((ok) => ff.stdin.once('drain', ok));
  }
  ff.stdin.end();
  await acabou;
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', '1.6', '-i', saida, '-frames:v', '1', '-q:v', '4', capa]);
  const form = new FormData();
  form.append('id', String(v.id)); form.append('versao', String(v.versao));
  form.append('video', new Blob([fs.readFileSync(saida)], { type: 'video/mp4' }), 'video.mp4');
  form.append('capa', new Blob([fs.readFileSync(capa)], { type: 'image/jpeg' }), 'capa.jpg');
  await chamar('comercial-video', form);
  fs.rmSync(dir, { recursive: true, force: true });
}

const limite = Date.now() + 9 * 60e3;
let feitos = 0, falhas = 0;
try {
  while (Date.now() < limite && falhas < 3) {
    // 1) artes de imagem
    const p = await (await chamar('artes-pendentes')).json();
    for (const a of p.artes || []) {
      try {
        const r = await pagina.evaluate((n, o, s) => window.JPArte.makeBase64(n, o, s), dados(a), p.redes, p.site);
        const form = new FormData();
        form.append('article_id', String(a.id));
        for (const [campo, b64] of [['art_feed', r.feed], ['art_story', r.story]]) form.append(campo, new Blob([Buffer.from(b64, 'base64')], { type: 'image/jpeg' }), `${campo}.jpg`);
        await chamar('arte', form);
        console.log('Arte criada:', a.title); feitos++;
      } catch (e) { console.error('Arte falhou:', a.title, e.message); falhas++; }
    }
    // 2) story animado (só se estiver ligado no painel)
    const s = await (await chamar('story-pendente')).json();
    for (const a of s.artes || []) {
      try {
        let trilha = null;
        if (s.trilha) { const t = await chamar(`trilha?k=${encodeURIComponent(s.trilha)}`); trilha = { tipo: t.headers.get('content-type') || 'audio/mpeg', b64: Buffer.from(await t.arrayBuffer()).toString('base64') }; }
        const b64 = await pagina.evaluate(async (n, o, si, tr) => {
          let blob = null;
          if (tr) { const bin = atob(tr.b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); blob = new Blob([u], { type: tr.tipo }); }
          const v = await window.JPArte.video(n, o, si, blob);
          return await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.readAsDataURL(v); });
        }, dados(a), s.redes, s.site, trilha);
        // o Chrome grava com áudio Opus (ou em WebM): o ffmpeg refaz em H.264 + AAC, que é o que o Instagram aceita
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-'));
        const entrada = path.join(dir, 'entrada.bin'), saida = path.join(dir, 'story.mp4');
        fs.writeFileSync(entrada, Buffer.from(b64, 'base64'));
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', entrada, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-movflags', '+faststart', '-t', '20.5', saida], { stdio: 'inherit' });
        const form = new FormData();
        form.append('article_id', String(a.id));
        form.append('video', new Blob([fs.readFileSync(saida)], { type: 'video/mp4' }), 'story.mp4');
        await chamar('story-video', form);
        fs.rmSync(dir, { recursive: true, force: true });
        console.log('Story animado criado:', a.title); feitos++;
      } catch (e) { console.error('Story falhou:', a.title, e.message); falhas++; }
    }
    // 3) vídeo de patrocinador, quadro a quadro (um por vez)
    const c = await (await chamar('comercial-pendente')).json();
    if (c.video) {
      try { await comercial(c.video, c.site); console.log('Vídeo de patrocinador criado:', c.video.job.nome); feitos++; }
      catch (e) {
        console.error('Vídeo de patrocinador falhou:', c.video.job.nome, e.message); falhas++;
        const form = new FormData();
        form.append('id', String(c.video.id)); form.append('versao', String(c.video.versao)); form.append('erro', 'Não consegui gerar o vídeo. Tente de novo.');
        await chamar('comercial-video', form);
      }
    }
    if (!(p.artes || []).length && !(s.artes || []).length && !c.video) break;
  }
} finally { await navegador.close(); }
console.log(`Pronto: ${feitos} item(ns) gerado(s)${falhas ? `, ${falhas} falha(s)` : ''}.`);
process.exit(falhas && !feitos ? 1 : 0);
